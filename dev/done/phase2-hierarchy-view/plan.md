# Plan

## Unity側
`unity-editor/UnibridgeTools.cs`に`DumpHierarchy`を追加。
`GameObjectNode`（id/name/active/components/position/rotation/scale/children）を
再帰的に構築し、`JsonUtility.ToJson`でシリアライズしてscreenshotDir配下の
`hierarchy.json`に書き出す。idは`GlobalObjectId.GetGlobalObjectIdSlow`（後続タスクで
GameObjectを参照するための安定識別子）。

## backend
- `jobs/types.ts`に`hierarchy-dump`ジョブ種別を追加
- `jobs/worker.ts`に対応するcaseを追加（`runUnityJob`でUnity起動）
- `routes/jobs.ts`の投入スキーマに`hierarchy-dump`を追加
- `routes/hierarchy.ts`を新設: `GET /api/hierarchy`でhierarchy.jsonを返す
  （ダンプ自体は既存の`POST /api/jobs`＋SSEログストリームで行う。専用の
  トリガーエンドポイントは作らず、Phase 1のpreviewと同じ設計に揃えた）

## frontend
- `HierarchyPanel`: シーン選択→「更新」でジョブ投入→SSEで進捗表示→完了後に
  `GET /api/hierarchy`を再取得してツリー表示。マウント時に既存のダンプが
  あれば先に表示する（Unity起動を待たせない）
- 再帰的な`TreeNode`コンポーネント: 深さ2階層目以降はデフォルトで畳んでおく
  （ボーン構造等が深くなりがちなため）。非アクティブなGameObjectは斜体グレーで表示

## 検証
- curlでジョブ投入→完了→`GET /api/hierarchy`の内容確認
- 実ブラウザで既存ダンプの表示・展開/折りたたみ操作を確認
