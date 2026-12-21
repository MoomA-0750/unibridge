# Findings（Phase 0 作業ログ）

## 2026-07-27 セッション1: 環境調査 + backendコード静的レビュー

Docker Desktop導入のためユーザーがマシン再起動する必要が生じ、Redis起動前で一旦中断。
以下は再開時にそのまま使える確定情報。

### windows-host の環境状況（確認済み）

| 項目 | 状況 |
|---|---|
| Node.js | v26.2.0（OK） |
| pnpm | 11.0.8（OK） |
| git | 2.54.0.windows.1（OK） |
| Unity Editor | `C:\Program Files\Unity\Hub\Editor\2022.3.22f1\Editor\Unity.exe`（config.tsのデフォルト値と一致） |
| Docker | **未導入** → ユーザーがDocker Desktopを導入予定（オプション機能有効化＋再起動が必要なため中断） |
| WSL | 有効だがディストロ未導入 |
| vrcget | **未導入**。winget に `anatawa12.vrc-get` 1.9.2 あり（`winget install anatawa12.vrc-get`） |
| cargo | 未導入（vrcgetはwinget経由で入れる想定） |
| Tailscale | 導入済み・稼働中（windows-host = 198.51.100.11） |

### ALCOM(VCC)管理下のプロジェクト

設定ファイル: `%LOCALAPPDATA%\VRChatCreatorCompanion\settings.json`（ALCOM。`%APPDATA%`側は無し）
→ `registry.ts` の `findAlcomSettingsPath()` は **Local を先に見るので正しく当たる**。

`defaultProjectPath` = `C:\Users\example-user\Documents\git-cloned` → **PROJECTS_ROOT はここでよい**
（unibridgeリポジトリ自身も同じ階層にあるが、`Assets/` が無いのでスキャン対象外になる）

| プロジェクト | Assets | .git | vpm-manifest | remote |
|---|---|---|---|---|
| sample-avatar-2 | ○ | ○ | ○ | `http://gitea.home.example:3000/example-user/sample-avatar-2.git` |
| sample-avatar-3 | ○ | × | ○ | — |
| sample-avatar | ○ | ○ | ○ | `http://gitea.home.example:3000/example-user/sample-avatar.git` |

ALCOMのuserRepos（`registries` APIで拾えるはず）: lilxyzw / bd_(nadena) / anatawa12 / VRM Converter / Azukimochi ほか。
いずれも `localPath` にローカルキャッシュJSONあり → `fetchRegistry` のローカル優先パスが効く想定。

### Gitea疎通（確認済み・重要）

`http://gitea.home.example:3000/api/v1/version` → **200 OK, `{"version":"1.26.1"}`**

現居住地LANは 192.0.2.x なので直接届かないはずだが、Tailscale経由のサブネットルート（truenas等）で
**198.51.100.x に到達できている**。context.md の「未検証」は解消。Gitea連携の検証は実施可能。

### ユーザー判断（2026-07-27）

- **Redis**: Docker Desktop を導入する（`docker-compose.yml` / `pnpm docker:up` がそのまま使え、linux-host側とも手順が揃うため）。ユーザーがオプション機能有効化＋再起動を実施予定。
- **git write系（commit/push）の検証対象**: **sample-avatar をコピーして git init し直したものを使う**。実アバターリポジトリを汚さない。

### 再開時の手順（このセッションの続き）

1. Docker Desktop 起動確認 → `pnpm docker:up` で Redis 起動
2. `winget install anatawa12.vrc-get` → `vrc-get --version` 確認
3. sample-avatar を `C:\Users\example-user\Documents\git-cloned\phase0-testproj` 等にコピー → `.git` を消して `git init`
   （Library/ は巨大なのでコピー除外してよい。vrcget/シーン一覧の検証には Assets/ と Packages/ があればよい）
4. `unity-editor/UnibridgeTools.cs` を検証用プロジェクトの `Assets/Editor/` に配置
5. `packages/backend/.env` を作成（下記）
6. `pnpm install` → `pnpm --filter backend dev`
7. 各APIを実際に叩いて tasks.md の判定欄を埋める

`.env` の内容（`.env.example` から windows-host 用に確定させたもの）:

