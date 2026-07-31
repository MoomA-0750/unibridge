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
                    ↓ (HTTP / ローカルループバック)
                常駐 Unity Editor (UnibridgeTools.cs)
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

常駐Unity（後述）の設定:
- `UNITY_DAEMON_ENABLED`: `false` にすると常駐を使わず、操作のたびにUnityを起動する従来方式に戻る（デフォルト: 有効）
- `UNITY_DAEMON_IDLE_MS`: 無操作でこの時間が過ぎたら常駐を終了させる（デフォルト: 600000 = 10分）
- `UNITY_DAEMON_STARTUP_TIMEOUT_MS`: 常駐の起動完了を待つ上限（デフォルト: 300000 = 5分）
- `UNITY_DAEMON_REQUEST_TIMEOUT_MS`: 1操作あたりの上限（デフォルト: 300000 = 5分）

## Unity 側の準備

Unity プロジェクトの `Assets/Editor` フォルダに、`unity-editor/UnibridgeTools.cs` を配置する必要があります。

**配置し直したら常駐Unityが再起動されるまで反映されません。** バッチモードのUnityは
スクリプトの変更を検知しないためで、backendは配置済みファイルのタイムスタンプを見て
自動的に起動し直します（次のUnity操作が20秒ほどかかります）。

VRChatアバターのアップロードを使う場合は、同じフォルダに `unity-editor/UnibridgeUpload.cs`
も配置します（VRChat SDKが入っていないプロジェクトでは何もしません）。
アップロードは常駐Unityではなく専用のプロセスで動き、**一度Unityの画面から
VRChat SDKにログインしてあること**が前提です（unibridgeは認証情報を保持しません）。
※ブラウザからの操作はまだ繋がっていません（実装中）。

## Unityの常駐について

Unity操作は**起動しっぱなしのUnityにHTTPで指示を投げる**方式で動いています。
操作のたびに `Unity -batchmode ... -quit` を起動していた頃は1操作あたり約25秒かかっており、
その**100%が起動と終了のオーバーヘッド**でした（実処理は0.000秒）。

| 操作 | 毎回起動していた頃 | 常駐方式 |
|---|---|---|
| Hierarchy取得 | 約25秒 | **0.40秒** |
| Inspector取得 | 約25秒 | **0.41秒** |
| プロパティ編集 | 約25秒 | **0.50秒** |
| プレビュー撮影 | 約25秒 | **0.55秒** |

常駐Unityは**約2GBのメモリを占有する**ため、`UNITY_DAEMON_IDLE_MS`（デフォルト10分）
使われなければ自動的に終了し、次の操作で起動し直します（その回だけ20秒ほどかかります）。

次の場合も常駐を終了させ、次の操作で作り直します:
- プロジェクトを切り替えたとき
- `Assets/Editor/UnibridgeTools.cs` を配置し直したとき
- git pull・チェックアウト・ファイルのアップロード・VPM操作でプロジェクトが外から書き換わったとき
- 常駐が応答しなくなったとき

なおFBX・unitypackageのインポートだけは常駐を使わず、従来どおり毎回Unityを起動します
（`AssetDatabase.Refresh()` がドメインリロードを起こし、常駐の待ち受けが飛ぶため）。

## 画面の構成

画面は2つに分かれていて、**Unityを起動するのは後者だけ**です。

| 画面 | URL | パネル |
|---|---|---|
| 管理 | `/` | プロジェクト / ファイル / パッケージ (VPM) / Git |
| Unityで編集 | `/project/[id]` | Hierarchy / プレビュー / ファイル / Git |

管理画面の操作（git pull・チェックアウト・ファイルのアップロード・VPM操作）は
**どれも常駐Unityを落とします**。先に起動しても捨てることになるので、Unityの起動は
プロジェクト一覧の **「Unityで開く」** まで遅らせています。パッケージの更新やgit pullを
済ませてから開けば、常駐を起こし直さずに済みます。

**Gitとファイルは両方の画面にあります。** 編集したらそのままコミットしたい、
編集中にファイルを確認したり差し替えたりしたいためです。
commit/push・ファイル一覧・ダウンロードは常駐Unityを落としませんが、
pull・チェックアウト・ファイルのアップロードは落とします
（落ちたことはヘッダのステータス表示に出て、次の操作で起動し直されます）。

戻るときはヘッダの「← プロジェクト一覧」か、ブラウザの戻るボタン。
常駐は10分無操作で自動終了しますが、約2GB使うのですぐ解放したい場合は
ヘッダの **「Unityを閉じる」** を使ってください。

タイリングレイアウトの仕組みは両画面で共通です（`DockviewShell` にパネルの集合を渡す形）。

### 常駐Unityの状態表示

画面上部のバーに常駐の状態（停止中／起動中…／常駐中）を出しています。
常駐が落ちていると次の操作に20秒ほどかかるため、「今なぜ遅いのか」が分かるようにするのが目的です。
5秒ごとに問い合わせますが、**ブラウザのタブが非表示の間は止めます**
（モバイルの通信量とバッテリーのため）。

## 自動プレビュー

**「Unityで開く」を押した時点で常駐Unityが起き、最初のプレビューも撮れます。**
押した直後に `/project/[id]` へ遷移し、起動と撮影はバックグラウンドで進みます
（常駐が落ちている状態からで合計20〜25秒。進捗はプレビューパネルに出ます）。
以降のプレビュー撮影・Hierarchy取得・Inspector取得は待ち時間なしで始められるので、
**待つのは開いた最初の1回だけ**です。リロードしても、その常駐が生きていれば撮り直しません。

**プロパティを編集して保存すると、プレビューが自動で撮り直されます。**
プレビュータブを開いていなくても撮り直すので、開き直した時には最新の画像が出ています。
Prefabを編集した場合も、その Prefab を配置しているシーンのプレビューに反映されます。

プレビューパネルの **「編集したら自動で撮り直す」** で切り替えられます（既定はON）。
画像1枚が245KB（1280×720 PNG）あるため、モバイル回線でデータ通信量が気になる場合は
OFFにしてください。設定はブラウザのlocalStorageに保存され、リロードしても保たれます。

撮影が失敗しても編集そのものは成功扱いのままで、失敗はプレビューパネル側に表示されます。
連続して編集した場合、撮影は600ms のデバウンスでまとめられ、撮影中に来た要求は
「終わったらもう1回だけ」に畳まれます（backendのworkerは同時実行数1なので、
撮影ジョブを積み増すとHierarchy取得やInspector取得まで詰まるため）。

---

前身`boxport`時代の詳細な設計思想については `unity-remote-webui.md` を参照してください（一部は現行方針と異なる箇所があります。最新の方針はVault側`Human/Projects/Unibridge.md`を優先してください）。
