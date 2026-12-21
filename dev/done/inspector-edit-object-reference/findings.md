# Findings（Inspectorの参照編集＝マテリアル差し替え 作業ログ）

## 2026-08-02

検証環境: linux-host / `~/Documents/git-cloned/sample-avatar-testproj` /
シーン `Assets/Scene/base 1.unity` の `Plum/Body`（SkinnedMeshRenderer）/
Prefab `Assets/Amatousagi/Plum/Plum-edit-base.prefab`

着手時の決定（D1〜D5）は `plan.md` の1章。ユーザーが選んだのは
**(a)アセット参照のみ / 候補はダンプに同梱 / 絞り込み欄は常に出す /
`(None)`にする操作は入れない / サブアセットは出す**。

### 1. 参照の識別は `GUID:localFileId` でないと成立しない（context.mdの実測どおり）

メッシュはFBXのサブアセットなので、GUIDだけでは「FBXの中のどれか」を指せない。
実際に `Plum.fbx` の中には38個のメッシュがあり、**全て同じGUIDで localFileId だけが違う**:

| ラベル | 値 |
|---|---|
| `Plum.fbx › Body` | `b7eee6f2…:2959467708922500008` |
| `Plum.fbx › Body_base` | `b7eee6f2…:1882194193783220488` |
| `Plum.fbx › Bra` | `b7eee6f2…:-2340824196805952165` |

**localFileIdは負の値になる**（`long`。パースは `LastIndexOf(':')` で分割してから
`long.TryParse` なので符号付きでも通る）。V6で `Body` → `Body_base` の
差し替えが通ることを実測した。

### 2. 【重要】型不一致はUnityが黙ってnullにする。読み戻し検証が実際に発火した

Materialの欄にMesh（`Plum.fbx › Body`）を書き込む障害注入（V4b）で、
`prop.objectReferenceValue = mesh` は例外を出さず、**読み戻すと `(None)`** になっていた。

```
参照 m_Materials.Array.data[1] の書き戻しを検証できませんでした
（Body を書いたが (None) が読み戻された）。参照先の型が合っていない可能性があります
```

複合型タスクでEnumに入れた「書いた直後に読み戻して検証する」パターンを
そのまま流用したもので、**あちらでは未実証だったこの防御が、今回は実際に発火した。**
検証を入れていなければ「保存は成功、でも参照は消えている」という
一番たちの悪い壊れ方をしていた。

### 3. 障害注入（V4・V5）はすべて保存前に止まった

有効な編集（マテリアル0番）と無効な編集を1バッチに混ぜて4パターン送り、
**4件とも保存されず**、シーンのYAMLも変わらないことを確認した。

| 注入した値 | 失敗理由（画面に出る文言） |
|---|---|
| 存在しないGUID | `指定されたGUIDのアセットが見つかりません: 00000000…` |
| 型違い（Materialの欄にMesh） | 上記2の読み戻し検証 |
| 同じGUID内に無いlocalFileId | `アセット …/Plum_Face.mat の中に localFileId 12345 のオブジェクトが見つかりません` |
| 空文字 | `参照 … に空の値が指定されました（参照を外す操作には対応していません）` |

**部分適用がジョブを跨いで漏れないことも確認した。** `ApplyEditToProperty` は
編集ごとに `ApplyModifiedProperties()` するので、途中で例外になるとメモリ上の
シーンには適用済みの編集が残る。常駐Unityは落ちないため気になったが、
`TryLoadScene()` が毎回 `OpenScene(..., Single)` でディスクから開き直すため
消える（失敗後の再ダンプで実測。漏れていれば後続の保存で混入していた）。

### 4. 候補の列挙をダンプに同梱してもコストはほぼゼロだった（V10）

D2は「Inspectorのダンプが遅くなるなら別ジョブ方式へ退避する」条件付きの決定
だったが、退避不要。同じPrefabに対する温かい状態での実測:

| 対象 | 所要 |
|---|---|
| `Armature/Hips`（Transformのみ、参照なし） | 0.40 / 0.42 / 0.40 秒 |
| `Body`（Material 43件 + Mesh 38件の列挙込み） | 0.40 / 0.45 / 0.41 秒 |

列挙するのは**そのGameObjectに実際に出てきた型だけ**なので、
プロジェクト全体を毎回舐める形にはなっていない。

### 5. 編集可能かの判定は「型enum」ではなくプロパティ単位に変えた

`IsEditableType(SerializedPropertyType)` → `IsEditableProperty(SerializedProperty)`。
ObjectReferenceは3条件すべてを満たすときだけ編集可能にしている。実測の結果:

