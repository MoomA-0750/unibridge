# Context

Phase 2タスク3: プロパティ編集・保存。

一次情報源はこのリポジトリではなくObsidian Vault側 `Human/Projects/Unibridge.md`。
「Phase 2 受け入れ条件（EARS記法、ドラフト）」の「T3」が今回の合格基準。
**構造的な変更（GameObject/コンポーネントの追加・削除）はスコープ外。プロパティ値の編集のみ。**

## タスク2で用意済みのもの・今回変更するもの

- `PropertyEntry`（`unity-editor/UnibridgeTools.cs`）に`path`（`SerializedProperty.propertyPath`、
  書き込み時の再特定に使う）と`type`（`SerializedPropertyType`名）と`editable`
  （Integer/Boolean/Float/Stringのみtrue）を追加する
- 編集対象の絞り込み: Vector3・ObjectReference・Enum・Color等の複合型は今回は
  読み取り専用のまま（単純型のみ編集可能にする、というタスク2完了時の申し送り方針）

## 実装方式

- Unity側: `ApplyGameObjectEdit`を新設。`-targetId`・`-editsPath`（編集内容を書いた
  JSONファイルのパス）・`-scenePath`を受け取る。componentIndex+propertyPathで対象の
  `SerializedProperty`を特定し、型に応じて書き込み→`ApplyModifiedProperties()`→
  シーン保存。**途中で1件でも失敗したら保存せず中断する**（部分的な破損を防ぐ、EARS T3）
- backend: `edits`配列をJSONファイルに書き出してから`-editsPath`でUnityに渡す
  （コマンドライン引数の長さ・エスケープ問題を避けるため。Unity側は既にファイル経由の
  JSON入出力パターンを使っているのでこの方式に揃える）
- frontend: `HierarchyPanel`のInspector表示で、`editable`なプロパティには
  入力コントロール（bool→checkbox、number→number input、string→text input）を出し、
  ローカルに保留中の変更を持たせる。「保存」ボタンで一括適用→SSE進捗→
  成功したらInspectorを再取得（Unityの実際の保存結果を必ず確認する。楽観的更新はしない）

## タスク2からの重要な申し送り

「シーン選択ドロップダウンの現在値ではなく、実際に表示中のツリー・Inspectorが
由来するシーン（`dumpedScenePath`）を使う」という教訓を編集の保存でも徹底する。
