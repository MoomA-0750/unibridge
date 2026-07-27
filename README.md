# unibridge

Unity アバター編集 Web UI リモートクライアント。
自宅・自室内マシン上の Unity をブラウザ（スマホ・タブレット・PC）から操作するためのインターフェースです。

前身は [`boxport`](https://github.com/MoomA-0750/boxport)（Private、Archive化済み）。要件を仕切り直し、リポジトリも作り直して`unibridge`として再スタートしました（2026-07-23）。

## 概要

unibridge は、Unity エディタをリモートで操作し、VRChatアバターの編集・VPMパッケージ管理・ファイル管理・Git操作を行うための Web アプリケーションです。Tailscale を利用し、外出先からスマートフォンやタブレットを使って自宅内マシン上で動作する Unity を操作することを目的としています。

## 現在のステータス（2026-07-27）

- **frontend は未着手**: Next.js（React）で新規構築予定。タイリング/ドッキングUIのエコシステムの厚さを重視して選定した
- **backend（Hono/BullMQ/vrcget/git連携）は前身`boxport`から引き継ぎ、Phase 0で動作確認済み**: to-fu（Windows）実機で全モジュールを検証し、流用判定を確定させた。結果は [`dev/active/phase0-backend-verify/tasks.md`](dev/active/phase0-backend-verify/tasks.md)（判定）と [`findings.md`](dev/active/phase0-backend-verify/findings.md)（実測ログ）を参照
  - 破棄と判定したのは `routes/files.ts` のみ（大容量バイナリのアップロード/ダウンロードが未実装のため作り直し）。残りは「そのまま流用」または「原因特定済みの改修」
- 要件・仕様（EARS記法によるPhase 1 Spec含む）の一次情報源はこのリポジトリではなくObsidian Vault側 `Human/Projects/Unibridge.md`。このリポジトリはコード＋作業メモリ、Vaultが索引・意思決定ログという役割分担

## アーキテクチャ（前身`boxport`からの引き継ぎ、frontendはNext.jsで新規構築）

```text
ブラウザ（スマホ / タブレット / PC）
    ↓ (Tailscale 経由)
unibridge Web UI
    ├── フロントエンド (Next.js、未着手)
    └── バックエンド API (Hono / Node.js、boxportから引き継ぎ・Phase 0で検証済み)
            ├── ジョブキュー (BullMQ + Redis)
            └── Unity プロセス制御
                    ↓
                Unity Editor (UnibridgeTools.cs)
```

## セットアップ

### 必須環境

- **Node.js**: v18 以上
- **pnpm**: パッケージマネージャ
- **Docker**: Redis (ジョブキュー用) の実行に必要
- **Unity**: 2022.3.x 推奨 (Vulkan 対応環境)
- **vrcget**: VRChat Package Manager操作用CLI

### インストール

```bash
pnpm install
```

### 開発用サーバーの起動（現時点はbackendのみ）

```bash
pnpm docker:up   # Redis起動
pnpm dev         # backend起動（http://localhost:3001）
```

- **Docker 停止**: `pnpm docker:down`

## 設定

`packages/backend/.env` を作成し、環境に合わせて設定を変更してください（`.env.example` を参照）。

主な設定項目:
- `PORT`: バックエンドのポート番号 (デフォルト: 3001)
- `UNITY_EDITOR_PATH`: Unity.exe / unity-editor の実行ファイルパス
- `PROJECTS_ROOT`: Unity プロジェクトが格納されているルートディレクトリ
- `REDIS_HOST`, `REDIS_PORT`: Redis の接続情報

## Unity 側の準備

Unity プロジェクトの `Assets/Editor` フォルダに、`unity-editor/UnibridgeTools.cs` を配置する必要があります。
これにより、バックエンドからの `-executeMethod` 呼び出しが可能になります。

---

前身`boxport`時代の詳細な設計思想については `unity-remote-webui.md` を参照してください（一部は現行方針と異なる箇所があります。最新の方針はVault側`Human/Projects/Unibridge.md`を優先してください）。