```
PORT=3001
REDIS_HOST=127.0.0.1
REDIS_PORT=6379
UNITY_EDITOR_PATH=C:\Program Files\Unity\Hub\Editor\2022.3.22f1\Editor\Unity.exe
PROJECTS_ROOT=C:\Users\example-user\Documents\git-cloned
SCREENSHOT_DIR=C:\Users\example-user\AppData\Local\Temp\unibridge\screenshots
GITEA_BASE_URL=http://gitea.home.example:3000
GITEA_TOKEN=（要発行: Gitea > Settings > Applications > Generate Token）
```

---

## 2026-07-27 セッション2: 実機検証

Docker Desktop導入完了後に再開。以下は**実際にAPIを叩いた結果**。

### 環境構築の結果

| 項目 | 結果 |
|---|---|
| Docker | 29.6.2 / Compose v5.3.1、Docker Desktop稼働中 |
| vrc-get | `winget install anatawa12.vrc-get` で 1.9.2 導入。`%LOCALAPPDATA%\Microsoft\WinGet\Links\vrc-get.exe` |
| 検証用プロジェクト | `C:\Users\example-user\Documents\git-cloned\phase0-testproj`（sample-avatarのAssets/Packages/ProjectSettings/UserSettingsをコピー、Library除外で165MB）。`git init`済み、`Assets/Editor/UnibridgeTools.cs`配置済み |
| `.env` | `packages/backend/.env` 作成済み（GITEA_TOKENのみ空） |
| `pnpm install` | 成功（10秒）。`pnpm-lock.yaml`新規生成。esbuild/msgpackr-extractのビルドも通る |
| Redis | **未起動**（下記の制約により保留中） |

#### 環境上の制約（コードの問題ではない）

- **Dockerの認証ヘルパーがClaude Codeのセッションから使えない**
  `docker pull` / `docker compose up` が
  `error getting credentials - err: exit status 1, out: 'A specified logon session does not exist'` で失敗する。
  Windowsのwincredが非対話ログオントークンでは動かないため。`DOCKER_CONFIG`/`--config`で
  空のconfigを指しても回避不可（Docker Desktop CLIが常にヘルパーを呼ぶ）。
  → **ユーザーが自分のターミナルで `pnpm docker:up` を実行する必要がある**。イメージ取得と
  コンテナ起動さえ済めば以降のポート接続は問題ない。

- **Bashツールのインライン引数で非ASCIIが壊れる**（検証時の落とし穴）
  `curl -d '{"message":"日本語"}'` のようにシェルのインライン引数で日本語を渡すと文字化けする。
  一度これでbackendのバグと誤認しかけた。**ペイロードはファイルに書いて `--data-binary @file` で送ること。**
  backend自体は日本語を正しく扱えている（下記git検証で確認済み）。

### Redis無しでの起動挙動（jobs/*の切り離し可能性）

`pnpm --filter backend dev` は **Redisが落ちていてもHTTP待受まで正常に起動した**。

```
[Worker] started, waiting for jobs...
[Server] listening on http://localhost:3001
[Redis] error: connect ECONNREFUSED 127.0.0.1:6379   ← ioredisが延々リトライ
```

