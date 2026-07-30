# Context

Phase 2タスク4: Prefab対応。

一次情報源はObsidian Vault `Human/Projects/Unibridge.md`の「Phase 2 T4」。

## 設計

- `PrefabUtility.LoadPrefabContents(prefabPath)`でPrefabを一時的なルートGameObjectとして
  ロードし、既存の`BuildNode`/`DumpComponentProperties`/`ApplyEditToProperty`を
  そのまま再利用する（GameObject/Component単位の処理はシーンかPrefabかを問わないため）
- GameObjectの識別子: シーンモードは`GlobalObjectId`のままだが、Prefabの
  `LoadPrefabContents`が返すのは一時的な非保存シーンのGameObjectであり
  GlobalObjectIdの安定性が未検証だったため、**Prefabモードはヒエラルキーパス
  （例: "Armature/Hips"、ルート自身は空文字）で識別する**方式にした
- `BuildNode`に`hierarchyPath`引数を追加: nullならGlobalObjectId方式（既存動作を維持）、
  文字列ならパス方式
- 新規Unityメソッド: `DumpPrefabHierarchy`・`DumpPrefabGameObjectDetail`・
  `ApplyPrefabGameObjectEdit`（既存のシーン版と対になる）
- backend: 既存の`hierarchy-dump`/`inspector-dump`/`apply-edit`ジョブに
  `prefabPath`（任意）を追加。`prefabPath`があればPrefab版のUnityメソッドを呼ぶ
  （ジョブ種別を増やさず、既存のジョブ名のまま分岐する）
- `GET /api/prefabs`を新設（`routes/scenes.ts`の`scanScenes`と同じFSスキャン方式を
  `.prefab`向けに）
- frontend: `HierarchyPanel`に「シーン/Prefab」の種別切り替えを追加
