# 引き継ぎ（今の状態。2026-12-21）

## 2026-12-21: README 更新

- 公開向け README を現行の Unity 編集、VRChat アップロード、AI、VPM、ライブラリ、環境移行、Windows アプリとソースからの起動手順に合わせて整理。公開前の試作の経緯は README から除いた。ローカルの相対リンク確認済み。

## 2026-12-21: main への統合

- 本人の明示指示により、従来の push 保留を解除。作業ブランチは main → feat/editor-tool-integration → feat/a2ui-trial の祖先関係にあり、全変更を main に fast-forward で統合し、GitHub に push 済み。統合済みの 2 ブランチはローカルと GitHub から削除した。

## 2026-12-21: agy 再認証完了

- 本人が Windows デスクトップで `agy acp --login` の OAuth 操作を完了。16:34 JST、反映済み Unibridge の実モデル API で agy 8 系列（Gemini 4、Orchestrator 2、Claude 2）の新規取得、status=ok、cached=false を確認。Codex も OK。モデル一覧の認証問題は解消。再認証のタスク定義を削除済み。
- agy の実モデル応答・画像・MCP の通し確認は週間枠の回復後。以下の認証待ちに関する過去の記録は解決済み。

## 2026-12-21: モデル一覧の回復操作

- モデル一覧の再取得、CLI ごとの認証要求・取得失敗表示、成功時のモデル一覧の保存と失敗時の再表示、日英のログイン案内を実装。CLI の生エラーを API に返す診断は終了。agy の会話とモデル一覧の実行ファイル解決も共通化。
- `feaa805` を to-fu へ反映済み。16:10 JST に health、画面の build、実モデル API（Codex 1 件、agy auth_required、キャッシュなし）を確認。型検査、既存 multi-agent check の認証エラー・キャッシュ・回復の回帰試験、日英辞書検査も通過。直前の 3911d29 は install-prev-20261123-lib に退避。
- to-fu の Windows デスクトップに `agy acp --login` の PowerShell を起動済み（タスク ub-agy-relogin、再実行防止のため無効化）。本人の OAuth 操作待ち。完了後に実 API の agy 一覧を再確認し、タスク定義を削除する。SSH の認証情報は操作しない。

## 2026-12-21: agy 認証エラーの原因調査

- to-fu の agy 1.6.1 で、SSH は 23 件を取得（SSH_CLIENT/SSH_CONNECTION をプロセス内で除いても成功）。通常起動の対話型タスクは認証エラー。Windows 資格情報マネージャーの gemini:antigravity は通常起動側で存在し、SSH 側では見えない。ファイル式の認証保存先も存在する（内容・秘密情報は読んでいない）。
- CLI ログの該当語だけを数えて比較した結果、通常起動側の失敗時には invalid_grant・expired・revoked があり、SSH の成功時には file-based がある。通常起動側の資格情報の更新が拒否されていることが原因と絞れた。Google 公式の類似報告 https://github.com/google-antigravity/antigravity-cli/issues/102 （認証保存先の違い）。既存の有効な SSH ログインを壊さないため、資格情報の削除・logout は未実施。通常の Windows デスクトップ側の CLI で再認証が必要。診断タスクは削除済み。

## 2026-12-21: 起動復旧

- 本人から起動しないとの報告。to-fu の unibridge プロセスは存在せず、backend も接続拒否だった。対話型の一時タスクから `start-app.ps1` を起動して復旧。画面 `/ub-build` は `3911d29`、backend `/health` は正常（15:29 JST）。一時タスクは削除済み。停止の原因は未確定。
- agy の一覧は復旧後も認証エラーで空。Codex の一覧は取得できた。

## 2026-12-21: Windows で agy の認証コンテキストを確認

