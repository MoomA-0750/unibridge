# Context

Phase 1タスク5（**Phase 1最終タスク**）: 手動プレビュー（Unity側修正＋UI）。

一次情報源はこのリポジトリではなくObsidian Vault側 `Human/Projects/Unibridge.md`。
「Phase 1 受け入れ条件（EARS記法）」の「共通・非機能」と「T5」が今回の合格基準。

## Phase 0の判定・実測値

- Unityプレビューはend-to-endで動いたが、**アバターがフレームの約2%しか写っていない**
  （カメラの自動フレーミングが無い）
- シーン自動検出ロジックにバグ: `unity-editor/UnibridgeTools.cs`の
  `TryLoadScene()`で`p.Contains("/scene/")`と小文字決め打ちの判定をしているが、
  実際のプロジェクトは`Assets/Scene/`（大文字S）。C#の`Contains`は大文字小文字を
  区別するため、優先ソートが機能しない
- Unity起動: 初回約5分（Library無し）／2回目以降約25秒。25秒でも「押して待つ」には
  長いため、SSEでの進捗表示が必須
- `GET /api/scenes`（FSスキャン）は0.26秒で高速。Unity起動を伴う`list-scenes`は22.2秒
  （結果はFSスキャン版と同じなので通常は不要）

## 既存backendの状態（そのまま使える）

- `POST /api/jobs` `{name:"screenshot", scenePath?}` → ジョブ投入（BullMQ）
- `GET /api/jobs/:id/logs/stream` → **GETベースのSSE**。ブラウザ標準の
  `EventSource`がそのまま使える（VPMのPOSTベースSSEとは違う）
- `GET /api/scenes` → FSスキャンによる高速なシーン一覧（Unity起動不要）
- `GET /api/preview` → 最新スクリーンショットのPNGを返す
- `GET /api/preview/meta` → 撮影済みか・Unity実行中かのメタ情報
- `unity/process.ts`の`runUnityJob()`・`jobs/worker.ts`は変更不要（そのまま流用）

## 今回直すべきもの

1. `unity-editor/UnibridgeTools.cs`の`CaptureScreenshot()`にカメラの自動フレーミングを追加
2. `TryLoadScene()`の大文字小文字ミスマッチを修正（自動検出時の保険。UIでは
   明示選択が基本になるため優先度は中）
3. frontend: シーン選択・撮影ボタン・進捗ログ表示・撮影結果表示のPreviewPanel

## 環境

- Unity 2022.3.22f1、`phase0-testproj`にUnityTools.cs配置済み（GUID: da68a67e02d477849abf3b113836e0c2）
- 検証には実際にUnityを起動する（初回でなければ約25秒）
- タスク3・4で確認した「ウォッチャーロック」問題がUnity実行（Library/Temp配下への
  大量書き込み）でも起きないか確認すること
