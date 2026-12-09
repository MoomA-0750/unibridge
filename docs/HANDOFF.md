# 引き継ぎ（今の状態。2026-12-09 18:35）

## 目的

unibridge（Web の画面から to-fu の Unity で VRChat のアバター・ワールドを改変する道具）を、本人が使いながら直していく。仕様の正本は `SPEC.md`。

## 今どこまでできたか

- ブランチ `feat/a2ui-trial`。to-fu に反映済みなのは 32ceaa5（アプリ 0.1.3。appshelf は 202612081003）。
- **不具合2件の直し（REQ-13）は commit 済み・未 push・未反映・未掲載**: FaceEmo の小窓と帯が時々出ない／コンパイルエラーの箱が残る（854ea8e、版 0.1.4 は 3b2a31f）。理由と戻し方は `docs/decisions.md` の 2026-12-09。
  - 確かめた: tsc、`dev/checks/modal-queue.check.mts`・`i18n.check.mts`、E2E `compileErrorBoxClears`・`dialogWindowFoundLate`・`busyStreamNoStorm`。コンパイルエラーの箱は to-fu の `ub-world-test` で実物を確認。
  - **未確認**: backend の順番待ちの直しは実物の Unity で動かしていない。小窓が出ない現象そのものは再現していない（コードと接続の本数からの判断）。
- インストーラーは組み済み: `dist/windows/unibridge-setup-0.1.4-202612090707.exe`（git の外）。
- REQ-13 の後続: visor のセッションを立てた（visor の REQ-20）。ibasho はそこから立てる依頼にしてある。

- **REQ-90: 0.1.5 を appshelf に載せた**（build 202612091827、commit 10122d4 の HEAD から組んだ。`dist/windows/unibridge-setup-0.1.5-202612091827.exe`、git の外）。中身は REQ-70（リモートを作る）・push の進み具合のバー・更新後の状態保持・VPM カタログの結果文・Gitea トークンの案内の直し・REQ-13 の直し。戻し方: 0.1.4 は appshelf に残っている（unibridge の過去の版）。入れ直しで戻せる（設定とデータは上書き更新で残る）。tofu の本番は 18:2x に `deploy-tofu-lib.sh` で反映済みの版（`install-prev-20261123-lib` が直前）。
- **REQ-89（実装済み・tofu 反映済み 2026-12-09 18:2x。画面での確認は未実施）**: VPM カタログのまとめてインストールの結果文を、更新後にも出す（`VpmCatalog.tsx`）。
- **進み具合のバーと、更新後の状態の保持（commit e53dc2b・2c95eaf）は実装済み・手元の偽 Gitea で画面確認済み・tofu 反映済み**（push 完了後に反映。戻し方は REQ-71 と同じ、直前の控え `install-prev-20261123-lib`）。
- **REQ-86（済み）**: 「すべての repository の read/write」でも 403 になる原因は、Gitea の `POST /user/repos` が **`write:user`** を要求するため（本文 `required=[write:user], token scope=write:repository,read:user`）。Unibridge の判定は正しく、案内文（user は読み取り）が誤りだった。案内・403 の文言・失敗の文（Gitea の本文を載せる）を直して tofu に反映（2026-12-09 18:0x。戻し方は REQ-71 と同じ手順で `install-prev-20261123-lib`）。**salt-avatar の「リモートを作る」は、本人が user も「読み取りと書き込み」にしたトークンを登録し直せば実行できる（REQ-71 の残り）**。
- **REQ-71: tofu へ反映済み（2026-12-09 14:29）**: HEAD a084fc0（REQ-13 の直し 854ea8e と REQ-70 を含む）を `scripts/deploy-tofu-lib.sh` で入れた。裏の仕事なし・Unity 停止中を確認、health ok、`/api/git/publish` が応答する。戻し方: `install\unibridge.exe --quit` → `ub-app\install` の `packages`・`frontend`・`unity-editor`・`tool-data` を消し、`ub-app\install-prev-20261123-lib`（今回できた直前の控え）から移す → `ub-app\start-app.ps1`。古い `-lib2` は一つ前のもの（入れ替えで更に古いのが消えた）。
- **salt-avatar の「リモートを作る」は完了（REQ-71）: mooma-0750/salt-avatar（非公開）に main 38 コミットを push 済み。匿名では web・API とも 404、clone は認証要求、git の設定にトークン無しを確認。以下は経過（403 で止まっていた）**: tofu に Gitea のアカウント（mooma-0750、id 892a71304683）は登録済みで読み取りはできるが、リポジトリ作成が 403（トークンに repository の**書き込み**が無い）。本人が書き込み付きのトークンを作って登録し直せば進む（同じ Gitea・同じ利用者の登録は上書きされる）。そのあと `POST /api/git/publish`（`X-Unibridge-Project: salt-avatar`、body `{accountId, name:"salt-avatar"}`）か画面で実行し、匿名で見えないことを確認する。salt-avatar には未コミットの変更が1つ（Salt_Chibi.unity）あるが、push はコミットだけ。
- REQ-13 の FaceEmo の実物確認（手順3）と appshelf への掲載（手順4・0.1.5 の installer の組み立て）は未実施。
- **REQ-70「リモートを作る」は実装・試験済み（commit 454fafe。未反映・未 push）**: Git パネルに、origin の無いリポジトリ向けの「リモートを作る」フォーム（日英）。非公開のリポジトリを作成→匿名で見えないことを確認→origin→push（進み具合つき）→再確認。`packages/backend/src/git/publish.ts`・`POST /api/git/publish`・`GitPublishForm.tsx`。試験 `dev/checks/git-publish.check.mts`、偽の Gitea で画面から成功・同名の失敗を確認。仕様は SPEC §16、理由は decisions の 12-09。**本物の Gitea ではまだ動かしていない。**