- `6538d5e` で Windows 標準の実行ファイル場所を直接使うようにしたが、アプリの一覧は空のまま。`3911d29` で `/api/assistant/models` に CLI のエラー本文を追加し、実行中 backend が `Please sign in to view available models` を受け取っていると確認。
- to-fu の SSH シェルでは `agy models` が成功。PowerShell の対話型タスクからも `agy login --status` は成功するが `agy models` がサインイン要求になる。つまり CLI のログイン状態が SSH シェルと Unibridge 起動側で共有されていない。PATH 解決だけでは直らない。
- 本人操作待ち: to-fu の Windows デスクトップで、ログイン済みの PowerShell と同じシェルから `agy models` が成功することを確認し、そのシェルから `C:\Users\MoomA\ub-app\start-app.ps1` を起動する（実行中の仕事が無いとき）。この起動環境で `/api/assistant/models` を再確認する。現状の診断項目 `agyError` は原因確認用。

## 2026-12-21: to-fu への反映

- `29fcc31` を Windows 用に組み、to-fu の `C:\Users\MoomA\ub-app\install` へ反映済み。画面 `/ub-build` は `29fcc31`、backend `/health` は正常。AI パネルに統合メニューが出る。環境移行機能（REQ-398）も含む。appshelf のインストーラーは更新していない。
- 反映前に仕事と全会話の返答が無いことを確認。Windows の同じ起動環境で、Codex は実モデルで赤い画像の認識と、偽 backend に対する MCP の許可・実行が通った。agy のログイン後も Unibridge のモデル一覧だけ空だったため、Windows の GUI 起動 PATH に依存しないよう標準インストール先を直接解決する変更を行った（詳細は次の節）。週間枠は Gemini・Claude/GPT とも 0%（それぞれ 12 月 25 日 17:45 頃・20:22 頃、日本時間まで）。
- 本人操作待ち: Windows デスクトップのログイン済み PowerShell から `agy models` と Unibridge 起動を行い、実 API の一覧を確認する。agy の実際の返答・画像・MCP は枠の回復後に試す。確認一覧 `~/.local/state/agent-mode/queue/2026-12-21/unibridge-29fcc31b.md` に記録。
- 戻す場合: 仕事が無いことを確かめて `C:\Users\MoomA\ub-app\install\unibridge.exe --quit`、現在の `install` の `packages`・`frontend`・`unity-editor`・`tool-data` を別名で退避し、`C:\Users\MoomA\ub-app\install-prev-20261123-lib` の同名 4 フォルダを戻し、`C:\Users\MoomA\ub-app\start-app.ps1` で起動。これは直前の `9fc31fb`。前の退避は `install-prev-20261123-lib2`、さらにその前の退避は `install-prev-preserved-20261221`。設定・データは移さない。
- ビルド・入れ替え・確認用の scheduled task とローカルの SSH 転送は終了。ビルド前の `stage-lib` は `stage-lib-before-20261221` に残した。

## 2026-12-21: AI パネルの複数エージェント対応

- 追加依頼に対応: アプリとモデルを入力欄下の一つのメニューにまとめ、Codex・agy のモデル一覧は各 CLI から取得する。アプリを変えると新しい会話になり、元の会話と入力途中の文・添付は残す。Codex・agy の画像添付、選んだモデル、操作の開始／終了表示、各 CLI の中断に対応。agy は許可モードも選べる。仕様は `SPEC.md` 18 節。
- 確認: 偽 CLI で両方に画像・モデルを渡し、Codex の MCP イベントとエラー、会話再開・キュー・停止を検査。実 Codex の `gpt-6-luna` に赤い画像を送り、赤と回答した。実 agy で `gemini-4-carbon` の選択・会話開始は通過。ブラウザの模擬 API で統合メニュー・Codex のモデル選択・送信と画像ボタンを確認。agy は Gemini・Claude とも週間枠が 0%（2026-12-25 に回復予定）で、実画像へのモデル応答は未確認。
- まだ違う点: Claude のプラグイン／フックは Codex・agy に無い。Codex の組み込みの書き換えは読み取り専用で、MCP 以外の変更と許可モードの選択に未対応。Codex・agy の Effort 選択は未対応。agy の ACP の操作名は CLI が返す表示名なので、Claude と同じ分かりやすい名前にならない場合がある。実 agy で画像・MCP・許可と停止の通し試験は枠が戻ってから行う。
- Claude・Codex・Antigravity CLI（agy）を新しい会話の前に選べる。以前の会話は Claude として開く。Codex は app-server、agy は ACP を使い、会話の保存・再開・停止と MCP の許可を既存の会話管理へ接続した。仕様は `SPEC.md` 18 節。戻すなら今回の commit を revert する（過去の会話は削除されない）。
- 検証: 偽エージェントによる会話開始・再開・待機中の発言・停止、駆動、MCP の許可／拒否、型検査、日英辞書、既存 Claude の引き継ぎ試験。模擬 backend と Chromium で Codex 選択・会話作成・送信を確認。実 Codex は一時フォルダで回答と会話再開を確認し、偽 backend の MCP を許可つきで呼んだ。実 agy は ACP 開始・既定モード・再開・MCP の接続を確認したが、回答は使用量上限だったため、モデルを使う MCP 呼び出しは未確認。
- プロジェクトが異なる画面からはその会話に送れない。MCP の読み取りも含め、許可モードに応じて確認する。
- 画面試験の最初に一時 backend が既存 Redis に接続し、残っていた `menu-items` と `screenshot` の 2 ジョブを project_not_open で失敗させた。Unity は起動せずプロジェクトは変更していない。一時 backend と画面サーバーは停止済み。以後の画面試験は API の模擬応答を使用した。今後は実行前に Redis も独立させる。
- 以下は前回の引き継ぎ（この節と食い違う現在地は上を優先）。

