# Plan

## Unity側
- `BuildNode`に`hierarchyPath`引数を追加（nullならGlobalObjectId方式、
  文字列（ルートは""）ならPrefabのヒエラルキーパス方式）
- `HierarchyDump`に`scenePath`/`prefabPath`両方のフィールドを持たせ、
  モードに応じて片方だけ埋める（JsonUtilityのnull string扱いの不安定さを避けるため
  常に両方文字列で埋める）
- `DumpPrefabHierarchy`・`DumpPrefabGameObjectDetail`・`ApplyPrefabGameObjectEdit`を
  新設。`PrefabUtility.LoadPrefabContents`/`SaveAsPrefabAsset`/`UnloadPrefabContents`を使い、
  既存の`BuildNode`/`DumpComponentProperties`/`ApplyEditToProperty`をそのまま再利用

## backend
- `GET /api/prefabs`新設（`routes/scenes.ts`と同じFSスキャン方式）
- 既存の`hierarchy-dump`/`inspector-dump`/`apply-edit`ジョブに`prefabPath`（任意）を
  追加し、指定時はPrefab版のUnityメソッドを呼ぶよう分岐（ジョブ種別は増やさない）

## frontend
- `HierarchyPanel`に「シーン/Prefab」種別セレクタを追加、選択に応じて
  シーン/Prefabのドロップダウンを出し分ける
- `dumpedScenePath`と対になる`dumpedPrefabPath`を追加し、Inspector取得・保存で
  実際にダンプされた対象を正しく使う

## 検証
- curl: Prefabの階層ダンプ・子GameObject（Armature/Hips）のInspector取得・
  プロパティ編集→保存→再ダンプでの反映確認
- 実ブラウザ: Prefabルート自身（targetId=""）の選択で発見したバグの修正確認
