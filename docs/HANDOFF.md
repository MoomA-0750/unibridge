# 引き継ぎ（今の状態。2026-12-12）

## 2026-12-21: AI パネルの複数エージェント対応（未完了）

- 本人の依頼: Claude に加えて Codex と agy を使えるようにし、パネル名を AI にする。
- パネル名は日英の辞書と E2E のタブ選択を AI に変更し、仕様の節名を直した。表示以外は Claude のまま。
- 未実装: Codex・agy の選択、起動、会話の保存・再開、イベント、キャンセル、画像、Unity の MCP、許可モードなど。現状はまだ両者を使えない。
- イベント変換の基礎を追加: `packages/backend/src/assistant/agent-events.ts` は agy の init・応答差分・結果と Codex app-server の応答差分・ターン終了を共通形式にする。`dev/checks/assistant-agent-events.check.mts` と backend の型検査は通過。ただし **まだ駆動処理へ接続していない**。道具・許可などのイベントは未対応。
- MCP の直接許可を追加: `UNIBRIDGE_GUARD_TOOLS=1` を付けた MCP は各道具を実行する前に既存の許可画面へ問い合わせる。セッションが無い・拒否・問い合わせ失敗なら実行しない。既存の Claude 用の起動には適用されない。`dev/checks/assistant-mcp-permission.check.mjs` と `assistant-guide.check.mts` は通過。新しい駆動側からこの環境変数を渡す部分は未実装。現時点では読み取りの道具も確認するため、使い勝手とモードの対応は接続時に調整・検証する。
- Codex の駆動の基礎 `packages/backend/src/assistant/codex-driver.ts` を追加。app-server の初期化、会話の開始・再開（ID と作業場所を照合）、文字の差分、停止を扱う。未対応のサーバー要求は拒否する。`dev/checks/assistant-codex-driver.check.mts` は偽 app-server で開始・再開・誤った ID・応答・停止を確認し、backend の型検査も通過。**まだ画面・既存セッション管理・MCP・許可・画像に接続しておらず、実 Codex でも未確認**。終了時やエラーの既存の管理への伝達も接続時に実装する。
- agy の ACP 駆動の基礎 `packages/backend/src/assistant/agy-driver.ts` を追加。会話開始・読み直し・文字の差分・中断要求、MCP の引数、許可要求の選択肢の受け渡しを扱う。許可を扱う側が無い・異なる会話・不正な選択なら取り消す。`dev/checks/assistant-agy-driver.check.mts` と型検査が通過。実 agy 1.6.1 の ACP 初期化・一時フォルダでの会話作成も確認（モデルへの発言や MCP は未確認）。**既存セッション管理・画面・MCP・許可・画像にはまだ接続していない**。実行中のプロセス終了の通知も接続時に必要。
- 次: `packages/backend/src/assistant/claude.ts` と `routes/assistant.ts`、`AssistantPanel.tsx` を起点に各 CLI の仕様と MCP・許可の仕組みを確かめて実装し、既存会話の互換性と各エージェントの動作を試験する。`agy --help` は stream-json と resume を、`codex exec --help` は JSONL と resume を示すが、Claude と同じ形式とは限らない。
- 流用の調査: `../camp/internal/session/codex.go` は app-server の会話再開・イベント・承認・中断の実装と試験があり、Codex 駆動の参考になる。`../ai-bridge/ai_bridge_codex.py`・`ai_bridge_agy.py` は Codex / agy のイベント処理と試験の参考になるが、同中継は会話を保存せず組み込み道具を無効にするため、Unity プロジェクトを操作するこのパネルにそのまま差し替えられない。`../cc-kit` は Claude の起動・記録の TypeScript 見本。Camp は Go、ai-bridge は Python なので TypeScript へ移す必要がある。Codex の MCP は Camp でも個別承認されない旨の注記があり、unibridge の許可の扱いを別に設計・検証する。
- 検証済み: `node scripts/check-ui-wording.mjs`、`git diff --check`。E2E は未実行。以下は前回の引き継ぎ。

## 目的

unibridge（Web の画面から to-fu の Unity で VRChat のアバター・ワールドを改変する道具）を、本人が使いながら直していく。仕様の正本は `SPEC.md`。

## 今どこまでできたか

- ブランチ `feat/a2ui-trial`（**push はしない**。本人の指示）。`b323cbb` で REQ-398 をローカル commit 済み、作業木はクリーン。
- **REQ-398（環境移行機能と移行前安全チェック）を実装し、自動テスト・Playwright E2E・画面確認を通した（2026-12-12）**:
  - 仕様は `SPEC.md` 19c、判断と戻し方は `docs/decisions.md`（2026-12-12）。
  - 追加・更新した機能:
    - **移行前の安全チェック**（`packages/backend/src/git/safety.ts`, `GET /api/migration/safety`, `POST /api/migration/safety/verify-remote`）: `GIT_OPTIONAL_LOCKS=0`・読み取り専用走査・4 状態（`safe` / `caution` / `unknown` / `unsafe`）・`ls-remote` 実照合・`downloads/` や外部コマンド集計・`GitPanel` への導線。`stopBlockers()`（`packages/backend/src/lifecycle.ts`）が Redis 未接続時に直列 21 秒超待つ不具合も併せて修正。
    - **環境のエクスポート／インポート**（`packages/backend/src/migration/{types,export,import}.ts`, `routes/migration.ts`）: `schemaVersion: 1`・上限 16MB・秘密情報（Git トークン・VAPID・`.env` 生パス等）除外＋移行後チェックリスト・`merge`/`overwrite` モード・事前 `preview`・`~/.unibridge/migration-backups/` 退避（10 世代）・symlink/URL 検証・VPM/レイアウトキャッシュ無効化。
    - **画面（日本語・英語両対応）**: `MigrationPanel.tsx` / `MigrationSafetyTab.tsx` / `MigrationExportTab.tsx` / `MigrationImportTab.tsx`、設定パネル「環境移行」グループ、プロジェクトパネル「移行前チェック」ボタン。
  - 追加した検証: `dev/checks/migration-safety.check.mts`、`dev/checks/migration-bundle.check.mts`、`dev/checks/i18n.check.mts`、`dev/checks/lifecycle.check.mts`、および使い捨てサーバー＋ Chromium による Playwright E2E＋`glitch_web.sh` 検査。
  - 夜間モードの仮決定（秘密情報除外＋チェックリスト形式・`librarySnapshot` 既定オフ等）は `~/.local/state/agent-mode/queue/2026-12-12/unibridge-571479b8.md` に記録。
- **to-fu の本番は 2026-12-10 11:10 に 9fc31fb（0.1.6）を反映済み**（`scripts/deploy-tofu-lib.sh`。直前の控えは `ub-app\install-prev-20261123-lib`）。appshelf にも 0.1.6（build 202612101112、commit 9fc31fb）を載せた（`dist/windows/`、git の外）。REQ-398 の変更はローカル commit のみで未反映・未 push。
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
