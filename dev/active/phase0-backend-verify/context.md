# Context

## 一次情報源

- Vault: `Human/Projects/Unibridge.md`（要件・ロードマップの全体像。このリポジトリのdev-docsより先にこちらを読むこと。※旧`Boxport.md`からリネーム済み）
- Vault: `Human/Learning/AI駆動開発の進め方(Spec-Driven Development).md`（開発プロセスの方針。Vault=索引・意思決定ログ、このリポジトリ=作業メモリという役割分担）
- 前身リポジトリ: `MoomA-0750/boxport`（GitHub、Private、Archive化済み）。design docや過去の設計判断を確認したい場合はこちらを参照（今後の更新は行われない）

## リポジトリ名変更の経緯（2026-07-23）

当初は既存`boxport`リポジトリをそのまま使い継ぐ方針だったが、ユーザーの意向で新規リポジトリ`unibridge`を作り直す方針に変更。旧`boxport`はGitHub上でArchive化して参照専用にした。持ち込んだのはbackendコード一式（`packages/backend`）と設計ドキュメント（`unity-remote-webui.md`）・Unity側スクリプト（`unity-editor/BoxportTools.cs`）のみ。frontend（SvelteKit）は持ち込んでいない（Next.js作り直しが確定済みのため）。

## 2026-07-23時点で確定した意思決定

- **対象OS**: gco（Linux）・to-fu（Windows）のどちらでも良い、動かしやすい方から着手し、最終的に両対応にする
- **既存backendコード**: まず動作確認してから流用範囲を判断する（このPhase 0の目的そのもの）
- **frontend**: Next.js（React）で新規構築。タイリング/ドッキングUIはdockview等の既存ライブラリ利用を想定（自前実装は避ける）
- **VPMツール**: `vrcget`継続（既存`vpm/vrcget.ts`のまま）
- **Git連携**: ローカルgit CLI（作業ディレクトリで`status`/`commit`/`push`）+ リモートはGitea。Gitea REST APIだけで完結させる設計ではない
- **Phase 1のプレビュー**: ユーザーが明示的に「撮影」ボタンを押した時だけUnityを起動してスクリーンショットを撮る（自動再撮影ではない）
- **Phase 1のスコープ**: プロジェクト選択・パッケージ管理・ファイルブラウザ（アップロード/ダウンロード、数GB級ファイル前提）・Git操作・手動プレビューまで。Hierarchy/Inspector的なシーン編集UIはPhase 2
- **認証**: Tailscaleのネットワークレベル制御のみ。アプリ側の追加認証（Basic認証等）は無し
- **リポジトリ**: `unibridge`（新規作成、Private）。旧`boxport`はArchive化済み

## 対象ホスト情報

- **gco**（Vault: `Data/Homelab/Fedora44(Steam検証用・現居住地).md`）
  - SSH alias: `gco` / LAN IP: `192.0.2.98`（DHCP） / OS: Fedora Linux 44 Workstation / role: VM on mooma-lpve
  - **Tailscale導入済み**（2026-07-24確認、tailnet上のホスト名`general-console`、Tailscale IP `198.51.100.113`）
  - 元々はwinebox-steamworks-bridge調査用に構築。Android Studio導入済みだがUnity/Node/pnpm/vrcget等は未確認
- **to-fu**（Vault: `Data/Homelab/to-fu.md`）
  - SSH alias: `tofu` / LAN IP: `192.0.2.5`（DHCP固定） / Tailscale IP: `198.51.100.11`
  - OS: Windows 11 / HW: Ryzen 7 3700X, RTX 3060（Vulkan対応）, RAM 96GB, NVMe 1TB
  - 「メインPC」表記だがモニター等は繋がず遠隔操作対象として運用。Tailscale導入済み
  - VRChatアバター改変で普段からUnity・VCC（VRChat Creator Companion）を使っている本命機の可能性が高い（Vault: `AI/Context/hobbies.md`）→ 環境構築の手間が少ない分、**Phase 0はこちらから着手する**（2026-07-24、ユーザーと合意済み）

## Gitea到達性についての注意

Git連携の検証には実家TrueNAS上のGiteaへの疎通が必要。gco・to-fuとも現在Tailscale導入済みのため、どちらからでも実家Giteaに届くはず（未検証、Phase 0の中で実際に疎通確認する）。

## 参考: 持ち込んだbackendのファイル構成（2026-07-23時点）

```
packages/backend/src/
├── config.ts
├── index.ts
├── git/{gitea.ts, local.ts}
├── jobs/{queue.ts, types.ts, worker.ts}
├── projects/{manager.ts, meta.ts, watcher.ts}
├── redis.ts
├── routes/{files.ts, git.ts, jobs.ts, preview.ts, projects.ts, scenes.ts, vpm.ts}
├── unity/process.ts
└── vpm/{manifest.ts, registry.ts, types.ts, vrcget.ts}
```

`pnpm-lock.yaml`は持ち込んでいない（旧repoのlockfileはfrontend分の依存も含んでいたため）。Phase 0の`pnpm install`実行時に新規生成される。

## Unity側

`unity-editor/UnibridgeTools.cs` を対象UnityプロジェクトのAssets/Editorに配置する前提（`-executeMethod`呼び出し用）。

※Phase 0開始時点のファイル名は `BoxportTools.cs`（クラス名 `BoxportTools`、環境変数 `BOXPORT_SCREENSHOT_DIR` / `BOXPORT_SCENE_PATH`）だったが、Phase 0完了後に `UnibridgeTools.cs` / `UnibridgeTools` / `UNIBRIDGE_SCREENSHOT_DIR` / `UNIBRIDGE_SCENE_PATH` へリネームした（2026-07-27）。findings.md内の記述は検証当時のファイル名のままなので読み替えること。
