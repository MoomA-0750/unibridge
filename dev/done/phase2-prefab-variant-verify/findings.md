# Findings（Prefab Variant・入れ子Prefab検証の作業ログ）

## 2026-07-31

## 結論

**Phase 2タスク4のPrefab対応は、Variant・入れ子の双方で正しく動作している。
読み取り・編集とも修正が必要な不具合は見つからなかった。**

特に安全性の要である「**Variantを編集してもベースPrefabを汚染しない**」ことを
実データで確認できた。ただし**実用上の制約を3件**発見したので後述する。

## 検証したPrefabの構成

`sample-avatar-testproj`の`Assets/`配下6件は、偶然にも検証対象として理想的だった
（詳細は`context.md`）:

- **3段のVariantチェーン**: `Plum.fbx` → `Plum.prefab` → `Plum_kaihen` → `Plum_kaihen_kisekae`
- **Variant かつ 入れ子Prefabを持つ複合ケース**: `Plum-edit-base.prefab`
- **入れ子の入れ子**: `Plum-edit-base` → `FaceEmoPrefab` → `FaceEmo_IndicatorSound`

**タスク4が動作確認に使った`Plum.prefab`は、それ自体が`Plum.fbx`のVariantだった。**
つまり「Variantが開けるか」は意図せず既に通っており、未検証だったのは
正確にはVariantの**チェーン**と**入れ子**の側だった。

## 読み取りの検証結果

| ダンプ対象 | 種別 | ノード数 | 最大深さ | id重複 |
|---|---|---|---|---|
| `Plum.prefab` | Variant(of fbx) | 271 | 13 | 0 |
| `Plum_kaihen.prefab` | Variant(of Plum) | 271 | 13 | 0 |
| `Plum_kaihen_kisekae.prefab` | Variant(of kaihen) | 206 | 13 | 0 |
| `Plum-edit-base.prefab` | Variant + 入れ子3 | 277 | 13 | 0 |
| `FaceEmoPrefab.prefab` | Regular + 入れ子2 | 6 | — | 0 |

- **ヒエラルキーパス方式のidは入れ子でも一意**だった（全ダンプで重複0件）。
  懸念していたパス衝突は起きていない
- **入れ子インスタンスの内部まで階層に出る**。しかも入れ子の入れ子
  （`Plum-edit-base/FaceEmoPrefab/FaceEmo_IndicatorSound`）まで正しく展開される

### Variantチェーンの構造差分が正しく出る

パス集合を比較したところ:

```
Plum.prefab            : 270
Plum_kaihen            : 270  (Plum比 +0 / -0)   ← 構造は同一、差分はプロパティのみ
Plum_kaihen_kisekae    : 205  (kaihen比 +0 / -65) ← 65個のGameObjectが削除されている
```

`kisekae`（着せ替え）で消えているのは`Apron_Ribbon`系のボーン群で、
着せ替えVariantとして意味的にも辻褄が合う。**Variantでの
GameObject削除が階層に正しく反映されている**。

## 編集の検証結果（対照実験）

`Plum_kaihen`では`m_ReceiveShadows`が上書きされておらずベース継承（True）だったため、
これを編集対象にして「オーバーライドの読み書きが正しいか」を対照実験で確かめた。

**手順**: `Plum_kaihen`の`Body/SkinnedMeshRenderer.m_ReceiveShadows`を
unibridge経由で`False`に編集・保存 → 各Prefabを読み直す。

**結果**:

```
Plum_kaihen         m_ReceiveShadows = False   ← 編集が反映された
Plum (ベース)        m_ReceiveShadows = True    ← 汚染されていない
Plum_kaihen_kisekae m_ReceiveShadows = False   ← チェーンの下流に正しく継承された
```

さらにファイルシステム上でも確認:

- **変更されたのは`Plum_kaihen.prefab`のみ**。`Plum.prefab`は無変更
- YAMLの中身も正しく、`m_Modifications`に**新しいオーバーライドとして**
  `propertyPath: m_ReceiveShadows / value: 0`が追加されていた
  （ベース側の値を書き換えるのではなく、Variantの差分として記録される正しい挙動）

これで受け入れ条件の
「Variantで有効な値を表示する」「編集を対象のPrefabに正しく反映する」
「ベースPrefabを意図せず書き換えない」の3つが実証できた。

**テストで変更した値はgit checkoutで復元済み**（`git status`でprefabの差分が
無いことを確認）。

### 入れ子インスタンス内部のInspectorも動く

