# unibridge

Unity をブラウザから操作するための Web アプリケーションです。VRChat のアバター改変やワールド編集を中心に、Unity プロジェクトの管理から編集、アップロードまでを PC・スマートフォン・タブレットから行えます。

Unity が動く PC に unibridge をセットアップし、同じ LAN や Tailscale 経由で接続します。

![Web UI のアバター編集画面](docs/screenshots/avatar-ui.png)

![Web UI の編集画面](docs/screenshots/web-ui.png)

## 主な機能

| 機能 | 内容 |
| --- | --- |
| Unity エディタ | Hierarchy、Inspector、Scene、Project、Console、Game ビュー。パネルの並びを変更・保存できます。 |
| アバター・ワールド編集 | GameObject や Prefab の追加・削除、コンポーネントやプロパティの編集、BlendShape、マテリアル、参照の設定。 |
| Scene・Game | 映像のストリーム表示、視点操作、Play・Pause・Step。GUI モードでは Unity のツールウィンドウやダイアログも操作できます。 |
| VRChat アップロード | アバター・ワールドの新規作成と上書き、PC・Android（Quest）向けビルド。 |
| AI | Claude Code、Codex、Antigravity CLI（agy）を同じ AI パネルから利用できます。 |
| VPM パッケージ | vrc-get を使ったパッケージ管理、更新、リポジトリの登録、カタログ。 |
| ファイル・Git | ファイル操作、unitypackage の取り込み、commit・push・pull、GitHub・Gitea のリモート作成。 |
| ライブラリ | BOOTH の品やファイルの整理、プロジェクトでの利用、任意の BOOTH Library Manager 連携。 |
| 画面内ブラウザ | サーバー上の Chromium を操作し、ダウンロードしたファイルをプロジェクトへ取り込めます。 |
| 操作履歴 | 対応する編集操作の直前のファイルを保存し、変更を巻き戻せます。 |
| 環境移行 | 移行前の Git 状態の確認、設定のエクスポート・インポート。 |
| 言語 | 日本語・English。既定はブラウザの言語に従います。 |

## セットアップ

### Windows アプリ

![Windows アプリの設定画面](docs/screenshots/windows-settings.png)

Windows では WinUI 3 の常駐アプリを利用できます。Web 画面、バックエンド、Redis の起動・停止と設定をまとめて管理します。

