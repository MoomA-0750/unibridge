# Context

## 一次情報源

- Vault: `Human/Projects/Unibridge.md`（要件・意思決定ログ・**Phase 1のEARS受け入れ条件**。このリポジトリのdev-docsより先に読むこと）
- Vault: `Human/Learning/AI駆動開発の進め方(Spec-Driven Development).md`（開発プロセスの方針）
- リポジトリ: `dev/done/phase0-backend-verify/`（Phase 0の判定と実測ログ。backendの現状はここが正）

## Phase 0から引き継ぐ確定事項（2026-07-27完了）

### backendの状態

**このタスクで使うAPIはすべて実機検証済みで動作する。**

| エンドポイント | 状態 |
|---|---|
| `GET /api/projects` | OK。4プロジェクトを検出、`hasGit`/`remoteUrl`/`lastModified`とも正確 |
| `GET /api/projects/current` | OK |
| `PUT /api/projects/current` | OK。状態を`PROJECTS_ROOT/.unibridge-state.json`に永続化 |
| `DELETE /api/projects/current` | 未検証（選択解除。実装はある） |
| `GET /api/projects/:id` | OK |
| `GET /api/projects/current/meta` | OK。Unityバージョン・VPM+UPMパッケージ一覧 |
| `GET /api/projects/current/watch` | OK（SSE）。`ready`/`change`/`heartbeat`が正しく流れる |
| `GET /api/projects/:id/thumbnail` | OK（Phase 0でPNG生成を確認） |
| `GET /health` | OK |

- **Redisが落ちていてもHTTP待受は起動し、上記APIは正常応答する**（キュー投入がfire-and-forget）。
  ただしタイリング土台の開発中もRedisは起動しておくのが無難
- `GET /api/projects` のレスポンス形: `{ currentId, count, projects: [...] }`
- `PUT /api/projects/current` のリクエスト形: `{ "id": "<ディレクトリ名>" }`

### このタスクで直すべきbackend側の問題

- **CORS許可originがSvelteKit前提のまま**: `packages/backend/src/index.ts` の
  `origin: ["http://localhost:5173", "http://localhost:4173"]`。Next.jsは既定3000番。
  さらにTailscale経由でスマホから触るため、**LAN IP / Tailscale IP / MagicDNS名からのアクセスも許可が要る**

### このタスクでは直さない既知バグ（担当タスクを併記）

- `routes/files.ts` のバイナリ破損・アップロード未実装・パストラバーサル → タスク2
- `vpm/*` のvrc-getフラグ名誤り・フィールド名不一致・ALCOMキャッシュ構造の誤解 → タスク3
- `localBranches()` のremote判定が常にfalse、`git pull`のブランチ未解決 → タスク4
- `UnibridgeTools.cs` のカメラ未フレーミング・シーン自動選択の優先付け不全 → タスク5
- `routes/jobs.ts` の`status`にジョブ名が入る、投入スキーマが`list-scenes`/`git-pull`を受け付けない → タスク5
- `projects/watcher.ts` の`ignored`がWindowsで効かずEBUSYが出る → 気になれば本タスクで直してよい
  （`current/watch`のSSEを使う場合に影響する。パス正規化のみの小さい修正）

## 開発環境（to-fu、構築済み）

- Node.js v26.2.0 / pnpm 11.0.8 / git 2.54
- Redis: `pnpm docker:up`（Docker Desktop導入済み、`unibridge-redis`）
  - **注意: Claude Codeのセッションからは`docker pull`が認証ヘルパーの制約で失敗する**
    （`A specified logon session does not exist`）。`pnpm docker:up`はユーザーが自分のターミナルで実行する必要がある。
    イメージ取得とコンテナ起動さえ済めば、以降のポート接続や`docker exec`は問題ない
- vrc-get 1.9.2（`%LOCALAPPDATA%\Microsoft\WinGet\Links\vrc-get.exe`）
- Unity 2022.3.22f1
- `packages/backend/.env` 設定済み（`PROJECTS_ROOT=C:\Users\MoomA\Documents\git-cloned`、GITEA_TOKENも設定済み）
- backend起動: `pnpm --filter backend dev`（`http://localhost:3001`）

### 検証用データ

`PROJECTS_ROOT` = `C:\Users\MoomA\Documents\git-cloned` に以下がある（`Assets/`を持つものだけが一覧に出る）:

| プロジェクト | git | remote |
|---|---|---|
| `phase0-testproj` | ○ | ローカルbareリポジトリ（使い捨ての検証用。plum-avatarのコピー、Library生成済み） |
| `chocolat-avatar` | ○ | `http://gitea.home.example:3000/mooma-0750/chocolat-avatar.git` |
| `rurune-avatar` | × | — |
| `plum-avatar` | ○ | `http://gitea.home.example:3000/mooma-0750/plum-avatar.git` |

**`chocolat-avatar` と `plum-avatar` はユーザーの実アバタープロジェクト。書き込みを伴う操作は
`phase0-testproj` に対して行うこと。**

## ネットワーク

- to-fu: LAN `192.0.2.5` / Tailscale `198.51.100.11`
- Gitea（実家TrueNAS）: `http://gitea.home.example:3000`（Tailscale経由で到達可能、v1.26.1、疎通確認済み）
- スマホからの動作確認にはTailscaleのMagicDNS名またはTailscale IPを使う。
  **Next.jsのdev serverは既定でlocalhostのみにbindするため、`--hostname 0.0.0.0` 等の指定が要る**

## 検証時の落とし穴（Phase 0で踏んだもの）

- **Bashツールのインライン引数で非ASCIIが壊れる**。`curl -d '{"a":"日本語"}'` は文字化けする。
  一度これでbackendのバグと誤認しかけた。**JSONペイロードはファイルに書いて`--data-binary @file`で送ること**
- Windowsの`path.join()`が返すバックスラッシュ区切りは、globライブラリ（micromatch等）では
  エスケープ文字扱いになりマッチしない。パスをglobに渡す時はフォワードスラッシュに正規化する

## 命名について

旧`boxport`由来の名前は2026-07-27にすべて`unibridge`へリネーム済み
（`UnibridgeTools.cs` / `UNIBRIDGE_SCREENSHOT_DIR` / `.unibridge-*`）。
`dev/done/phase0-backend-verify/`配下の検証記録だけは**当時の名前のまま**残してあるので読み替えること。
READMEやdev-docsに出てくる「前身`boxport`」という言及は歴史的事実なので意図的に残している。
