# Tasks

> 作業ログ・環境の確定情報・静的レビュー所見は `findings.md` を参照。
>
> **注記（2026-07-27、Phase 0完了後）**: 旧`boxport`由来の名前をすべて`unibridge`にリネームした。
> `BoxportTools.cs`→`UnibridgeTools.cs`（クラス名も同様）、`BOXPORT_SCREENSHOT_DIR`→`UNIBRIDGE_SCREENSHOT_DIR`、
> `BOXPORT_SCENE_PATH`→`UNIBRIDGE_SCENE_PATH`、状態ファイル`.boxport-*`→`.unibridge-*`。
> 本ドキュメントおよび`findings.md`の検証記録は**当時の名前のまま**残してあるので読み替えること。

> **【2026-08-14 追記】この章に残っている `[ ]` 4件は、やり残しではない。**
> to-fu（Windows）での準備手順で、そのマシンでは最後まで詰めなかったもの。
> **その後 gco（Linux）へ、さらに M1 Mac へ移っていて、4件とも別の形で解決済み**:
> Redisはdockerではなく `brew services`（Macでは `redis.conf` の `loadmodule` を
> 外す必要があった。`dev/done/mac-migration/findings.md` 3章）、vrc-getは
> Homebrewで導入済み、検証用プロジェクトは `plum-avatar-testproj` として現存、
> `.env` も設定済み。**チェックを付けると「to-fuでやった」という嘘になる**ので、
> 外したまま残してこの注記で説明する。

## 準備
- [x] 対象機を選ぶ（gco or to-fu） → **to-fu**
- [x] Node.js / pnpm 導入確認 → Node v26.2.0 / pnpm 11.0.8、いずれもOK
- [ ] Redis起動確認（`pnpm docker:up`） → **Docker未導入。ユーザーがDocker Desktopを導入中（要再起動）**
- [ ] vrcgetバイナリ導入 → 未導入。`winget install anatawa12.vrc-get`（1.9.2）で入れる
- [ ] 検証用VRChatアバタープロジェクト（VCC管理下）を用意し、`unity-editor/BoxportTools.cs`を配置
  → **plum-avatarをコピーして`git init`し直したものを使う**（実アバターリポジトリを汚さないため、2026-07-27ユーザー判断）
- [ ] `.env`（`packages/backend/.env.example`参照）を用意し`PROJECTS_ROOT`等を設定
  → `PROJECTS_ROOT=C:\Users\MoomA\Documents\git-cloned`（ALCOMの`defaultProjectPath`と一致）。確定版の内容は`findings.md`
- [x] Gitea疎通確認 → **OK**。`http://gitea.home.example:3000` に到達、Gitea v1.26.1（Tailscale経由のサブネットルート）

## モジュール別動作確認（各項目: 動いた/動かなかった/要改修 と 流用判定を記録）

すべて `phase0-testproj`（plum-avatarのコピー）に対して実機で検証済み。詳細は `findings.md`。

- [x] `projects/*` + `routes/projects.ts` — プロジェクト一覧・切り替え
  - **動いた**。4プロジェクトを正しく検出（`hasGit`/`remoteUrl`/`lastModified` とも正確）、
    切り替え・状態永続化・meta取得（Unityバージョン、VPM+UPMパッケージのマージ）すべて期待通り
  - **判定: そのまま流用**（`routes/projects.ts` の `POST /:id/pull` のみ改修。
    ブランチ未指定で `git pull origin` を実行するため、upstream未設定のブランチで必ず失敗する）

- [x] `vpm/vrcget.ts` + `routes/vpm.ts` — パッケージ一覧・インストール
  - **要改修（重度）**。`/tools`・`/installed`・`/registries` は動くが、
    **`/status` が「更新0件」という嘘の結果を返す**（実際は2件更新可能）。実バグ3件:
    1. `vrcgetOutdated()` のフラグ名誤り（`--format json` は存在しない。正しくは `--json-format <N>`）
    2. `VrcgetOutdatedEntry` のフィールド名が実際と不一致
       （実際は `package_name`/`newer_version`、型定義は `name`/`latest_version`）
    3. `fetchRegistry()` がALCOMキャッシュの `{"repo": {...}}` ラッパーを読み違え、
       ローカルキャッシュ経路が丸ごと死んでいる
  - いずれも `.catch(() => [])` や空catchでサイレントに握り潰されており、**エラーが表に出ない**のが最も危険
  - 加えてVRChat公式レジストリが403を返すためHTTPフォールバック経路も使えない
  - **判定: 改修して流用（ただしレジストリ取得は自前HTTPを捨ててvrc-getに寄せる方向で再設計）**。
    CLIラッパーという構造自体は妥当で、vrc-getのI/F仕様に合わせ直せば活きる