| プロパティ | `prop.type` | editable | 理由 |
|---|---|---|---|
| `m_Materials.Array.data[0]` | `PPtr<Material>` | **True** | アセット型 |
| `m_Mesh` | `PPtr<Mesh>` | **True** | アセット型（サブアセット） |
| `m_LightmapParameters`（値null） | `PPtr<LightmapParameters>` | **True** | **値がnullでも型が取れる**ので候補は出せる |
| `m_RootBone` / `m_ProbeAnchor` | `PPtr<Transform>` | False | Component派生＝シーン内参照（D1で対象外） |
| `m_LightProbeVolumeOverride` | `PPtr<GameObject>` | False | 同上 |

`Component` 派生と `GameObject` を弾くだけで、(b)シーン内参照が自動的に
読み取り専用のまま残る。プロパティ名の一覧を持つ必要が無い。

### 6. 【実機で発覚】ドロップダウンでEnterを押すと、選んだ瞬間に保存まで走っていた

**マウスで選ぶと保存されないのに、キーボードで選ぶと保存される**という
食い違いがあった。`<select>` にとってEnterは「いま合わせている選択肢で確定する」
というネイティブの操作だが、そのEnterが外側の「Enterで保存」
（複合型タスクで入れたもの）まで届いていた。

気付いた経緯そのものが記録に値する。ブラウザ検証で候補を選ぼうとして
Down+Enterを送ったところ、保存バーも編集中のハイライトも出ないのに
**再ダンプすると値が変わっていた**。「選択が効いていない」と誤読しかけたが、
実際は「効きすぎて保存まで終わっていた」。ディスクの `base 1.unity` を見て確定した。

→ `<select>` の `onKeyDown` でEnterの伝播を止めた（絞り込み欄も同様）。
既存のEnum用ドロップダウンにも同じ問題があったので揃えている。
**入力欄でのEnter保存はそのまま残している**（複合型タスクで
「ユーザーが最初に試した操作がこれだった」として入れたもの）。

### 7. 実機・実ブラウザで確認した内容

- curl: マテリアル差し替え（`Plum_Face` → `Plum_Body`）→ 再ダンプとシーンYAMLの
  両方で確認。シーン側は**Prefabインスタンスのオーバーライド**として書かれる
  （`Plum/Body` は `Plum.prefab` のインスタンス。マテリアルの出どころは
  FBXのマテリアルリマップなので、元はどのファイルにも書かれていなかった）
- curl: メッシュのサブアセット差し替え（上記1）
- curl: **Prefab側**（`ApplyPrefabGameObjectEdit`）でも同じ経路が通ることを確認
- 実ブラウザ: 絞り込みに `Kaihen` と入れると候補が43件→6件に絞られ、
  **現在値（`Plum_Face（現在の値）`）は絞り込みで消えても選択肢に残る**ことを確認
- 実ブラウザ: ドロップダウンで選択 → 保存バーが下端に出る → 保存を押す →
  Unityで再取得した値が変わる → ディスクのYAMLにも新しいGUIDが入る、まで確認
- **スクリーンショットで見た**（要素検索で掴んだのではない）: Materialsを開くと
  絞り込み欄とドロップダウンが視界に入り、値を変えると保存バーが下端に貼り付く
- `tsc --noEmit`（frontend/backend）/ `eslint .` ともにエラーなし
  （既存の `Panel.tsx` の警告1件のみ）
- 検証で書き換えたシーン・Prefabは、**Assetsの外へコピーして控えた内容から復元**し
  sha256一致を確認（`git checkout` は使っていない）

## 今回やらなかったこと（申し送り）

- **(b) シーン内オブジェクトへの参照**（ボーン・アンカー）の編集。表示は従来どおり。
  やるならHierarchyツリーから対象を選ぶUIと、シーン（GlobalObjectId）/
  Prefab（ヒエラルキーパス）で別々の識別方式が要る
- **参照を外す操作（`(None)` にする）**。ユーザーが今回は入れないと選択。
  現在値がnullの場合の表示は `(None)` のままで、選択不可の選択肢として出している。
  Unity側も空文字は例外にしてあるので、入れる場合は両方を緩める必要がある
- **配列要素の追加・削除**（Phase 2からの方針。差し替えのみ）
- 候補の上限（`AssetCandidateCap = 500`／型）に到達するケースは未実証
  （検証プロジェクトは Material 43件・Mesh 38件）。超過時は
  `notListed` を画面に出す実装になっている
- `[Flags]` 付き列挙型での読み戻し検証の発火は引き続き未実証
  （参照側の読み戻し検証は上記2で発火した）