## 目的

unibridge（Web の画面から to-fu の Unity で VRChat のアバター・ワールドを改変する道具）を、本人が使いながら直していく。仕様の正本は `SPEC.md`。

## 今どこまでできたか

- 当時のブランチ `feat/a2ui-trial`（現在の push 方針は冒頭参照）。`b323cbb` で REQ-398 をローカル commit 済み、作業木はクリーン。
- **REQ-398（環境移行機能と移行前安全チェック）を実装し、自動テスト・Playwright E2E・画面確認を通した（2026-12-12）**:
  - 仕様は `SPEC.md` 19c、判断と戻し方は `docs/decisions.md`（2026-12-12）。
  - 追加・更新した機能:
    - **移行前の安全チェック**（`packages/backend/src/git/safety.ts`, `GET /api/migration/safety`, `POST /api/migration/safety/verify-remote`）: `GIT_OPTIONAL_LOCKS=0`・読み取り専用走査・4 状態（`safe` / `caution` / `unknown` / `unsafe`）・`ls-remote` 実照合・`downloads/` や外部コマンド集計・`GitPanel` への導線。`stopBlockers()`（`packages/backend/src/lifecycle.ts`）が Redis 未接続時に直列 21 秒超待つ不具合も併せて修正。
    - **環境のエクスポート／インポート**（`packages/backend/src/migration/{types,export,import}.ts`, `routes/migration.ts`）: `schemaVersion: 1`・上限 16MB・秘密情報（Git トークン・VAPID・`.env` 生パス等）除外＋移行後チェックリスト・`merge`/`overwrite` モード・事前 `preview`・`~/.unibridge/migration-backups/` 退避（10 世代）・symlink/URL 検証・VPM/レイアウトキャッシュ無効化。
    - **画面（日本語・英語両対応）**: `MigrationPanel.tsx` / `MigrationSafetyTab.tsx` / `MigrationExportTab.tsx` / `MigrationImportTab.tsx`、設定パネル「環境移行」グループ、プロジェクトパネル「移行前チェック」ボタン。
  - 追加した検証: `dev/checks/migration-safety.check.mts`、`dev/checks/migration-bundle.check.mts`、`dev/checks/i18n.check.mts`、`dev/checks/lifecycle.check.mts`、および使い捨てサーバー＋ Chromium による Playwright E2E＋`glitch_web.sh` 検査。
  - 夜間モードの仮決定（秘密情報除外＋チェックリスト形式・`librarySnapshot` 既定オフ等）は `~/.local/state/agent-mode/queue/2026-12-12/unibridge-571479b8.md` に記録。
