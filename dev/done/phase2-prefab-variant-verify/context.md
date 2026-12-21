# Prefab Variant・入れ子Prefabの検証

## 背景

Phase 2タスク4（Prefab対応）で「Prefabのネストしたケース（Prefab Variant、Prefab内Prefab）は
未検証」という積み残しがあり、Phase 0/1/2を通じて申し送られ続けていた。
linux-host上に実アバター`sample-avatar-testproj`が用意できたので、実データで検証する。

## 実プロジェクトのPrefab構成（Unityの`PrefabUtility`で調査した結果）

`PrefabSurvey.cs`（使い捨ての調査スクリプト）で`GetPrefabAssetType`・
`IsAnyPrefabInstanceRoot`・`GetCorrespondingObjectFromSource`を使って分類した。

`Assets/`配下の6つのPrefabは以下の通り。**5つすべてがVariant**で、
しかも**Variantチェーンと入れ子が両方存在する**、検証対象として理想的な構成だった。

| Prefab | 種別 | ベース | 入れ子インスタンス |
|---|---|---|---|
| `Plum.prefab` | **Variant** | `Plum.fbx`（モデル） | 0 |
| `Plum_kaihen.prefab` | **Variant** | `Plum.prefab` | 0 |
| `Plum_kaihen_kisekae.prefab` | **Variant** | `Plum_kaihen.prefab` | 0 |
| `Plum_kisekae.prefab` | **Variant** | `Plum.prefab` | 0 |
| `Plum-edit-base.prefab` | **Variant** | `Plum.prefab` | **3** |
| `FaceEmoPrefab.prefab` | Regular | — | **2** |

重要な構造:

- **3段のVariantチェーン**:
  `Plum.fbx` → `Plum.prefab` → `Plum_kaihen.prefab` → `Plum_kaihen_kisekae.prefab`
- **Variant かつ 入れ子Prefabを持つ複合ケース**: `Plum-edit-base.prefab`
  （`Plum.prefab`のVariantでありながら、`FaceEmoPrefab`等3つのPrefabインスタンスを含む）
- **Packages配下のPrefabを入れ子にしているケース**: `FaceEmoPrefab.prefab`が
  `Packages/jp.suzuryg.face-emo/.../FaceEmo_IndicatorSound.prefab`等を参照

### 重要な気づき: タスク4は実はVariantを検証していた

Phase 2タスク4が動作確認に使った`Plum.prefab`は、**それ自体が`Plum.fbx`のVariant**だった。
つまり「Variantが開けるか」は（意図せずではあるが）既に通っていたことになる。
未検証だったのは正確には**Variantのチェーン**と**入れ子Prefab**の側。

## 検証の観点

Prefabモードのidは「Prefabルートからの相対ヒエラルキーパス」方式（タスク4で決定）。
GlobalObjectIdではないため、入れ子Prefabで次のリスクがある:

1. 入れ子インスタンスの中のGameObjectまでパスが通るか（そもそもダンプに出るか）
2. 同名の子が複数あるときにパスが衝突しないか
3. **Variantのオーバーライド値が正しく読めるか**（ベース側の値ではなく）
4. **入れ子・Variant上でのプロパティ編集が正しい場所に書かれるか**
   — これが最大のリスク。誤った場所に書くと、ベースPrefabを壊して
   他のVariantにも波及しうる

3・4は「開ける」だけでは分からず、値まで見ないと判定できない。

## スコープ

読み取り（Hierarchy/Inspector）と編集（プロパティ保存）の双方を、
Variantチェーンと入れ子の両方で確認する。**問題が見つかった場合、
修正まで行うか記録に留めるかはその内容を見て判断する**（1セッション1タスクの範囲を
超える規模なら記録して次タスクに送る）。
