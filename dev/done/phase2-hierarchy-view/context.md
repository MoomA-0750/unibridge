# Context

Phase 2タスク1（Phase 2着手・最初のタスク）: Hierarchy表示の縦切り。

一次情報源はこのリポジトリではなくObsidian Vault側 `Human/Projects/Unibridge.md`。
「Phase 2 受け入れ条件（EARS記法、ドラフト）」の「T1」が今回の合格基準。

## 実装方式（Vaultで決定済み）

Unity側でバッチメソッドを実行し、GameObject階層をJSONにダンプする方式。
自前YAMLパーサーは今回採用しない（将来検討の選択肢として残す）。

Phase 1のプレビュー撮影（`CaptureScreenshot`）と全く同じ設計パターンを踏襲する:
- `unity-editor/UnibridgeTools.cs`に新しいバッチメソッドを追加
- `jobs/types.ts`に新しいジョブ種別を追加、`jobs/worker.ts`で`runUnityJob`を呼ぶ
- 結果はUnity実行後のJSONファイルとしてscreenshotDir配下に出力→backendがそれを読んで返す
- frontend側はPhase 1の`PreviewPanel`と同じ「ジョブ投入→SSEで進捗表示→完了後に結果表示」パターン

## GameObjectの識別子

後続タスク（Task 2のInspector、Task 3の編集）でGameObjectを一意に参照する必要があるため、
`GlobalObjectId.GetGlobalObjectIdSlow(go).ToString()`を各ノードのidとして使う
（Unity EditorがEditor拡張向けに提供する、シーンをまたいでも安定した参照方式）。

## 使えるもの（Phase 1で確立済みのパターン）

- `unity/process.ts`の`runUnityJob()`・`jobs/worker.ts`のジョブディスパッチ・
  `routes/jobs.ts`のSSEログストリーミング（GETベース、`EventSource`がそのまま使える）
- frontend: `lib/api.ts`のパターン、`DockviewShell.tsx`のパネル差し替えパターン、
  `eslint-config-next`の`react-hooks/set-state-in-effect`への対処（disableコメント）
- `phase0-testproj`が検証用プロジェクトとして使える（Unity 2022.3.22f1、Library生成済み）

## 今回はスコープ外

- Inspectorでのプロパティ表示（Task 2）
- 編集・保存（Task 3）
- Prefab対応（Task 4、シーンのみ扱う）
- ペイン内タブ等のタイリング仕上げ（Task 5）

Task 1は「Hierarchyツリーを読み取り専用で表示する」ところまで。
