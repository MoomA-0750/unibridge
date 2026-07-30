# Plan

## Unity側（`unity-editor/UnibridgeTools.cs`）

### 1. シーン自動検出の大文字小文字バグ修正
`TryLoadScene()`の`p.Contains("/scene/")`を`IndexOf(..., StringComparison.OrdinalIgnoreCase)`に変更。

### 2. カメラの自動フレーミング（`FrameCameraOnContent`）
- シーン内の`SkinnedMeshRenderer`（無ければ`Renderer`全般）から合成バウンディングボックスを求める
- 縦方向はvFOV、横方向はhFOV（aspect考慮）でそれぞれ「ちょうど収まる距離」を計算し、
  大きい方を採用（対角線基準の球フィットだと実測で遠くなりすぎた。詳細はfindings.md）
- 1.15倍の余白を持たせてカメラ位置・向きを設定

## backend
- 特に変更不要（`routes/preview.ts`・`routes/jobs.ts`・`jobs/worker.ts`・`unity/process.ts`は
  そのまま流用）
- ウォッチャーのEBUSYログ抑制（無視対象ディレクトリ配下でのエラーは黙らせる。副産物、下記参照）

## frontend
- `PreviewPanel`: シーン選択（`GET /api/scenes`）→撮影ボタン→
  `POST /api/jobs`でジョブ投入→`EventSource`で`GET /api/jobs/:id/logs/stream`を購読
  （GETベースのSSEなのでブラウザ標準APIがそのまま使える。VPMのPOSTベースSSEとは違う）
  →完了したら`GET /api/preview`の画像を再取得して表示

## 検証
- Unity実機でスクリーンショットを撮影し、アバターのフレーミングを目視確認
- 実ブラウザでシーン選択→撮影→進捗ログ→画像更新のend-to-endを確認
- Unity実行中に「ウォッチャーロック」問題（タスク3・4で確認したパターン）が
  起きないか確認する