- 2026-12-10 に `9fc31fb`（0.1.6）を反映し、appshelf にも掲載した。to-fu はその後 `29fcc31` に更新済み（上の「to-fu への反映」）。appshelf は旧版のまま。
- 0.1.6 の中身: 「FaceEmo を開く」の初回（起動役を作る・Unity が止まっている）で、空の Inspector のタブが FaceEmo の前に出るのを直した（`docs/decisions.md` 12-10）。
- REQ-70 / REQ-101 / REQ-120 の確かめは済んだ（2026-12-10、to-fu の実物）:
  - FaceEmo: 帯と小窓は 2 つのダイアログとも出る（コールド起動で帯は約 38 秒、小窓は約 44 秒）。直した版でコールドの初回を手元の画面で 3 回、反映後に 1 回通した。
  - 「リモートを作る」: Git パネルの結果は、ページを更新しても出る（偽の Gitea と使い捨てのリポジトリ。結果は backend のメモリに約 1 時間だけ残る）。
  - salt-avatar は匿名で web・API とも 404、`git ls-remote` は認証を要求。
- REQ-86 の 403: Gitea の `POST /user/repos` は `write:repository` に加えて `write:user` を要求する。`repository` だけのトークンだと 403。両方を「読み取りと書き込み」にすると通る。
- 試験に使った to-fu の `ub-faceemo-test`（salt-avatar の写し）・偽の Gitea・仮のアカウントは消した。salt-avatar は変えていない。

- REQ-168（済）: mooma-0750 のアバターのリポジトリ 11 件と空の `K8s-yamls` を非公開にした（2026-12-10。一覧・戻し方は `docs/decisions.md`）。

- REQ-182（済）: 本人の 2 つめのアカウント `mooma-0751` のアバターのリポジトリ 8 件も非公開にした（`docs/decisions.md` 12-10）。匿名で読めるのは設定ファイル類などの 6 件だけ。

## 次のセッションが最初にやること

特に急ぎは無い。やるなら次のどれか（本人の指示を優先）。

1. **REQ-398 の実機確認（任意）**: to-fu の実プロジェクト一覧（Windows 側）で移行前チェックとエクスポートを動かし、新環境（Arch Linux）側でのインポートを通しで試す（使い捨て・モック環境では通過済み、`SPEC.md` 19c 末尾の `（仮）` 項目）。
2. 0.1.6 の installer を実際に入れ直して動かす確認（組み立て・掲載までで、入れ直しは未確認）。
3. 画面での未確認: VPM カタログの結果文（`VpmCatalog.tsx`）、tofu の本物の画面での大きい push のバー表示（手元の偽環境では確認済み）。
4. FaceEmo の起動でシーンが保存されたと出る回があった（反映前の版の画面。別の回は「まだ保存していません」）。条件は調べていない。

FaceEmo を試すときは、`ub-world-test` はワールドで FaceEmo が無いので使えない。salt-avatar を `.git` を除いて別名に複製し、終わったら消す。起動役の無い状態に戻すには、`POST /api/unity/stop` のあと元のシーンの .unity を写し直す。

戻し方（本番）: `install\unibridge.exe --quit` → `ub-app\install` の `packages`・`frontend`・`unity-editor`・`tool-data` を消し、`install-prev-20261123-lib` から移す → `ub-app\start-app.ps1`。appshelf は前の版（0.1.5 など）が残っていて、入れ直しで戻せる（設定とデータは残る）。

## 本人の判断待ち（確認一覧にある）

- REQ-398 の夜間仮決定（`~/.local/state/agent-mode/queue/2026-12-12/unibridge-571479b8.md`）: 秘密情報を移行バンドルに含めずチェックリスト形式にした方針、`librarySnapshot` 既定オフ、実機（to-fu / Arch Linux）での通し移行確認を行うか。
- 通しテストの直しの仮決定が合わなければ言う。
- 手元（general-console）の Unity Hub にサインインし直す（ライセンス切れ）。
- 公開は別リポジトリで、その時に整理する（本人の方針 12-01。`docs/handoff-history.md`「本人の判断待ち」）。

## 触ってはいけないもの・注意