インストーラーは [GitHub Releases](https://github.com/MoomA-0750/unibridge/releases) からダウンロードできます（現在はベータ版です）。

- 最新ベータ版: [unibridge-setup-0.1.7-202612221723.exe](https://github.com/MoomA-0750/unibridge/releases/download/v0.1.7-beta/unibridge-setup-0.1.7-202612221723.exe)（[リリースノート](https://github.com/MoomA-0750/unibridge/releases/tag/v0.1.7-beta)）

インストーラー `unibridge-setup-*.exe` を実行すると、通常は管理者権限なしで `%LOCALAPPDATA%\Programs\unibridge` にインストールされます。更新も同じ手順で行います。

Unity と vrc-get を別途用意し、アプリの設定で Unity プロジェクトの保存先と Unity Editor の実行ファイルを指定してください。起動したらブラウザで **http://localhost:3000** を開きます。

インストーラーを自分でビルドする場合は、Windows 上で PowerShell 7、.NET SDK 9、pnpm、Inno Setup 6、Node.js と Redis の Windows 用 ZIP を用意します。

```powershell
pwsh -File scripts/package/build-win.ps1 -Work C:\Temp\unibridge-build -NodeZip C:\Temp\node-win-x64.zip -RedisZip C:\Temp\redis-win-x64.zip
```

出力先は指定した作業フォルダの `dist` です。ソースは [app/](app/)、ビルド手順は [scripts/package/build-win.ps1](scripts/package/build-win.ps1) にあります。

### ソースコードから起動

必要なもの

- Node.js 22、pnpm 9（CI で使用している構成）
- Redis（Docker Compose または既存の Redis サーバー）
- Unity 2022.3.x（VRChat プロジェクトに対応するバージョン）
- [vrc-get](https://github.com/vrc-get/vrc-get)（VPM 操作に必要）
- Git（Git 操作に必要）
- Chromium 系ブラウザ（画面内ブラウザを使う場合）

```bash
git clone https://github.com/MoomA-0750/unibridge.git
cd unibridge
pnpm install --frozen-lockfile
cp packages/backend/.env.example packages/backend/.env
```

Windows の PowerShell では最後の行をこちらに置き換えます。

```powershell
Copy-Item packages/backend/.env.example packages/backend/.env
```

`packages/backend/.env` を開き、少なくとも `UNITY_EDITOR_PATH` と `PROJECTS_ROOT` を環境に合わせて変更します。

```bash
pnpm docker:up
pnpm dev
```

既存の Redis を使う場合は `REDIS_HOST` と `REDIS_PORT` を設定し、`pnpm docker:up` を省略できます。

ブラウザで **http://localhost:3000** を開くとプロジェクト一覧が表示されます。「Unityで開く」から編集画面に進みます。

Unity との連携に必要な Editor スクリプトはバックエンドがプロジェクト内に配置・更新します。手作業でコピーする必要はありません。

## リモート接続

スマートフォンや別の PC からは、ホストの LAN アドレスまたは Tailscale のホスト名を使ってポート 3000 に接続します。バックエンドへの API リクエストは Web 画面が中継するため、通常はポート 3001 を開放する必要はありません。

unibridge 自体にはユーザー認証機能がありません。信頼できる LAN やアクセスを制限した Tailscale ネットワークで使用してください。インターネットに直接公開すると、Unity プロジェクトの編集やファイル操作へのアクセスを許してしまいます。

## AI パネル

使用する AI の CLI を、unibridge が動作する PC にインストールし、その端末でログインしてください。

| AI | 使用する CLI |
| --- | --- |
| Claude Code | `claude` |
| Codex | `codex` |
| Antigravity | `agy` |

入力欄のモデルメニューから、AI とモデルをまとめて選択できます。会話の保存・再開、画像添付、返答の停止、unibridge の MCP ツールを使った Unity への操作依頼に対応しています。別の AI を選ぶと、新しい会話が始まります。

Codex と Antigravity のモデル一覧はインストールされた CLI から取得します。取得に失敗した場合は前回取得したモデルがあれば表示し、モデル一覧の再取得や再ログインを案内します。

Antigravity の認証切れが Windows の通常起動環境で発生した場合は、unibridge が動作する Windows デスクトップから PowerShell を開き、次を実行して認証を完了してください。

```powershell
agy acp --login
```

認証後、AI パネルからモデル一覧を再取得します。

AI ごとの利用枠・契約は各サービスに従います。CLI 固有の拡張機能や許可モード、推論の設定には対応状況の違いがあります。

## BOOTH Library Manager（BLM）との連携

BLM は任意です。使用している環境では、既定で BLM のデータを読み取り専用で同期できます。

品を選び「BLM へ引き渡す」を実行すると、確認のうえ BLM のデータベースと保存フォルダを更新します。更新前にデータベースをバックアップし、BLM が起動中の場合や確認済みのデータベース構造と異なる場合は書き込みを停止します。引き渡した品は BLM を正本として扱います。

unibridge は BOOTH のログイン情報や Cookie を保持せず、購入履歴の巡回やダウンロードの自動化も行いません。ライブラリのデータはホスト PC 上で管理します。

## 設定とデータ

主な環境変数は [packages/backend/.env.example](packages/backend/.env.example) を参照してください。

| 環境変数 | 内容 |
| --- | --- |
| `UNITY_EDITOR_PATH` | Unity Editor の実行ファイル |
| `PROJECTS_ROOT` | Unity プロジェクトを格納する親フォルダ |
| `PORT` | バックエンドのポート（既定 3001） |
| `REDIS_HOST` / `REDIS_PORT` | Redis の接続先 |
| `REDIS_PASSWORD` | Redis のパスワード（必要な場合） |
| `UNIBRIDGE_CONFIG_DIR` | 設定・データの保存先（既定 `~/.unibridge`） |
| `BROWSER_EXECUTABLE` | 画面内ブラウザに使用する実行ファイル |
| `UNITY_DAEMON_IDLE_MS` | 常駐 Unity を終了するまでの無操作時間 |
| `CODEX_BIN` / `AGY_BIN` | AI CLI の実行ファイルを明示する場合 |

Web 画面の設定から表示言語、レイアウト、Git アカウントなどを変更できます。

別の PC へ移行する場合は、設定の「環境移行」を開くと、プロジェクトの Git 状態を確認し、レイアウトや VPM リポジトリなど対象の設定をエクスポート・インポートできます。Git のアクセストークンなどの秘密情報は移行ファイルに含まれないため、移行先で設定し直してください。

## 停止・トラブルシューティング

- Windows アプリでは常駐アプリから停止できます。
- ソースコードから起動している場合は、`pnpm dev` を実行したターミナルで Ctrl+C を押します。専用の Redis を Docker Compose で起動した場合は `pnpm docker:down` で停止できます。
- Unity の編集内容を保存し、アップロードや Git 操作などのバックグラウンド処理が終了してから停止してください。
- 画面が開かない場合は、ホスト上で `http://localhost:3000` と `http://localhost:3001/health` を確認してください。
- Windows で Unity の GUI 操作や AI の認証が必要な場合は、ログオン済みのデスクトップ環境で unibridge を起動してください。

## アーキテクチャ

```text
ブラウザ（PC / スマートフォン / タブレット）
    │ HTTP / HTTPS
    ▼
Next.js / React / dockview（:3000）
    │ API リクエストの中継
    ▼
Hono / Node.js（:3001）
    ├── BullMQ / Redis  — ジョブキュー
    ├── Unity Editor   — C# スクリプトによる操作・映像
    ├── vrc-get / Git  — パッケージ・リポジトリ管理
    ├── Chromium      — 画面内ブラウザ
    └── AI CLI        — Claude Code / Codex / Antigravity
```

| ディレクトリ | 内容 |
| --- | --- |
| [packages/frontend/](packages/frontend/) | Web UI |
| [packages/backend/](packages/backend/) | API、ジョブ、外部ツール連携 |
| [unity-editor/](unity-editor/) | Unity Editor との連携用 C# スクリプト |
| [app/](app/) | Windows 常駐アプリ |
| [installer/](installer/) | Windows インストーラー |
| [dev/checks/](dev/checks/) | 動作確認と回帰テスト |

## 開発

```bash
pnpm dev
pnpm build
pnpm check
```

`pnpm check` は型検査やリポジトリ固有のチェックを実行します。機能の詳細と対応状況は [SPEC.md](SPEC.md)、実装上の判断は [docs/decisions.md](docs/decisions.md) を参照してください。