`PUT /api/projects/current` はサムネイル用のキュー投入を fire-and-forget（`.catch()`のみでawaitしない）
しているため、Redisが落ちていても **0.06秒で正常応答**。
→ jobs/* は他モジュールから実質的に切り離されており、Redis依存はUnity起動系に限定される。

### モジュール別の実測結果

#### `projects/*` + `routes/projects.ts` — 動作OK
- `GET /api/projects` → 4件検出（phase0-testproj / sample-avatar-2 / sample-avatar-3 / sample-avatar）。
  `hasGit`・`remoteUrl`・`lastModified` すべて正しい。unibridgeリポジトリ自身はAssets/が無く正しく除外された
- `PUT /api/projects/current` → 即応、状態ファイル永続化OK
- `GET /api/projects/current/meta` → `productName: sample-avatar`（コピー元のProjectSettings由来）、
  `unityVersion: 2022.3.22f1`、VPM+UPMパッケージのマージ・重複排除も期待通り

#### `routes/scenes.ts` — 動作OK
`GET /api/scenes` → 3シーン検出、**0.26秒**。FSスキャンなのでUnity起動不要で十分速い。

#### `vpm/*` + `routes/vpm.ts` — 動くが3つの実バグを確認
- `GET /api/vpm/tools` → `vrcget.available: true`。Windows PATH上の `vrc-get` を `execFile` で解決できている
- `GET /api/vpm/installed` → 11パッケージ正しく取得
- `GET /api/vpm/status` → **`updatable: 0` かつ全 `displayName` がIDのまま**という誤った結果を返した

原因は以下の3点（いずれも実測で確定）:

1. **`vrcgetOutdated()` のCLIフラグ名が誤り**
   コードは `--format json` を渡すが、vrc-get 1.9.2 の正しいオプションは **`--json-format <N>`**。
   `--format` は `error: unexpected argument '--format' found`（exit 2）で即失敗する。
   さらに `routes/vpm.ts` 側が `.catch(() => [])` で握り潰すため、**エラーが表に出ないまま常に「更新0件」**になる。

2. **`VrcgetOutdatedEntry` のフィールド名が実際の出力と違う**
   実際の出力: `{"package_name":..., "installed_version":..., "newer_version":...}`
   型定義:     `{name, installed_version, latest_version}`
   → フラグを直しても `name` / `latest_version` が `undefined` になり機能しない。
   実測での正解（`vrc-get outdated --project <path> --json-format 1`）:
   ```json
   [{"package_name":"nadena.dev.ndmf","installed_version":"1.14.0","newer_version":"1.14.1"},
    {"package_name":"com.anatawa12.avatar-optimizer","installed_version":"1.9.15","newer_version":"1.9.16"}]
   ```
   **本当は更新可能なパッケージが2件あるのにAPIは0件と答えていた**（サイレントな偽陰性）。

3. **`fetchRegistry()` がALCOMのローカルキャッシュJSONの構造を誤解している**
   ALCOMのキャッシュは `{"repo": {"name":..., "packages": {...}}}` と **`repo`キーで包まれている**が、
   コードはファイル内容をそのまま `VpmRegistry` とみなすため `registry.packages` が `undefined` になる。
   `Object.entries(undefined)` が投げる例外は空catchに飲まれ、ローカルキャッシュ経路が丸ごと死んでいる。

補足: HTTPフォールバック経路も現状使えない。**VRChat公式レジストリが403を返す**
（`https://packages.vrchat.com/official?download` も `?download`無しも curl 直でも403）。
User-Agentの有無に関係なく403なので、URL形式かCDN側のブロックが原因。
一方 vrc-get 自身はレジストリを問題なく取得できているため、**レジストリ取得は自前HTTPをやめて
vrc-getに寄せるのが妥当**（`vrcget`継続はVault側で確定済みの方針とも整合）。

なお `POST /api/vpm/registries/sync-alcom` は動作し13件追加された（副作用として
`PROJECTS_ROOT/.unibridge-vpm-registries.json` が作られる）。

#### `git/local.ts` + `routes/git.ts`（local系） — 動作OK、軽微なバグ1件
実測済み: `status` / `log` / `branches` / `diff` / `diff --staged` / `stage` / `commit` / `push` / `pull` / `checkout`

- **日本語ファイル名・日本語コミットメッセージとも正しく往復した**
  （`Assets/検証用テキスト.txt` のstage→commit、`"Phase 0検証: API経由のcommitテスト"` のcommit→log表示）。
  `core.quotepath=false` が効いており、Windows(ACP=932)環境でも問題なし
- `status` は 0.17秒。Unityプロジェクト規模でも実用速度
- push/pullはローカルbareリポジトリ相手に検証（`* [new branch] master -> master`）。**Gitea相手の実push は未実施**
- **バグ: `localBranches()` の `remote` 判定が常にfalse**
  `--format=%(refname:short)` は既に `remotes/` を落とすのに `name.startsWith("remotes/")` で
  判定しているため、`origin/master` が `remote: false` として返る
- 軽微: 未追跡ファイルが `staged:false, unstaged:false` になる（`status:"untracked"` では区別可能だがUI側で扱いにくい）
- 軽微: `gitRouter.onError` がProjectNotOpenError以外を再throwするため、**エラー詳細が
  `Internal Server Error` の文字列だけになりクライアントに何も伝わらない**

#### `routes/files.ts` — 重大な欠落を実証
- テキスト読み書き・ディレクトリ一覧は動作する
- **バイナリファイルが破損する（実証済み）**
  PNGを `GET /api/files/content` で取得すると、先頭の `0x89 50 4E 47`（PNGマジック）が
  `\uFFFD PNG` になる。`readFileSync(target, "utf-8")` でUTF-8デコードしているため**不可逆に欠損**する。
  FBX・テクスチャ・unitypackageは一切扱えない
- **アップロード/ダウンロードのエンドポイントが存在しない**。チャンク分割・進捗表示も無い
- **パストラバーサル防御が破れる（実証済み）**
  `resolveSafe()` が `resolved.startsWith(base)` のみで判定しているため、
  現在のプロジェクトが `phase0-testproj` のとき `../phase0-testproj-evil/secret.txt` で
  **プロジェクト外のファイルを読み出せた**（無関係な `../sample-avatar/...` は正しく拒否される）。
  同じヘルパーを使う `PUT /content` は**プロジェクト外への書き込み**も通る

### Redis起動後の検証（`jobs/*`・`unity/process.ts`）

ユーザーがDocker Desktopを導入し `pnpm docker:up` を実行（`unibridge-redis` healthy）。
GITEA_TOKENも`.env`に設定済み。backend再起動で `[Redis] connected` を確認。

#### BullMQの土台は動作している

Redis復旧時、**ioredisがバッファしていた投入がフラッシュされ、
Redisダウン中に投げられていた `screenshot` ジョブ（id=1）が自動的に実行された**。
キュー投入→worker実行→`job.log()`蓄積→state遷移（completed/failed）はすべて期待通り動作。

#### `unity/process.ts` + `UnibridgeTools.cs` — **end-to-endで成功**

`screenshot`ジョブ（id=1）が完走し、実際のレンダリング画像が生成された。

- 所要時間: **5分7秒**（`processedOn`→`finishedOn`。Library無しの初回フルインポート込み）
  - 内訳の手がかり: compile time 42秒、domain reload 34秒
- `-force-vulkan` は **windows-host（RTX 3060）のバッチモードで正常動作**（`Forcing GfxDevice: Vulkan` → vulkan-1.dll ロード成功）
- `latest.png`（165KB）生成 → `.unibridge-thumbnails/phase0-testproj.png` へのコピーも成功
- Unityログに `abort_threads: Failed aborting id: ...` が出ており、`TOLERATED_EXIT_CODES` の
  コメントにある擬似エラーの前提は実在する。ただし今回は exit 0 で完了した

**ただしプレビューとしての実用性には課題が2つある:**

1. **カメラのフレーミングがされていない**
   生成画像でアバターは**フレームの約2%**しか占めておらず、遠景に豆粒として写っている。
   `CaptureScreenshot()` はシーンの `Camera.main` をそのまま使うだけで、
   アバターにフォーカスする処理が無い。アバター改変のプレビューとしては使い物にならない。
   → Phase 1では「対象アバターをバウンディングボックスから自動フレーミングする」処理が必須

2. **シーンの自動選択が事実上ランダム**
   `TryLoadScene()` のフォールバックは
   `OrderBy(p => p.Contains("/scene/") ? 0 : 1).ThenBy(p => p)` だが、
   実際のパスは `Assets/Scene/...`（Sが大文字）なので **`Contains("/scene/")` は常にfalse**。
   優先付けが効かず単なる辞書順になり、今回は3つのうち `Assets/Scene/base 1.unity` が選ばれた
   （本命と思われる `base.unity` は130KB、選ばれたのは12KBの方）。
   → Phase 1ではシーンを明示指定させる（UIで選ばせる）べき

#### `routes/projects.ts` の `POST /:id/pull` — 設計上の想定漏れ

`git-pull`ジョブ（id=2）が**失敗**した。

```
You asked to pull from the remote 'origin', but did not specify a branch.
Because this is not the default configured remote for your current branch,
you must specify a branch on the command line.
```

`routes/projects.ts` はブランチを指定せずに `git-pull` ジョブを投入し、
`worker.ts` は `git pull origin`（ブランチ無し）を実行する。
**upstreamが設定されていないブランチでは必ず失敗する**。
新規clone直後や新規作成ブランチという普通のケースで壊れるので、
現在のブランチのupstreamを解決するか、`git pull` を引数無しで実行する等の改修が要る。

#### 確認できたその他のバグ

- `GET /api/jobs` の一覧で `status` に**ジョブ名が入る**（`routes/jobs.ts` の
  `format()` が `status: j.data.name`）。状態が取れておらず、`name` と重複しているだけ

#### `git/gitea.ts` + `/api/git/remote/*` — 読み取り系は実Gitea相手に全て成功

実際の実家Gitea（`gitea.home.example:3000`）に対して検証（書き込み系は実リポジトリを変更するため未実行）。

| エンドポイント | 結果 |
|---|---|
| `GET /remote/ping` | OK（`login: example-user`、トークン疎通確認） |
| `GET /remote/repo?owner=example-user&repo=sample-avatar` | OK（`default_branch: main`） |
| `GET /remote/branches` | OK（`main` 1件） |
| `GET /remote/commits?limit=3` | OK（limitは正しく効く） |
| `GET /remote/file?path=.gitignore` | OK（base64デコード正常） |
| `GET /remote/prs?state=all` | OK（`[]`、PR無しのため正常） |
| `GET /remote/repo`（owner/repo省略＝自動検出） | **500** |

**自動検出が500になる件の原因**（クラッシュではなく設計漏れ）:
`parseGiteaOwnerRepo()` にWindowsローカルパス（`C:\...\bare-remote.git`）を渡すと、
`new URL()` は**例外を投げずにパースに成功してしまう**（`c:` を非特殊スキームとみなし、
`pathname` はバックスラッシュのまま）。ただし `split("/")` が1要素になるため
`parts.length >= 2` で弾かれ、**正しく `null` を返している**（ここは安全）。
問題は上位の `resolveOwnerRepo()` が汎用 `Error` をthrowし、`gitRouter.onError` が
ProjectNotOpenError以外を再throwするため、**「originがGiteaではない」という
十分あり得る正常系が詳細不明の500になる**こと。

**gitea.tsのバグ・懸念:**

1. **ファイルパスがURLエンコードされていない（実害あり）**
   `getFileContent` / `updateFile` が `filePath` を `encodeURIComponent` せず
   URLに直接埋め込んでいる。Unityのアセットパスはスペースや日本語を含むことが多く
   （実際 `Assets/Scene/base 1.unity` のようにスペース入りが存在する）、壊れる。**要修正**
2. **エラーが全て500に潰れる**
   `GiteaError` はステータス（401/404等）を保持しているのに、`ping`以外のルートで
   捕捉されず再throwされるため、リポジトリ不在(404)もトークン失効(401)も区別できない
3. **リモートURLのホスト検証が無い**
   originのホストが `config.giteaBaseUrl` と一致するか確認していないため、
   GitHub等の別ホストでもパス形式が合えばowner/repoとして採用してしまう
4. **`createBranch` は未配線のデッドコード**（routes側に対応エンドポイントが無い）

**方針との突き合わせ**（「Git連携はローカルgit CLIが主役、Gitea REST APIだけで完結させない」）:
- `updateFile`（リモートを直接編集）は、ローカルでcommit→pushする通常フローと競合し、
  blob shaの手動管理やローカル変更との不整合リスクがある → **削除候補**
- `createBranch` はローカルの `git push origin <new-branch>` で代替可能 → **削除候補**
- `getPullRequests` / `createPullRequest` は **git CLIで代替できないGitea固有機能なので残す価値が高い**
- 読み取り系（repo/branches/commits/file）は健全なので活かす

#### Unity起動時間（Phase 1のプレビュー設計に直結する実測値）

| ジョブ | 状態 | 所要時間 |
|---|---|---|
| id=1 `screenshot`（Library無しの初回） | completed | **306.5秒**（約5分7秒） |
| id=3 `screenshot`（Library温存後・2回目） | completed | **25.1秒** |
| id=4 `list-scenes`（Library温存後） | completed | **22.2秒** |

**初回306.5秒 → 2回目25.1秒（約12倍の短縮）**。
Phase 1の「撮影ボタン → プレビュー表示」の待ち時間は、**Library温存済みなら25秒前後**と見積もれる。
ただしこれはシーン・アセットとも無変更の最短ケース。実運用でアセット変更があればこれより長くなる。

→ 設計上の含意: 25秒はUIとして「押して待つ」には長い。**進捗表示（SSE）が必須**であり、
またプロジェクト切り替え直後の初回だけ5分かかる点はユーザーに明示する必要がある。

#### SSE系 — すべて仕様通り動作

- `GET /api/jobs/:id/logs/stream`: `log` → `state` → `done` が正しい順序で流れ、
  ジョブ完了と同時にストリームが正常終了する。存在しないジョブIDには404を返す
- `GET /api/projects/current/watch`: 接続直後に `ready`、30秒後に `heartbeat` を受信。
  ファイル変更で `change`（`add`→`change`→`unlink`）が正しく届く。
  **拡張子フィルタも正しく機能**（`.txt` は無反応、`.json` は通知される）

#### `routes/scenes.ts` — FSスキャン版とUnity版で結果が一致

`POST /api/scenes/refresh`（Unity起動、22.2秒）→ `GET /api/scenes/cached` で
3シーンが取得でき、FSスキャン版 `GET /api/scenes` と**パス集合が完全一致**。
差は情報量のみ（FS版は `name`/`lastModified`/`size` 付き、cached版は文字列配列）で、設計通りの差異。
→ **Unityを起動しないFSスキャン版で十分**であり、`/refresh` の使い所は限定的。

#### `routes/preview.ts` — 問題なし

`/meta` は `available`/`unityRunning` を正しく返し、`/` はPNGを
`Content-Type: image/png` / `Content-Length: 165104` で正しく配信（マジックバイトも一致）。

#### 追加で見つかったバグ

1. **`POST /api/jobs` が `list-scenes` / `git-pull` を受け付けない**（実測確認）
   `submitSchema` は4種のみのdiscriminated unionで、`list-scenes` を投げると
   `400 invalid_union_discriminator` になる。`JobName` 型もworkerも6種すべて処理できるのに、
   汎用エンドポイントだけ4種に限定されている。残り2種は `routes/scenes.ts` /
   `routes/projects.ts` が `unityQueue.add(... as never, ...)` で型チェックを迂回して
   直接積むという別経路でしか実行できず、一貫性が無い

2. **`projects/watcher.ts` の `ignored` パターンがWindowsで機能していない**（実測確認）
   `path.join(projectPath, "Temp", "**")` はWindowsでバックスラッシュ区切りになるが、
   chokidar/micromatchのglobはフォワードスラッシュ前提でバックスラッシュをエスケープ文字と
   解釈するため、**除外パターンが実質マッチしない**。実際にUnity実行のたびに
   ```
   [Watcher] error: EBUSY: resource busy or locked, watch '...\phase0-testproj\Temp\UnityLockfile'
   [Watcher] error: EBUSY: resource busy or locked, watch '...\phase0-testproj\Temp\FSTimeGet-...'
   ```
   が発生していた（backendログで4件確認、いずれも除外されるはずの `Temp\` 配下）。
   `watcher.on("error")` で握り潰しているためクラッシュはしないが、
   `Library`/`Temp` 配下の大量ファイルを監視対象にしてしまっている可能性が高い。
   修正案: パスをフォワードスラッシュに正規化するか、`ignored` に関数形式のマッチャを使う

---

## 静的レビューで先に見えている問題点（実機検証前の暫定所見）

実際に叩く前の**コード読みだけの所見**。流用判定は実行結果と合わせて tasks.md に確定させる。

### A. 明らかな不具合・欠落

1. **`routes/files.ts` にアップロード/ダウンロードが存在しない**
   実装されているのは「ディレクトリ一覧」「テキストファイル読み」「テキストファイル上書き」の3本だけ。
   `fs.readFileSync(target, "utf-8")` でテキスト決め打ちのため、FBX/テクスチャ/unitypackage といった
   バイナリは扱えず、数百MB〜数GB級ファイルのチャンクアップロードや進捗表示も無い。
   → Phase 1要件（Vault: 「数百MB〜数GB級を想定、チャンク分割・進捗表示を前提に設計」）を全く満たしていない。
   **これはPhase 0最大の欠落候補。**

2. **`packages/backend/package.json` の `worker` スクリプトのパスが誤り**
   `"worker": "tsx src/worker.ts"` だが実ファイルは `src/jobs/worker.ts`。
   ただし `index.ts` が `startWorker()` を同プロセスで呼ぶので、devでは表面化しない死んだスクリプト。

3. **CORS の許可originがSvelteKit前提のまま**
   `index.ts` の `origin: ["http://localhost:5173", "http://localhost:4173"]`。
   frontendはNext.js（既定3000番）で作り直すので要変更。

4. **`resolveSafe()` のパストラバーサル判定が不完全**
   `resolved.startsWith(base)` のみなので、`base` が `C:\proj` のとき `C:\proj-evil` を通してしまう。
   `path.relative` ベースか、`base + path.sep` での判定に直すべき。
   （Tailscale閉域＋個人利用なので実害は低いが、直すのは数行）

5. **BullMQジョブ投入時の `as never` キャストが散在**
   `routes/projects.ts` の `unityQueue.add("screenshot" as never, { name: "screenshot" } as never)`、
   `routes/scenes.ts` の `{ name: "list-scenes" as never }` など。
   `AnyJobData` のdiscriminated unionと `Queue.add` のシグネチャが噛み合っていないのを
   キャストで黙らせている。型を通し直す必要あり。

6. **`routes/jobs.ts` の投入スキーマに `git-pull` / `list-scenes` が無い**
   `submitSchema` は screenshot / fbx-import / scene-build / package-import の4種のみ。
   `types.ts` の `JobName` は6種。API経由で投げられないジョブ種別がある（各専用ルート経由でのみ投入可能）。

7. **`routes/jobs.ts` の一覧整形で `status` に job名を入れている**
   `format()` が `status: j.data.name` としており、`name` と同じ値。状態が取れていない。

8. **`config.ts` / 状態ファイル名の命名を統一する必要があった**（現在の名称で表記）
   `.unibridge-state.json`, `.unibridge-vpm-registries.json`, `.unibridge-thumbnails`,
   `os.tmpdir()/unibridge/screenshots`、環境変数 `UNIBRIDGE_SCREENSHOT_DIR`、
   Unity側メソッド名 `UnibridgeTools.*`。リネーム要否の判断が必要
   （Unity側C#のクラス名と環境変数名は UnibridgeTools.cs と対で変える必要がある）。

### B. 実機で確かめる必要がある点

- `vpm/vrcget.ts` の `findVrcget()` は `vrc-get` / `vrc-get.exe` を探すが、
  winget版の実体名が `vrc-get.exe` か確認が必要。またWindowsでは `execFile` が
  PATH上の `.exe` を解決できるか（shell:false のため拡張子解決に注意）を実測する。
- `vrcgetOutdated()` が期待する `--format json` オプションが vrc-get 1.9.2 に存在するか
  （出力スキーマ `{name, installed_version, latest_version}` も含めて要確認）。
- `unity/process.ts` は `-force-vulkan` を常時付ける。windows-host は RTX 3060 で Vulkan対応だが、
  batchmodeで不要／有害でないか要確認。また `UnibridgeTools.CaptureScreenshot` が
  `latest.png` を `UNIBRIDGE_SCREENSHOT_DIR` に吐く実装になっているか **UnibridgeTools.cs 未読** のため要確認。
- `projects/watcher.ts` の chokidar が Unity プロジェクト規模（Library除外しても数万ファイル）で
  Windows上どの程度のリソースを食うか。
- `git/local.ts` の `localStatus()` は `git status --porcelain=v1 -u` を使うため、
  Unityプロジェクトの巨大な未追跡ファイル群で応答が遅くならないか。