- **Gitea のトークンの権限**: リポジトリの作成には `repository` と **`user`** の両方が「読み取りと書き込み」要る（Gitea の `POST /user/repos` が `write:user` を要求。tofu で 403 の本文を確かめた。`docs/decisions.md` 12-09）。tofu の Unibridge には mooma-0750 のアカウントが登録済み（トークンは `git-accounts.json`。画面・ログ・git の設定には出さない）。
- 反映（backend の再起動）の前に、走っている裏の仕事（`/api/tasks` の operations・jobs、`/api/assistant/sessions` の running）が無いことを確かめる。走っている push が切れる。
- 本人の実データのプロジェクト（`salt-avatar` など）は触らない。試すのは `ub-world-test`・使い捨ての複製・手元の使い捨て環境。
- **API は必ず `X-Unibridge-Project` を付ける**（付けないと本人の `salt-avatar` の Unity が起きる）。
- 本人の BLM（tofu の `%AppData%\pm.booth.library-manager`）は読み取りだけ。試験用の口 `ub-lib` の config は BOOTH の Cookie を含むので tofu の外へ出さない。
- tofu で pwsh に渡す文字列に「ub-lib」「ub-fixture-server」を含めると `lib-kill.ps1` が自分を止める。
- 手元で使い捨ての backend を立てると Unity（ローカルのエディター）が起きるので、`UNITY_EDITOR_PATH=/nonexistent` を付ける。立てたら終わりに必ず落とす（`ss -ltnp` でポートを見て止める。残ると次の試験が古い backend に当たる）。
- `scripts/check-no-tool-names.mjs` と `FileBrowser.tsx` の eslint（`react-hooks/refs` 2 件）は前から落ちる。

## 残っていること（急ぎでない）

- 環境移行の細部（`MigrationImportTab` の点検役 `[低]` 指摘）: プレビュー表の左右上下揃え、バンドル未収録（無効）行のコントラスト、VPM スキップ 1 件時の競合例欄。
- コンパイルエラーのとき、順番待ちの要求ごとに Unity を起こし直すので、削除が数分かかることがある。
- Hierarchy で、無効な親の下の子が薄くならない（点検役の指摘。前からかは未確認）。
- `failInModal` は付けた受け口だけで効く。Unity を待つ画面向けの受け口を足すときは付ける。
- 通しテストで直していないもの: FaceEmo の表情の作成・編集のメニュー（Unity 側にマウスの位置が無い）・選んだパターンの行の黒い字・複数選択の F は 1 つにしか寄らない・ギズモが値の変更の絵より遅れる・Scene の操作の説明の帯がギズモに重なる・Files の物を欄へ落とすとシーンが未保存のまま・選ぶ窓の絵が同じで名前が切れる・Package Manager の写しの明るいボタン・削除の知らせが残り続ける・FaceEmo の案内文が小さく切れる・履歴の行の名前が記録した時の言語。
- 手で使って気になった 23 項目の残りは `docs/plans/manual-use-2026-12-06.md`。
- 段階の残り（本人の指示があれば）: ライブラリのフォルダ／リスト、読むモードの `blob:` のダウンロードなど（`docs/handoff-history.md` の末尾）。

## 手元の検証環境（画面は作業中のコード、backend と Unity は to-fu の反映済みの版）

- `ssh -fN -L 3301:127.0.0.1:3001 tofu` を張り、`cd packages/frontend && UNIBRIDGE_BACKEND_ORIGIN=http://127.0.0.1:3301 NODE_OPTIONS=--max-old-space-size=1536 npx next dev -p 3107`。反映済みの画面を見るだけなら `ssh -N -L 3300:127.0.0.1:3000 tofu`。
- 手元に残っている `3001` のトンネル（12-07 から）は to-fu の再起動で応答しない。使わない。
- E2E: `ONLY=名前,名前 node dev/checks/avatar-editing.e2e.mjs [画面] [プロジェクト]`（全部は 10 分を超えるので分ける）。tsx の試験は `packages/backend` で `npx tsx ../../dev/checks/<名前>`。

## 資料

`SPEC.md`・`docs/decisions.md`・`docs/plans/`（通しテストは `avatar-editing-test-2026-12-07.md`、Windows アプリは `windows-app.md`）・`docs/handoff-history.md`（過去の経過）