## 次のセッションが最初にやること

夜間モードは 12-09 08:00 に明けた。残りは反映と掲載（確認一覧の「REQ-13 の反映」。本人の返事があればそれに従う。無ければ、反映の常設了承の対象なので進めてよい）。**push はしない**（REQ-13 の依頼）。

1. 裏の仕事が無いことを確かめる（`/api/tasks`・`/api/assistant/sessions` の running）。to-fu は `device-lease` で借り、本人が使っていないか見る。
2. `scripts/deploy-tofu-lib.sh`。戻し方: `install\unibridge.exe --quit` → install の `packages`・`frontend`・`unity-editor`・`tool-data` を消し、反映のときにできる直前の控え（`ub-app\install-prev-*`）から移す → `ub-app\start-app.ps1`。**反映すると古いほうの控え `install-prev-20261123-lib2` は消える**。
3. `salt-avatar-eval` で「FaceEmo を開く」を何回か押して、帯と小窓が出ることを確かめる（起動役の無い状態は、保存せずに Unity を止めると戻る。**FaceEmo の起動でシーンが保存されることがある**ので、先に `Assets`・`ProjectSettings` の控えを取り、終わったら戻す）。
4. `appshelf publish -app unibridge -os windows -arch x86_64 -version 0.1.4 -build 202612090707 -commit 3b2a31f -title unibridge dist/windows/unibridge-setup-0.1.4-202612090707.exe`
5. このファイルと確認一覧を更新する。
6. **REQ-70 の残り**: 上の反映のとき、REQ-70 の分も同じ反映に入る（版は 0.1.5 に上げて appshelf へ）。本人がトークンを登録したら（確認一覧「Gitea のアクセストークン…」）、to-fu の salt-avatar（オリジナル）を Unibridge で開いて「リモートを作る」を押し、約 2GB の push の進み具合と、作成後に匿名で見えないこと（`curl` で http://192.168.1.101:30008/mooma-0750/<名前> が 404）を確かめる。salt-avatar の LFS の有無（`.gitattributes`）と Gitea 側の上限（`client_max_body_size`・LFS）は未確認。履歴の控え: general-console の ~/Documents/salt-avatar-backup-2026-12-09/salt-avatar.bundle。済んだら `relay.py done REQ-70`。