- [x] `git/local.ts` + `git/gitea.ts` + `routes/git.ts` — status/commit/push、Gitea連携
  - **local系: 動いた**。status/log/branches/diff/stage/commit/push/pull/checkout 全通過。
    **日本語ファイル名・日本語コミットメッセージも正しく往復**（Windows ACP=932環境で問題なし）。
    status は0.17秒で実用速度
    - バグ: `localBranches()` の `remote` 判定が常にfalse（`%(refname:short)` は
      既に `remotes/` を落とすのに `startsWith("remotes/")` で判定している）
    - `onError` がProjectNotOpenError以外を再throwするため、エラー詳細が
      `Internal Server Error` だけになりクライアントに伝わらない
  - **Gitea系: 読み取り6本すべて実機で成功**（ping/repo/branches/commits/file/prs）。
    owner/repo自動検出のみ500（クラッシュではなくエラーハンドリングの設計漏れ）
    - 要修正: `getFileContent`/`updateFile` が `filePath` を `encodeURIComponent` していない
      （スペース入りパス `Assets/Scene/base 1.unity` が実在するため実害あり）
    - 削除候補: `updateFile`（ローカルcommit→pushの主役方針と競合）、
      `createBranch`（未配線のデッドコード、`git push origin <branch>` で代替可能）
    - 残す価値大: `getPullRequests`/`createPullRequest`（git CLIで代替できないGitea固有機能）
  - **判定: local系は そのまま流用（軽微な改修）／Gitea系は 改修して流用（機能を読み取り+PRに絞る）**

- [x] `unity/process.ts` + `routes/preview.ts` — Unity起動・スクリーンショット取得
  - **動いた（end-to-end）**。バッチモード起動→フルインポート→レンダリング→PNG保存→
    サムネイルコピーまで完走。`-force-vulkan` もRTX 3060で正常動作
  - **実測時間: 初回306.5秒 / 2回目25.1秒**（Library温存で約12倍短縮）
  - `routes/preview.ts` は `/meta`・PNG配信とも問題なし
  - **ただしプレビューとして実用にならない問題が2つ**（いずれもUnity側 `BoxportTools.cs`）:
    1. カメラのフレーミングが無く、アバターがフレームの約2%しか写らない
    2. シーン自動選択の優先付けが機能していない（`p.Contains("/scene/")` が
       実パス `Assets/Scene/...` に対し大文字小文字不一致で常にfalse）
  - **判定: `unity/process.ts` と `routes/preview.ts` は そのまま流用。
    `BoxportTools.cs` は改修必須（自動フレーミング追加・シーン明示指定）**

- [x] `routes/files.ts` — ファイルブラウザ（アップロード/ダウンロード、大容量ファイル）
  - **動かない（要件を満たしていない）**。実装はディレクトリ一覧・テキスト読み・テキスト上書きの3本のみ
    1. **バイナリが破損する（実証済み）**。PNGを取得するとマジックバイト `0x89` が
       置換文字になり不可逆に欠損（`readFileSync(..., "utf-8")` のため）。
       FBX・テクスチャ・unitypackageは一切扱えない
    2. **アップロード/ダウンロードのエンドポイントが存在しない**。チャンク分割も進捗表示も無い
    3. **パストラバーサル防御が破れる（実証済み）**。`resolveSafe()` が `startsWith(base)` のみで
       判定しているため、`../phase0-testproj-evil/secret.txt` でプロジェクト外を読み出せた。
       同じヘルパーを使う `PUT /content` は**プロジェクト外への書き込み**も通る
  - **判定: 破棄して作り直し**。Vault要件（数百MB〜数GB級、チャンク分割・進捗表示前提）に
    対応する部分が存在せず、残す価値のあるコードがほぼ無い

- [x] `routes/scenes.ts` — シーン一覧取得
  - **動いた**。FSスキャン版は3シーンを0.26秒で検出。Unity版（`/refresh`→`/cached`、22.2秒）とも
    パス集合が完全一致
  - **判定: そのまま流用**。ただしFSスキャン版で十分速く結果も同じなので、
    Unity起動を伴う `/refresh` の使い所は限定的

