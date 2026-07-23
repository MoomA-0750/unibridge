# Phase 0: 引き継いだbackendの動作確認とモジュール別流用判定

## 背景

前身リポジトリ`boxport`（2026-05頃にvibe codingで書かれ、一度も実機で動作確認されないまま約2ヶ月放置）から、backendコード一式と設計ドキュメント（`unity-remote-webui.md`, `unity-editor/BoxportTools.cs`）だけをこの`unibridge`にコピーして持ち込んだ（2026-07-23、リポジトリを作り直す方針に変更したため）。`boxport`自体はGitHub上でArchive化して参照用に残してある。

要件・意思決定の全体像はVault側 `Human/Projects/Boxport.md`（プロジェクトノート自体はリポジトリ名変更後も同じファイルで管理、内容は本リポジトリ名に更新済み）が一次情報源。このplan.mdはそこから逆算した最初の1タスク分。

frontend（SvelteKit）は持ち込んでいない。Next.jsで新規に作り直すことが確定済みのため。

## スコープ

対象: `packages/backend` 配下の以下のモジュール。**Phase 0はto-fu（Windows）から着手する**（2026-07-24決定、普段のVRChatアバター改変で実際にUnity/VCCを使っている本命機のため環境構築コストが低い）。gcoでのLinux側検証は本タスクが一段落してから行う（両OS対応は最終目標だが、Phase 0はまず1台で「動くか」を確認するのが目的）。

- `projects/manager.ts`, `projects/meta.ts`, `projects/watcher.ts` — プロジェクト一覧・切り替え
- `vpm/vrcget.ts`, `vpm/manifest.ts`, `vpm/registry.ts` — vrcget経由のVPMパッケージ操作
- `git/local.ts`, `git/gitea.ts` — ローカルgit CLI実行 + Gitea連携
- `unity/process.ts` — Unityプロセスの起動（スクリーンショット手動撮影の土台）
- `jobs/queue.ts`, `jobs/worker.ts`, `jobs/types.ts` — BullMQジョブキュー
- `routes/*.ts` — 上記を叩くHTTP API一式

## スコープ外

- frontendの新規構築（Next.js） — このタスクの範囲外、Phase 1で着手
- Hierarchy/Inspector等のシーン編集UI・機能 — Phase 2以降
- VRChatへの実アバターアップロード（SDKビルド＆アップロード） — スコープ外（未定、将来検討）

## 進め方

1. 対象機（gco or to-fu）にNode.js/pnpm、Redis（docker compose）、vrcgetバイナリ、テスト用のVRChatアバタープロジェクト（既存のVCC管理下のプロジェクトでよい）を用意する
2. `pnpm install`（この時点でlockfileが新規生成される。旧`boxport`のlockfileはfrontend分を含んでいたため持ち込んでいない） → `pnpm docker:up` → `pnpm --filter backend dev` でbackendを起動する
3. 各モジュールに対応するAPIルートを実際に叩き、動く/動かない/要改修を確認する（curlや簡単なHTTPクライアントで十分、frontendはまだ無い）
4. モジュールごとに「そのまま流用」「改修して流用」「破棄して作り直し」を判定し、理由を`tasks.md`に記録する
5. Gitea連携は実家TrueNAS上のGiteaへの疎通が前提。to-fuはTailscale導入済みなので実家Giteaに届くはず（未検証、実際に疎通確認する）

## 完了条件

- 対象モジュール全てについて流用判定が`tasks.md`に記録されている
- 動作しなかった/要改修と判定したモジュールについて、原因（環境差異・コードの誤り・設計不備等）が一言メモされている
- 次にやるべきこと（Phase 1着手 or 追加のPhase 0調査）が明確になっている