`Plum-edit-base`（Variant）の中の`FaceEmoPrefab`（入れ子）の中の
`FaceEmo_IndicatorSound`（さらに入れ子）に対してInspectorを実行:

```
name: FaceEmo_IndicatorSound
  - Transform: 4 props
  - ModularAvatarMergeAnimator: 8 props (animator=FaceEmo_IndicatorSound, layerType=FX, ...)
```

Variant→入れ子→入れ子という3段のネストを越えて、
VRCSDK外部パッケージ（Modular Avatar）のコンポーネントまで正しく読めている。

---

## 発見した実用上の制約（いずれも修正はしていない）

### 1. 配列プロパティの中身が一切見えない

`UnibridgeTools.cs:484` が `SerializedPropertyType.Generic` の配列を
**要素数だけ**の文字列にしている:

```csharp
case SerializedPropertyType.Generic:
    return prop.isArray ? $"[{prop.arraySize} 件]" : "(...)";
```

その結果Inspectorでは:

```
m_Materials         type=Generic  value=[2 件]
m_BlendShapeWeights type=Generic  value=[756 件]
```

**Variantにとってこれは特に痛い**。`Plum_kaihen`のオーバーライド48件の内訳は
マテリアル16件・BlendShapeWeight 10件・実質no-opの`m_IsActive` 3件で、
**Variantの差分のほぼ全部が配列要素**。つまり
**「このVariantが何を変えているのか」がUIからは一切分からない**状態になっている。

当初この検証で「ベースとVariantでInspectorの値を比較する」という方法を試みて
差分0件になり、一瞬「オーバーライドが読めていないのでは」と疑ったが、
実際は**そもそも配列が表示対象外**だったためだった。

アバター改変ではマテリアル差し替えとBlendShape調整が作業の中心なので、
実用を考えるなら**マテリアル配列の表示（できれば編集）は優先度が高い**。

### 2. Prefabを1プロパティ編集するだけでgit差分が巨大になる

`m_ReceiveShadows`を1つ変えただけで:

```
53 insertions(+), 97 deletions(-)
```

Unityが保存時にYAML全体を**異なる行折り返しで書き直す**ため
（`{fileID: ..., guid: ..., type: 3}`を1行にまとめる等）。
`git diff -w`でも吸収できない（空白ではなく行の再構成のため）。

unibridgeはGit操作（コミット・push）も機能に含んでいるので、
**「スマホからちょっと直してコミット」した結果、レビュー不能な差分が
積み上がる**という運用上の問題になりうる。unibridge側で対処できる性質の
ものではない（Unityの保存挙動）が、**知らずに使うと事故になる**ので記録しておく。

### 3. ジョブ失敗時にUnityのログ本文がAPIに出てこない

検証中、こちらのパス指定ミス（`Kaihen_prefab/`ディレクトリを含め忘れた）で
ジョブが失敗した際、APIから得られる情報は:

```json
"failedReason": "Unity exited with code 1",
"logs": ["[Worker] start job: ...", "[Unity] spawn: ..."]
```

だけで、**実際の原因はUnityの`-logFile`にしか出ない**:

```
[UnibridgeTools] DumpPrefabHierarchy failed:
  System.ArgumentException: Path: Assets/.../Plum_kaihen.prefab, does not exist
```

Phase 1のEARS「IF Unityの起動または撮影が失敗した場合、THEN THE システム SHALL
失敗した事実と**Unityのログ**をユーザーに表示する」を、
プレビュー以外のジョブでは満たせていない。原因究明のたびにサーバーへ
SSHして`unity.log`を見る必要があり、リモート操作という本製品の目的に反する。

なお**失敗自体は握り潰されず正しくfailedになる**ので、
Phase 1で重視した「サイレント失敗」にはなっていない。

---

## 対応しなかったもの

- 上記3件はいずれも**このタスクのスコープ（Variant・入れ子が動くかの検証）外**で、
  1セッション1タスクの方針に従い修正していない。次タスク候補として申し送る
- **frontend（ブラウザ）での操作確認**: linux-hostではfrontendを起動しておらず、
  backendのAPIレベルまでで検証した。タスク4で実ブラウザ確認は済んでいるため、
  今回追加した観点（Variant・入れ子）が画面上どう見えるかは未確認
- **Prefab Variantの構造的な変更**（Variant上でのGameObject追加・削除）の編集は
  未検証。Phase 2の受け入れ条件で構造変更はスコープ外と明記されているため