- [x] `jobs/*` — BullMQジョブキュー全体の土台としての妥当性
  - **動いた**。キュー投入→worker実行→ログ蓄積→state遷移（completed/failed両方）が正常。
    SSEログストリーミングも `log`→`state`→`done` が正しい順序で流れ、完了時に正常終了。
    Redis復旧時にバッファされた投入が自動フラッシュされて実行される堅牢性も確認
  - **Redisが落ちていてもHTTP待受は起動し、他モジュールのAPIは正常応答する**
    （キュー投入がfire-and-forgetのため）。jobs/*はよく切り離せている
  - バグ: `GET /api/jobs` の `status` にジョブ名が入る／
    `POST /api/jobs` のZodスキーマが `list-scenes`/`git-pull` を受け付けない（worker側は6種処理可能）
  - **判定: `queue.ts`/`worker.ts`/`types.ts` は そのまま流用。`routes/jobs.ts` は改修して流用**

- [x] `projects/watcher.ts`（当初リストに無かったが検証した）
  - SSEイベント配信（`ready`/`change`/拡張子フィルタ/`heartbeat`）は完全に期待通り動作
  - **バグ: `ignored` パターンがWindowsで機能していない**。`path.join()` がバックスラッシュ区切りを
    返すが、chokidar/micromatchのglobはフォワードスラッシュ前提のため除外が効かず、
    Unity実行のたびに `Temp\UnityLockfile` 等でEBUSYエラーが発生（実測4件）
  - **判定: 改修して流用**（パス正規化のみ）

## まとめ

- [x] 破棄/大幅改修と判定したモジュールの原因を整理
  - **破棄は `routes/files.ts` のみ**。原因は「設計不備」— Phase 1要件（大容量バイナリの
    アップロード/ダウンロード）に必要な機能が最初から実装されておらず、
    あるのはテキスト前提の薄いラッパーだけ。加えてセキュリティ上の穴もある
  - **`vpm/*` の重度改修**の原因は「外部CLI/データ形式の仕様を検証せずに書いた」こと。
    vrc-getのフラグ名・JSON出力スキーマ・ALCOMキャッシュの構造、3つとも実物と違っていた。
    vibe codingで一度も実行されなかったことの典型的な帰結
  - **共通する設計上の問題: エラーのサイレント握り潰し**。`.catch(() => [])` や空catchが
    各所にあり、`/api/vpm/status` が「更新0件」という嘘を返しても誰も気づけない。
    Phase 1では握り潰しをやめ、エラーを構造化してクライアントに返す方針に改めるべき
  - **Windows固有の落とし穴を2件踏んでいる**（watcherのglobパス、Giteaのパス未エンコード）。
    両OS対応が最終目標なので、パス正規化の方針を決めておく必要がある

- [x] Phase 1に進めるか、追加のPhase 0調査が必要か結論を出す
  - **Phase 1に進んでよい**。追加のPhase 0調査は不要
  - 根拠: 全7モジュール中、**破棄は1つ（`files.ts`）のみ**で、残りは「そのまま流用」か
    「原因が特定済みの改修」。動かなかったものはすべて原因まで判明しており、未知の障害は無い。
    Unity・vrcget・Gitea・Redisという外部依存が**すべて実機で疎通できることを確認済み**
  - Phase 1で最初にやるべきこと（優先順）:
    1. `routes/files.ts` を作り直す（アップロード/ダウンロード、チャンク分割、進捗、パス検証）
    2. `vpm/*` をvrc-getの実仕様に合わせて修正し、レジストリ取得もvrc-getに寄せる
    3. `UnibridgeTools.cs` に自動フレーミングとシーン明示指定を実装
    4. 軽微バグ（branchesのremote判定、jobsのstatus/スキーマ、watcherのパス正規化、
       Giteaのパスエンコード、pullのブランチ解決）をまとめて修正
    5. CORS設定をNext.js（既定3000番）向けに変更
  - Phase 1の受け入れ条件を書く際に使える実測値: **プレビュー撮影は初回約5分・2回目以降約25秒**

- [x] 結論をVault側 `Human/Projects/Unibridge.md` に反映する
  → ステータスを「Phase 0完了・Phase 1着手待ち」に更新、判定表・重要な発見・
    Phase 1の着手順・次セッション引き継ぎプロンプトを差し替え済み（2026-07-27）
