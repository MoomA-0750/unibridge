# Plan

## Unity側
`PropertyEntry`に`path`（`SerializedProperty.propertyPath`）・`type`
（`SerializedPropertyType`名）・`editable`（Integer/Boolean/Float/Stringのみtrue）を追加。

`ApplyGameObjectEdit`を新設: `-targetId`・`-editsPath`（編集内容JSONファイル）・
`-scenePath`を受け取り、`componentIndex`（`GetComponents<Component>()`のnull除外後の
インデックス。ダンプ時と同じ絞り込みに揃える）+`path`で対象の`SerializedProperty`を
特定し、型に応じて値を書き込み`ApplyModifiedProperties()`。**1件でも失敗したら
例外がSaveSceneの手前で投げられるため保存されない**（部分的な破損防止）。
すべて成功したら`EditorSceneManager.SaveScene()`で保存。

## backend
- `jobs/types.ts`に`apply-edit`（`targetId`・`edits[]`・`scenePath?`）を追加
- `jobs/worker.ts`: `edits`配列を一時JSON（`edits.json`）に書き出してから
  `-editsPath`でUnityに渡す（コマンドライン引数の長さ・エスケープ問題を避けるため）
- `routes/jobs.ts`の投入スキーマに追加

## frontend
- `HierarchyPanel`のInspector表示で、`editable`なプロパティに入力コントロールを出す
  （Boolean→checkbox、Integer/Float→number input、String→text input）
- ローカルに`pendingEdits`（`Map<"componentIndex:path", PropertyEdit>`）を保持し、
  「変更したN件を保存」ボタンで一括適用
- 保存成功後は**必ずUnity経由で再取得**して表示する（楽観的更新はしない。
  保存失敗時はpendingEditsを保持したまま、シーン側は変更前のまま）

## 検証
- curl: Boolean・Integerプロパティの編集→保存→再ダンプで実際に反映されていることを確認
- curl: 一部が不正な編集バッチを送り、全体が失敗して**何も保存されない**ことを確認
  （EARS「変更前の値を維持する」の直接的な検証）
- 実ブラウザでcheckbox・number inputの編集→保存→再取得表示までのend-to-endを確認
