# Context

Phase 2タスク2: Inspector表示（読み取り専用）。

一次情報源はこのリポジトリではなくObsidian Vault側 `Human/Projects/Unibridge.md`。
「Phase 2 受け入れ条件（EARS記法、ドラフト）」の「T2」が今回の合格基準。

## タスク1で用意済みのもの

- `unity-editor/UnibridgeTools.cs`の`DumpHierarchy`、各GameObjectノードに
  `GlobalObjectId`ベースの安定id
- `routes/hierarchy.ts`（`GET /api/hierarchy`）、`jobs/types.ts`の`hierarchy-dump`
- frontend `HierarchyPanel`（ツリー表示、`TreeNode`再帰コンポーネント）

## 今回やること

1. Unity側: 指定したGameObject（`-targetId <GlobalObjectId文字列>`で指定）の
   コンポーネント・プロパティを`SerializedObject`/`SerializedProperty`経由で
   汎用的にダンプする新メソッド（`DumpGameObjectDetail`）
   - `GlobalObjectId.GlobalObjectIdentifierToObjectSlow`でid文字列からGameObjectを逆引き
   - プロパティは深い階層まで再帰せず、直下の可視プロパティのみ（`SerializedProperty.NextVisible(false)`で兄弟だけ辿る）
   - 値は型ごとに人間可読な文字列に変換する（Vector3は`(x, y, z)`、ObjectReferenceは参照先の名前、等）
2. backend: `jobs/types.ts`に`inspector-dump`ジョブ種別を追加、`routes/inspector.ts`を新設
3. frontend: `HierarchyPanel`の`TreeNode`にクリック選択を追加し、選択したGameObjectの
   詳細を同じパネル内に表示する（Hierarchy専用パネルを分割せず、同じパネルの中で
   ツリー＋詳細を両方見せる構成にする。パネルをまたぐ状態共有の複雑さを避けるため）

## スコープ外（Task 3以降）

- プロパティの編集・保存（今回は表示のみ）
- Prefab対応（Task 4）
