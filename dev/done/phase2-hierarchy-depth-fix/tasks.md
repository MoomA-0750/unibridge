# Tasks

Hierarchyダンプが `JsonUtility` のネスト深さ10段制限で深さ11以上を静かに
切り捨てるバグの修正。C#側をフラット配列化し、木の再構築はbackendで行う。

## 受け入れ条件（EARS記法）

- WHEN 深さ11以上のGameObjectを含むシーン/Prefabをダンプした時、
  THE システム SHALL すべてのGameObjectを欠落なく出力する
- THE 出力される各GameObject SHALL 深さによらず
  `id`・`name`・`active`・`components`・`position`・`rotation`・`scale` をすべて持つ
- THE `GET /api/hierarchy` のレスポンス形状 SHALL 従来どおり
  `roots[]` + 各ノードの `children[]` である（frontendを変更しなくて済むこと）
- THE 修正 SHALL シーンモード（GlobalObjectId）とPrefabモード（ヒエラルキーパス）の
  双方で成立する
- IF 古い形式の `hierarchy.json` が残っていた場合、
  THEN THE backend SHALL エラーにせず従来どおり読めること（移行時の事故を防ぐ）

## 実装

- [x] `unity-editor/UnibridgeTools.cs`: `GameObjectNode`から`children`を削除し
      `parentIndex`を追加
- [x] `HierarchyDump.roots`（木）を`nodes`（フラット配列）に変更
- [x] `BuildNode`をDFSでフラット配列に詰める`FlattenNode`に書き換え
      （自分をAddしてから子を再帰するので親のindexは必ず子より小さくなる）
- [x] `DumpHierarchy`（シーン）を新形式に対応
- [x] `DumpPrefabHierarchy`（Prefab）を新形式に対応
- [x] `packages/backend/src/routes/hierarchy.ts`でフラット配列→木の再構築を実装
- [x] 旧形式（`roots`がある）JSONの後方互換を入れる
- [x] 壊れた`parentIndex`（範囲外・自己参照・前方参照）でも落ちない防御を入れる
- [x] backendの型チェック（`tsc --noEmit`）→ エラー0

## 検証（linux-host実機・実アバター）

- [x] 実アバター`sample-avatar-testproj`でダンプし、深さ11以上が出力されることを確認
      → **最大深さ13、総数248→281（33件回復）**
- [x] 切り捨てられていた36ノードとその子孫がすべて現れることを確認
- [x] 全ノードが`components`/`position`等を持つことを確認
      → **全14段すべてで incomplete 0件**
- [x] 指ボーンが取得できることを確認
      → `Hand.L/IndexProximal.L/IndexIntermediate.L/IndexDistal.L`（深さ11）まで取得
- [x] Inspector（深い階層のGameObject）が選択・表示できることを確認
      → 深さ11の`IndexDistal.L`でTransform 4プロパティを取得成功
- [x] Prefabモードでも同様に動くことを確認
      → `Plum.prefab`で271ノード・最大深さ13。ヒエラルキーパス方式のidも維持
- [x] 旧形式JSONでも壊れないことを確認 → そのまま素通しで返る
