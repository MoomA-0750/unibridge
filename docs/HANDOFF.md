# 引き継ぎ（今の状態。2026-12-09 08:05）

## 目的

unibridge（Web の画面から to-fu の Unity で VRChat のアバター・ワールドを改変する道具）を、本人が使いながら直していく。仕様の正本は `SPEC.md`。

## 今どこまでできたか

- ブランチ `feat/a2ui-trial`。to-fu に反映済みなのは 32ceaa5（アプリ 0.1.3。appshelf は 202612081003）。
- **不具合2件の直し（REQ-13）は commit 済み・未 push・未反映・未掲載**: FaceEmo の小窓と帯が時々出ない／コンパイルエラーの箱が残る（854ea8e、版 0.1.4 は 3b2a31f）。理由と戻し方は `docs/decisions.md` の 2026-12-09。
  - 確かめた: tsc、`dev/checks/modal-queue.check.mts`・`i18n.check.mts`、E2E `compileErrorBoxClears`・`dialogWindowFoundLate`・`busyStreamNoStorm`。コンパイルエラーの箱は to-fu の `ub-world-test` で実物を確認。
  - **未確認**: backend の順番待ちの直しは実物の Unity で動かしていない。小窓が出ない現象そのものは再現していない（コードと接続の本数からの判断）。
- インストーラーは組み済み: `dist/windows/unibridge-setup-0.1.4-202612090707.exe`（git の外）。
- REQ-13 の後続: visor のセッションを立てた（visor の REQ-20）。ibasho はそこから立てる依頼にしてある。

## 次のセッションが最初にやること

夜間モードは 12-09 08:00 に明けた。残りは反映と掲載（確認一覧の「REQ-13 の反映」。本人の返事があればそれに従う。無ければ、反映の常設了承の対象なので進めてよい）。**push はしない**（REQ-13 の依頼）。

1. 裏の仕事が無いことを確かめる（`/api/tasks`・`/api/assistant/sessions` の running）。to-fu は `device-lease` で借り、本人が使っていないか見る。
2. `scripts/deploy-tofu-lib.sh`。戻し方: `install\unibridge.exe --quit` → install の `packages`・`frontend`・`unity-editor`・`tool-data` を消し、反映のときにできる直前の控え（`ub-app\install-prev-*`）から移す → `ub-app\start-app.ps1`。**反映すると古いほうの控え `install-prev-20261123-lib2` は消える**。
3. `salt-avatar-eval` で「FaceEmo を開く」を何回か押して、帯と小窓が出ることを確かめる（起動役の無い状態は、保存せずに Unity を止めると戻る。**FaceEmo の起動でシーンが保存されることがある**ので、先に `Assets`・`ProjectSettings` の控えを取り、終わったら戻す）。
4. `appshelf publish -app unibridge -os windows -arch x86_64 -version 0.1.4 -build 202612090707 -commit 3b2a31f -title unibridge dist/windows/unibridge-setup-0.1.4-202612090707.exe`
5. このファイルと確認一覧を更新する。

## 残っていること（急ぎでない）

- コンパイルエラーのとき、順番待ちの要求ごとに Unity を起こし直すので、削除が数分かかることがある。
- Hierarchy で、無効な親の下の子が薄くならない（点検役の指摘。前からかは未確認）。
- `failInModal` は付けた受け口だけで効く。Unity を待つ画面向けの受け口を足すときは付ける。
- 通しテストで直していないもの: FaceEmo の表情の作成・編集のメニュー（Unity 側にマウスの位置が無い）・選んだパターンの行の黒い字・複数選択の F は 1 つにしか寄らない・ギズモが値の変更の絵より遅れる・Scene の操作の説明の帯がギズモに重なる・Files の物を欄へ落とすとシーンが未保存のまま・選ぶ窓の絵が同じで名前が切れる・Package Manager の写しの明るいボタン・削除の知らせが残り続ける・FaceEmo の案内文が小さく切れる・履歴の行の名前が記録した時の言語。
- 手で使って気になった 23 項目の残りは `docs/plans/manual-use-2026-12-06.md`。
- 段階の残り（本人の指示があれば）: ライブラリのフォルダ／リスト、読むモードの `blob:` のダウンロードなど（`docs/handoff-history.md` の末尾）。

## 本人の判断待ち（確認一覧にある）

- REQ-13 の反映と掲載（上のとおり。決める事項は特に無い）。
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
