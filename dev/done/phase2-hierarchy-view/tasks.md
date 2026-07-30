# Tasks

Vault `Human/Projects/Unibridge.md` の「Phase 2 T1: Hierarchy表示」の受け入れ条件を満たすことがゴール。

## Unity側
- [x] `DumpHierarchy`メソッドを追加（GameObject階層をJSONダンプ）
- [x] `GlobalObjectId`による安定識別子の付与（Task 2・3で使う想定）

## backend
- [x] `jobs/types.ts`・`jobs/worker.ts`に`hierarchy-dump`ジョブを追加
- [x] `routes/jobs.ts`の投入スキーマに追加
- [x] `routes/hierarchy.ts`新設（`GET /api/hierarchy`）

## frontend
- [x] `HierarchyPanel`実装（シーン選択・更新ボタン・SSE進捗・ツリー表示）
- [x] マウント時に既存ダンプがあれば先に表示
- [x] 深い階層のデフォルト折りたたみ、非アクティブGameObjectの視覚的区別

## 検証
- [x] curl: ジョブ投入→完了→`GET /api/hierarchy`の内容確認
      （`phase0-testproj`の`base.unity`で実施。VRCAvatarDescriptor付きの
      アバタールート"Plum"、Armature/Hipsのボーン階層、衣装パーツ等が
      正しくダンプされることを確認）
- [x] 実ブラウザで既存ダンプの表示・展開/折りたたみ操作を確認
- [x] `tsc --noEmit` / `eslint .` 通過確認

## まとめ
- [x] 受け入れ条件の充足状況を記録する
- [x] 次タスク（Inspector表示）に申し送る事項を整理する
- [x] 結論をVault側 `Human/Projects/Unibridge.md` に反映する

### 受け入れ条件の充足状況（Phase 2 T1）

| 条件 | 状況 |
|---|---|
| シーンを開いた時、Unity経由でGameObject階層を取得・表示 | ✅ curl・実ブラウザで確認済み |
| 各GameObjectの名前・アクティブ状態・コンポーネント一覧を表示 | ✅ 実装・確認済み（コンポーネントは種類名の一覧。詳細プロパティはTask 2） |
| 取得中は進捗を表示 | ✅ SSEログ表示を実装（Phase 1 Previewと同一パターン） |
| 失敗時に失敗の事実とログを表示 | ✅ 既存の`routes/jobs.ts`のSSE `done`イベントをそのまま利用 |

### 次タスク（Inspector表示）への申し送り

- 各GameObjectノードの`id`（`GlobalObjectId`）を使って、選択したGameObjectの
  詳細を取得する新しいUnityバッチメソッド（例: `DumpComponentDetails`）が必要。
  `GlobalObjectId.GlobalObjectIdentifierToObjectSlow`で文字列からGameObjectを
  逆引きできる
- コンポーネントのプロパティを汎用的にダンプするには`SerializedObject`/
  `SerializedProperty`を使ったリフレクションが必要になりそう
  （`UnityEditor.SerializedObject`経由でイテレートするのが一般的な方法）
- `HierarchyPanel`の`TreeNode`はクリックで選択状態を持たせられるよう
  拡張する想定（現在は表示のみ、クリックハンドラなし）
