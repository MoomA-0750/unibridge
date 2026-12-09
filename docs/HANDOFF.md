# 引き継ぎ（今の状態。2026-12-09 18:45）

## 目的

unibridge（Web の画面から to-fu の Unity で VRChat のアバター・ワールドを改変する道具）を、本人が使いながら直していく。仕様の正本は `SPEC.md`。

## 今どこまでできたか

- ブランチ `feat/a2ui-trial`（**push はしない**。本人の指示）。作業木はクリーン。
- **to-fu の本番は 2026-12-09 18:2x 反映済み**（`scripts/deploy-tofu-lib.sh`。HEAD は 2c95eaf 相当に VPM の直しまで。直前の控えは `ub-app\install-prev-20261123-lib`）。**appshelf には 0.1.5（build 202612091827、commit 10122d4）を載せた**（`dist/windows/unibridge-setup-0.1.5-202612091827.exe`、git の外）。
- 0.1.5 の中身:
  - REQ-13 の直し（FaceEmo の小窓と帯が時々出ない／コンパイルエラーの箱が残る。854ea8e。理由は `docs/decisions.md` 12-09）
  - REQ-70「リモートを作る」: Git パネルから非公開のリポジトリを作成→匿名で見えないことを確認→origin→push→再確認（`packages/backend/src/git/publish.ts`・`POST /api/git/publish`・`GitPublishForm.tsx`・SPEC §16。試験 `dev/checks/git-publish.check.mts`）
  - push の進み具合のバー（Git パネル・リモート作成・タスク欄）。画面を離れる・更新しても進みと結果を出し直す（Git パネル）
  - VPM カタログのまとめてインストールの続き・結果文を更新後にも出す（REQ-89）
  - Gitea のトークンの案内の直し（REQ-86。下の「注意」）
- **salt-avatar は Gitea に上げ済み**（REQ-71）: `mooma-0750/salt-avatar`（非公開）に main 38 コミット。匿名では web・API とも 404、clone は認証要求、git の設定にトークン無しを確認。salt-avatar の未コミットの変更（Salt_Chibi.unity）は送っていない。
- 手元の画面（偽の Gitea・使い捨ての backend）で、push 中のリロード後にバーと結果が出ることを確認済み。

## 次のセッションが最初にやること

特に急ぎは無い。やるなら次のどれか（本人の指示を優先）。

1. **REQ-13 の FaceEmo の実物確認**（未実施）: 本人が使っていないことを確かめ、`device-lease` で to-fu を借り、`ub-world-test`（`salt-avatar-eval` は削除済み）で「FaceEmo を開く」を何回か押して、帯と小窓が出るかを見る。**オリジナルの salt-avatar の `Assets`・`ProjectSettings` は触らない・保存させない**。FaceEmo の起動でシーンが保存されることがあるので、先に控えを取り、終わったら戻す。
2. **0.1.5 の installer を実際に入れ直して動かす確認**（組み立て・掲載までで、入れ直しは未確認）。
3. 画面での未確認: VPM カタログの結果文（`VpmCatalog.tsx`）、tofu の本物の画面での push のバー表示（手元の偽環境では確認済み）。
4. REQ-70 は、上の 1〜3 が済めば `python3 ~/Documents/git-cloned/Obsidian-Vault/Meta/Scripts/relay.py done REQ-70`。

戻し方（本番）: `install\unibridge.exe --quit` → `ub-app\install` の `packages`・`frontend`・`unity-editor`・`tool-data` を消し、`install-prev-20261123-lib` から移す → `ub-app\start-app.ps1`。appshelf は前の版（0.1.4 など）が残っていて、入れ直しで戻せる（設定とデータは残る）。

## 本人の判断待ち（確認一覧にある）

- REQ-13 の反映と掲載の項目は、反映・掲載とも済んだ（FaceEmo の実物確認だけ残る。上の 1）。
- 通しテストの直しの仮決定が合わなければ言う。
- 手元（general-console）の Unity Hub にサインインし直す（ライセンス切れ）。
- 公開は別リポジトリで、その時に整理する（本人の方針 12-01。`docs/handoff-history.md`「本人の判断待ち」）。
- 見てほしい: Gitea の salt-avatar が非公開でログインなしから見えないこと。Gitea の既存のリポジトリ（`chocolat-avatar` など）が公開（private: false）になっている（購入素材を含むなら見直す）。

## 触ってはいけないもの・注意

- **Gitea のトークンの権限**: リポジトリの作成には `repository` と **`user`** の両方が「読み取りと書き込み」要る（Gitea の `POST /user/repos` が `write:user` を要求。tofu で 403 の本文を確かめた。`docs/decisions.md` 12-09）。tofu の Unibridge には mooma-0750 のアカウントが登録済み（トークンは `git-accounts.json`。画面・ログ・git の設定には出さない）。
- 反映（backend の再起動）の前に、走っている裏の仕事（`/api/tasks` の operations・jobs、`/api/assistant/sessions` の running）が無いことを確かめる。走っている push が切れる。
- 本人の実データのプロジェクト（`salt-avatar` など）は触らない。試すのは `ub-world-test`（と手元の使い捨て環境）。
- **API は必ず `X-Unibridge-Project` を付ける**（付けないと本人の `salt-avatar` の Unity が起きる）。
- 本人の BLM（tofu の `%AppData%\pm.booth.library-manager`）は読み取りだけ。試験用の口 `ub-lib` の config は BOOTH の Cookie を含むので tofu の外へ出さない。
- tofu で pwsh に渡す文字列に「ub-lib」「ub-fixture-server」を含めると `lib-kill.ps1` が自分を止める。
- 手元で使い捨ての backend を立てると Unity（ローカルのエディター）が起きるので、`UNITY_EDITOR_PATH=/nonexistent` を付ける。立てたら終わりに必ず落とす（`ss -ltnp` でポートを見て止める。残ると次の試験が古い backend に当たる）。
- `scripts/check-no-tool-names.mjs` と `FileBrowser.tsx` の eslint（`react-hooks/refs` 2 件）は前から落ちる。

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