## 残っていること（急ぎでない）

- コンパイルエラーのとき、順番待ちの要求ごとに Unity を起こし直すので、削除が数分かかることがある。
- Hierarchy で、無効な親の下の子が薄くならない（点検役の指摘。前からかは未確認）。
- `failInModal` は付けた受け口だけで効く。Unity を待つ画面向けの受け口を足すときは付ける。
- 通しテストで直していないもの: FaceEmo の表情の作成・編集のメニュー（Unity 側にマウスの位置が無い）・選んだパターンの行の黒い字・複数選択の F は 1 つにしか寄らない・ギズモが値の変更の絵より遅れる・Scene の操作の説明の帯がギズモに重なる・Files の物を欄へ落とすとシーンが未保存のまま・選ぶ窓の絵が同じで名前が切れる・Package Manager の写しの明るいボタン・削除の知らせが残り続ける・FaceEmo の案内文が小さく切れる・履歴の行の名前が記録した時の言語。
- 手で使って気になった 23 項目の残りは `docs/plans/manual-use-2026-12-06.md`。
- 段階の残り（本人の指示があれば）: ライブラリのフォルダ／リスト、読むモードの `blob:` のダウンロードなど（`docs/handoff-history.md` の末尾）。

## 本人の判断待ち（確認一覧にある）

- REQ-13 の反映と掲載（上のとおり。決める事項は特に無い）。
- REQ-70: Gitea のトークンを作って Unibridge の設定に登録する（本人の操作。手順は確認一覧）。
- 通しテストの直しの仮決定が合わなければ言う。
- 手元（general-console）の Unity Hub にサインインし直す（ライセンス切れ）。
- 公開は別リポジトリで、その時に整理する（本人の方針 12-01。確認項目は `docs/handoff-history.md`「本人の判断待ち」）。

## 触ってはいけないもの・注意

- 本人の実データのプロジェクト（`salt-avatar` など）は触らない。試すのは `salt-avatar-eval`（今は変更 2 件が元の状態）と `ub-world-test`。
- **API は必ず `X-Unibridge-Project` を付ける**（付けないと本人の `salt-avatar` の Unity が起きる）。
- 計測や試験で開いたダイアログは閉じてから離れる（`POST /api/unity/escape-modal` を `inModal` が false になるまで。その後 `POST /api/unity/stop`）。
- 本人の BLM（tofu の `%AppData%\pm.booth.library-manager`）は読み取りだけ。試験用の口 `ub-lib` の config は BOOTH の Cookie を含むので tofu の外へ出さない。downloads は本物へのジャンクション。
- tofu で pwsh に渡す文字列に「ub-lib」「ub-fixture-server」を含めると `lib-kill.ps1` が自分を止める。
- `scripts/check-no-tool-names.mjs` と `FileBrowser.tsx` の eslint（`react-hooks/refs` 2 件）は前から落ちる。

## 手元の検証環境（画面は作業中のコード、backend と Unity は to-fu の反映済みの版）

- 画面 3107（next dev）と `ssh -f -N -L 3001:127.0.0.1:3001 tofu` は立ったまま（前のセッションから使い回し）。無ければ `cd packages/frontend && NODE_OPTIONS=--max-old-space-size=1536 setsid npx next dev -p 3107` と上の ssh。
- E2E: `ONLY=名前,名前 node dev/checks/avatar-editing.e2e.mjs`（全部は 10 分を超えるので分ける）。tsx の試験は `packages/backend` で `npx tsx ../../dev/checks/<名前>`。

## 資料

`SPEC.md`・`docs/decisions.md`・`docs/plans/`（通しテストは `avatar-editing-test-2026-12-07.md`、Windows アプリは `windows-app.md`）・`docs/handoff-history.md`（過去の経過）
