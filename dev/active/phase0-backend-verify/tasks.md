# Tasks

## 準備
- [ ] 対象機を選ぶ（gco or to-fu）
- [ ] Node.js / pnpm 導入確認
- [ ] Redis起動確認（`pnpm docker:up`）
- [ ] vrcgetバイナリ導入
- [ ] 検証用VRChatアバタープロジェクト（VCC管理下）を用意し、`unity-editor/BoxportTools.cs`を配置
- [ ] `.env`（`packages/backend/.env.example`参照）を用意し`PROJECTS_ROOT`等を設定

## モジュール別動作確認（各項目: 動いた/動かなかった/要改修 と 流用判定を記録）

- [ ] `projects/*` + `routes/projects.ts` — プロジェクト一覧・切り替え
  - 判定:
- [ ] `vpm/vrcget.ts` + `routes/vpm.ts` — パッケージ一覧・インストール
  - 判定:
- [ ] `git/local.ts` + `git/gitea.ts` + `routes/git.ts` — status/commit/push、Gitea連携
  - 判定:
- [ ] `unity/process.ts` + `routes/preview.ts` — Unity起動・スクリーンショット取得
  - 判定:
- [ ] `routes/files.ts` — ファイルブラウザ（アップロード/ダウンロード、大容量ファイル）
  - 判定:
- [ ] `routes/scenes.ts` — シーン一覧取得
  - 判定:
- [ ] `jobs/*` — BullMQジョブキュー全体の土台としての妥当性
  - 判定:

## まとめ
- [ ] 破棄/大幅改修と判定したモジュールの原因を整理
- [ ] Phase 1に進めるか、追加のPhase 0調査が必要か結論を出す
- [ ] 結論をVault側 `Human/Projects/Boxport.md` に反映する
