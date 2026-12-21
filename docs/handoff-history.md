# 引き継ぎの経過（過去の記録）

今の状態は `HANDOFF.md`。ここは 2026-12-09 までの経過で、書かれた時点の話（古い指示・環境を含む）。

### 12-09 朝: 不具合2件の直し（REQ-13。commit まで・push しない・反映と appshelf は朝の確認）
- 依頼（REQ-13、取りまとめ役経由）: 不具合2件を直す。push しない。終わったら (1) visor の直し（pid の使い回し・日付・12-05 の文言）を windows-host に入れて appshelf に載せる (2) ibasho の VRChat の橋渡し（`scripts/vrchat.sh push`、`docs/vrchat.md`。人格はプラム。VRChat へのログイン・AI アカウントの作成は本人の操作なのでしない）の順にセッションを立てる。夜間モード中は反映と appshelf を朝の確認に積む。
- 直した: FaceEmo の小窓（と帯）が出ない → 順番待ちの要求がブラウザの接続を持ち続けるのが原因と判断。コンパイルエラーの箱が残る → 削除のあと自分で読み直す・消える。理由と戻し方は decisions.md 12-09。
- 確かめ: backend・frontend の tsc、`modal-queue.check`、`i18n.check`、E2E `compileErrorBoxClears`・`dialogWindowFoundLate`（直す前は失敗）、`busyStreamNoStorm`。箱は windows-host の `sample-world-test` で実物を確かめた（画面は手元の 3107 → 反映済みの backend）。
- **未確認**: backend の順番待ちの直しは実物の Unity で動かしていない（反映していない）。小窓が出ない現象そのものは今回は再現していない。
- レビュー（change-reviewer）の指摘は反映した（読み取りの `failInModal` の付け漏れ・前面の窓を選ぶ・選択を外すのは複数選択も・撮影の失敗は起動できないものだけ消す）。**`failInModal` は付けた受け口だけで効く**（Unity を待つ受け口を足すときに付ける）。
- 版: Windows アプリ 0.1.4（commit 3b2a31f）。インストーラーは組み済み・**未掲載**: `dist/windows/unibridge-setup-0.1.4-202612090707.exe`（朝に `appshelf publish -app unibridge -os windows -arch x86_64 -version 0.1.4 -build 202612090707 -commit 3b2a31f -title unibridge <exe>`）。
- 次のセッション: visor を立てた（終わったら visor 側が ibasho を立てる）。このリポジトリで残るのは反映と掲載だけ（REQ-13 の分。確認一覧にある）。
- 次にやること: 夜間モードが明けたら反映（`ローカル反映スクリプト`。前の控え `install-prev-20261123-lib2` は消える）→「FaceEmo を開く」で確かめる → appshelf。
- 気づいた残り（直していない）: コンパイルエラーのときは順番待ちの要求ごとに Unity を起こし直すので、削除が数分かかることがある／Hierarchy で無効な親の下の子が薄くならない（点検役の指摘。前からかは未確認）。
- 片付け: `sample-avatar-eval` は試す前の状態（変更 2 件。計測で保存されたシーンは控えから戻し、控えは消した）。`sample-world-test` の `Assets/_ubverify` は消えている。windows-host の貸し出しは返した。

### 12-08 朝: 通しテストの直しを push・windows-host へ反映・確かめ済み
- 本人の返事（取りまとめ役経由）: push と windows-host への反映を「してください」。
- 入れた物: `feat/a2ui-trial` を push し、windows-host へ 32ceaa5 を反映（health ok）。Windows のアプリは 0.1.3（appshelf は 202612081003、32ceaa5。FaceEmo の直し入り。前の 202612080840 も残る）。
- 反映後の確かめ: 全部通った（表は `docs/plans/avatar-editing-test-2026-12-07.md` の末尾）。FaceEmo の取り込みだけは落ちたので直して入れ直した（decisions.md 12-08）。
- 戻し方: `install\unibridge.exe --quit` → install の `packages`・`frontend`・`unity-editor`・`tool-data` を消し、控えから移す → `ub-app\start-app.ps1`。控えは `ub-app\install-prev-20261123-lib2` が今朝の反映前（a4ea166）、`-lib` は FaceEmo の直しの前（c90fee6）。**次に反映すると lib2 は消える**。
- 残り: 「FaceEmo を開く」を押した画面に小窓が時々出ない（開き直すと出る。原因は未特定）・コンパイルエラーを消したあとも Inspector のエラーの箱が残る・下の「直していないもの」「点検役の残りの指摘」。
- 次にやること: 急ぎはない。小窓が出ないのを追うなら、押した画面の未完了の通信を記録して再現を待つ。
- 片付け: `sample-avatar-eval` は確かめの前の状態（変更 2 件）。windows-host の控え（`verify-backup-20261207`・`-20261208`）は消した。`sample-world-test` の `Assets/_ubverify` は消した（Windows のごみ箱に `ubv_*` が残る）。本人の `sample-avatar` は触っていない。
- 注意: windows-host を使う確かめの画面は `ssh -L 3200:127.0.0.1:3000`（入れた版の画面）と `-L 3001:...`。API は必ず `X-Unibridge-Project` を付ける。

### 12-07 夜: アバター改変の流れの通しテスト（済み。push・反映・確かめは 12-08 の節）
- **本人の依頼**（取りまとめ役経由・12-07）: unibridge で、アバター改変のときに普通に行うマウス・キーボードの一連の操作を、人が使うのと同じように実際にやってテストする。ドラッグできない・表示が分かりにくい・状態の変化が適切に表れない・レイアウトがずれる／崩れる、を洗い出して直す。(1) 先に台本（取り込み、ファイルの検索・選択・複数選択、Hierarchy への D&D・並べ替え・親子付け、コンポーネントの追加と Inspector の数値のドラッグ・入力、マテリアル・テクスチャの差し替え、Scene の視点と移動・回転・拡大、表情やメニュー、Undo/Redo、コピー・貼り付け・削除・名前変更、右クリック、ショートカット、タブの移動とペインのリサイズ、小さい窓・拡大率違い、日英）(2) 部品の直接呼び出しではなく実入力（Playwright の mouse/keyboard。windows-host の画面操作は device-lease で借りる）で通し、各段の前後を撮って screen-auditor で点検。Web の画面は modern-web-guidance と日本語変換中の Enter の決まりに従う (3) 重い順の一覧にしてから直し、同じ操作で確かめる。主な操作は E2E に残す。本人の実データのプロジェクトは触らず、複製か試験用で行う。版が変わったら appshelf に載せる。区切りで HANDOFF 更新・commit（**push しない**・windows-host へ反映しない）。報告は直したもの・直していないもの（理由）・本人に見てほしいもの、最後に【状態】【決めてほしい】【見てほしい】。
- 済み: 台本と結果の表は `docs/plans/avatar-editing-test-2026-12-07.md`（詳細は `-A.md`・`-B.md`）。表の 1〜20 と改変の 5〜8 を直して commit。改変 8 の残り（Expression Parameters／Menu・Animator）は 12-07 夜の 2 本目で済み（下）。E2E `dev/checks/avatar-editing.e2e.mjs`（`ONLY=名前,名前`・`SHOT=<フォルダ>`。全部は 10 分を超えるので分ける）。
  - 直した: 絵で出る欄（Expression Parameters の一覧など）に打てなかった・引いて並べ替えられなかった（新しい `UnityKeyCatcher.tsx`。`pictureFieldTyping`）／Expression Menu の名前の欄が幅 8pt・空の黒い帯（`expressionMenuName`）／Animator: 図が読めない倍率で開く・Override Controller が真っ白（`animatorOpensReadable`）・右クリックの「ステートを追加」が出ない・空いた所を押しても選びが外れない・選んだ物が詳細の欄に隠れる・Delete と Enter が効かない・遷移の未反映が分からない（`animatorEditing`）。理由は decisions.md の末尾。
  - 通った: Ctrl+Z（Expression の名前・並べ替え・型・Animator の編集）。Default・Saved のチェックは SDK が Unity の Undo に載せないことがある。
- 改変の 9（Undo/Redo・History・Ctrl+S）は 3 本目で済み。結果は台本の「改変の 9」の表、理由は decisions.md の末尾。直した: 打ってすぐ Ctrl+S で字が保存されない（`lib/pending-input.ts`）／History の窓の操作が控えを押し出す・中身が空の行／戻しても Animator が古いまま／「unibridge 以外」の言い方／Animator の「遷移を作る」の案内が隠れる。E2E `historyWindowInputs`・`historyRevertReloads`・`ctrlSSavesTypedField`、`dev/checks/history-retention.check.mts`。History の別枠（backend の `history/retention.ts`）は反映後に効く。
- 点検役の指摘で直していないもの: 履歴の行の名前が記録した時の言語・失敗の行は閉じたままだと理由が見えない・件数の数え方（窓の操作を除く）が一覧の行数と合って見えない。
- 4 本目（b7609d81）で済み: Files の実操作（台本の「B の残り」の表。削除が Windows で完全消去になっていた・コンパイルエラーから抜け出せない・メニューのはみ出し・新規作成の名前の欄・フォルダの複製）と、配信の開き直しの嵐で windows-host に ffmpeg が 321 個残った直し。理由は decisions.md の末尾。**backend の直しはどれも反映後に効く**。
- 英語・狭い窓の全 32 パネル、キーボードだけ、右クリックの端も済み（台本の末尾の表）。change-reviewer の指摘 5 件は直した。CSimTest の未保存は再現せず（原因は未特定）。
- 片付けも済み: sample-avatar-eval は控えの時点（変更 2 件）に戻した。sample-world-test の試験で作った物は消した。戻すときに、12-07 20:11 からの空の `.git/index.lock` を消した。
- 単発の確認の道具: 会話の scratchpad に置いた `run.mjs`（connectOverCDP で stdin の JS を実行）は消える。同じ形で作り直す。画面は HMR で読み直されると Animator のレイヤーの選びが戻る。
- 確かめていない: 指で絵の欄に打つ口は無い（Unity が「欄を編集中か」を返す必要がある。Unity 側の変更は反映しないと試せないので残した）。
- **windows-host が重い**（12-07 20〜21 時）: WSL で CEF のビルド（別の作業、`/work/cef`）が走り、空きメモリ約 1.5GB。sample-avatar-eval の Unity が応答なしで 2 回起こし直され、起動に 10〜20 分かかった。試験の前に `curl -m 20 http://localhost:3001/api/tasks` で Unity の `jobs` が空なのを確かめる。起き直しで未保存だった試験用の FaceEmo の起動役は消えた（faceEmoTargetAvatar は起動役が要る。先に faceEmoOpens）。
- **API は必ず `-H 'X-Unibridge-Project: sample-avatar-eval'` を付ける**。付けずに `GET /api/editor-windows` を呼び、本人の sample-avatar の Unity を起こした（ファイルの変更なし。`POST /api/unity/stop` で止めた）。
- 直していないもの: FaceEmo の表情の作成・編集のメニュー（サムネイルに指を置くと出る作りで、Unity 側にマウスの位置が無い）・選んだパターンの行の黒い字・複数選択の F は 1 つにしか寄らない・ギズモが値の変更の絵より遅れる・Scene の操作の説明の帯がギズモに重なる・Files の物を欄へ落とすとシーンが未保存のまま・選ぶ窓の絵が同じで名前が切れる・Package Manager の写しの明るいボタン。Inspector の「灰色の長方形」はスクロールバーだった（直す物ではない）。
- 点検役の残りの指摘（直していない）: Hierarchy の「〜を削除しました」の知らせが残り続ける・FaceEmo の案内文が小さく切れる・「Update When Offscree」が省略記号なしで切れる・800×600 のダイアログは文字が小さくスクロールバーがわずかに出る。
- 環境: 画面 3107（作業中のコード。next dev は会話が閉じると落ちることがある。無ければ `cd packages/frontend && NODE_OPTIONS=--max-old-space-size=1536 setsid npx next dev -p 3107` を裏で）→ `ssh -f -N -L 3001:127.0.0.1:3001 windows-host`（張ったまま）→ windows-host の Unity。画面は `/project/sample-avatar-eval`（改変）・`/project/sample-world-test`（配置）。手元の Unity はライセンス切れ。単発の確認は、`/usr/bin/chromium --headless=new --remote-debugging-port=<port>` を裏で起こして playwright-core（`~/.npm/_npx/*/node_modules`）の connectOverCDP で触ると速い。
- 注意: 保存や配置を起こす試験は、要求を `page.route` で止める（止める条件を誤ると本当に書き換わる）。サブエージェントに通させるときは 1 人の項目を小さく切る。

### 12-06: 本人が手で使って気になった 23 項目（進行中。計画は `docs/plans/manual-use-2026-12-06.md`）
- 本人の依頼: `docs/requests/2026-12-06-manual-use.md` の 23 項目を、不具合 → Inspector・Hierarchy・メニューバー → Files の Finder 化の順に直す。区切りごとに画面を撮って screen-auditor に見せて commit。push と windows-host 反映は確認不要。好みが分かれる所（Finder の機能の選び方）は仮決定で進めて確認一覧に積む。日英の両方の文言を入れる。
- フェーズ 1（不具合 2・7・8・17）と 3 の一部（1・3・4・5・6）は済み。理由と確かめは decisions.md 12-06。7（一括の有効・無効が遅い）は原因を測っただけで縮めていない。8 は配信の確かめができず（ヘッドレスでは配信が始まらない）型・lint のみ。
- 【反映】push 済み・windows-host へ反映済み（e378ab1、DEPLOY-END・health ok。反映前は裏の仕事なし）。
- 12-06 続き: **フェーズ 2（9・11）と フェーズ 4 の 12〜15・16（Hierarchy のみ）が済み**（理由は decisions.md 12-06「FaceEmo」「Hierarchy・上のバー」「16」）。9 は窓の幅の縮め（最小幅の広い窓をタブに収める）と、アバターの行の FaceEmo ボタン（`UnibridgeFaceEmoLaunch.cs` のメニュー項目＋menu-run）。新規作成・復元の経路は未確認。FaceEmo 窓のアイコンボタンが無地に見える（前からか未確認）。
- 残り（次のセッションがやる順）:
  1. ~~16 のパネルのタブの運び~~ 済み（dockview の `tabAnimation: 'smooth'` を theme に渡した。decisions.md 12-06「16」）。
  2. ~~フェーズ 5~~ 済み（Files の Finder 化。本人の決めで情報オン・プレビューオフ・タグ入り〔端末に覚える〕・一覧は残す。decisions.md 12-06）。**windows-host へは c8d83e4 までを反映済み。タグと既定の変更は未反映**（夜間モードのため反映は積んだ）。
  3. ~~7~~ Hierarchy 側は済み（set-active の 1 回の仕事）。Inspector の複数選択の撮り直し（約 18 秒）は**手元の負荷（load 30）のせい**と分かった。windows-host（CPU 40%、sample-avatar）で Hierarchy の 3 つを選び Inspector の有効のチェックを押すと、Hierarchy は 2.5 秒で反映、`POST /editor-windows/:id/elements` は 0.3〜1 秒で返った（押した 3 つは元に戻した）。直す作りは要らない。
  4. 手元の片付けは済み（backend・Unity・見えない Chrome を止め、sample-avatar の `git status` は控えと一致。画面 3107 は systemd のサービスなので残す）。`~/plum-assets.tar`・`~/plum-status.txt` は削除が自動判定で断られ残っている（本人が消す）。
  5. 【反映】a4ea166（タグ・情報の既定・一括の有効無効・タブの運び）を windows-host へ反映済み（ローカル反映スクリプト、DEPLOY-END・health ok。反映前は仕事なし）。戻し方: `install\unibridge.exe --quit` → install の `packages`・`frontend`・`unity-editor`・`tool-data` を消し、`ub-app\install-prev-20261123-lib`（直前の版）から戻す → `ub-app\start-app.ps1`。その前の版は `-lib2`。
- 注意: 8 は配信が始まらず確かめられなかった（ヘッドレス）。変えた画面は screen-auditor に撮ったスクショのパスだけ渡して点検してから commit する。
- 手元の検証環境（sample-avatar・Unity 起動済み・backend 3001・画面 3107・見えない Chrome 9333）は立てたまま（この会話の scratchpad に run.mjs・各 .mjs がある。無ければ playwright-core の connectOverCDP で作り直す）。**backend のファイルを保存すると Unity を巻き込む**。sample-avatar の Assets は 12-06 に `~/plum-assets.tar`（と `~/plum-status.txt`）へ控えた。戻し終えたら消す（Position X を 0.6 にした跡がシーンに残っている）。全部終えたら Unity を止め（`POST /api/unity/stop`）、控えから戻して `git status` を控えの `plum-status.txt` と突き合わせる。止めるのは `kill -- -<pid>`（自分が起こした backend・画面・Chrome）。

### 12-05 夜: 英語の画面に日本語のまま出ていた文を直した（Unity 側の例外・backend の残り。push 済み・windows-host へ反映済み）
- 本人の依頼: `docs/i18n-remaining.md` の 1・2 を直す。済んだら push・windows-host 反映（確認不要）。
- できたこと: Unity 側の例外とエラー行 約 250 か所（コード 193 個）を `UnibridgeError`（新しい `unity-editor/UnibridgeErrors.cs`。配置の一覧にも足した）の `ub:<code>{…} 英語` にし、backend が `unity.<code>` の CodedError に直し、辞書の `error.unity.*` で訳す。ジョブの失敗の理由・履歴の失敗の理由・作成やクローンの失敗も同じ形で運ぶ（worker の入口）。ジョブの名前・画像だけの会話の題・BLM のダウンロード名・作成とクローンの進み具合・再開の文も訳す。`unity/log.ts` の日本語の照合を外した。理由は decisions.md 12-05「英語の画面に日本語のまま出ていた文を直した」、仕様は SPEC の「全体」2 項目め。
- 確かめ: backend・frontend の tsc、`dev/checks/i18n.check.mts`（新しい Unity 側の失敗の検査を含む）、check-ui-wording が通る。C# は `dev/checks/csc-unity-editor.sh`（新しく作った。sample-avatar の rsp で csc）で通った。アップロードの `#else`（SDK の無いとき）の分は csc で見ていない。
- レビュー（change-reviewer）の指摘 1〜5 を直した（decisions.md 同じ節の最後）。
- 【反映】push 済み。f78b95c を windows-host へ（ローカル反映スクリプト、DEPLOY-END・health ok・画面 3000 が 200）。反映前後とも裏の仕事は無し。windows-host の install に UnibridgeErrors.cs・backend の coded-error.js・画面の辞書（error.unity.*）が入っていることを確かめた。Unity 側のスクリプトは次に Unity を使う操作のときに自動で配られる。
- 残り: Unity を実際に動かして失敗を起こし、英語・日本語の画面で訳を見たことはまだ無い（例: Animator パネルで同じ名前のパラメーターを足す）。アップロードの SDK の無いときの分（#else）は csc で見ていない。

### 12-05: 画面の日英の両対応（Web・Windows アプリ・インストーラーは済み・push 済み・windows-host へ反映済み）
- 取りまとめ役の判断（本人が任せた）: 12-05 夜の仮決定（クローン・リーダー表示・名詞止め）は確定。~/.codex/AGENTS.md の「アプリの日本語・英語の両対応」に従う。push・windows-host 反映は確認不要。
- 済み: Web は手前の言語が日本語なら日本語・それ以外と訳の無い文言は英語、設定は「自動・日本語・English」、英語の複数形は ICU の plural の書き方。Windows アプリは文言を `app/Strings.resx`・`Strings.ja.resx` へ移し、アプリ内の切り替えを外し、`InvariantGlobalization` を外した（有効だと常に英語だった）。インストーラーは英語が既定・言語の窓なし・前の言語を引き継がない。backend の一部（再起動での中断・VPM・ベイク）に印を付けて画面で訳す。試験は `dev/checks/i18n.check.mts`。理由は decisions.md 12-05「画面の日本語・英語の両対応」。
- 確かめ: tsc・i18n.check・check-ui-wording が通る。レビュー（change-reviewer）の指摘 1・2・4 は直した。windows-host の画面は Accept-Language が en・fr→英語、ja→日本語で、manifest も合う。英語の画面で「Open in 1 tab」の単数を見た。Windows アプリの ja のサテライトで日本語・英語・fr→英語が引けることを windows-host で確かめた（アプリの窓の見た目は見ていない。windows-host の Windows は英語）。
- 版: Windows アプリ 0.1.2（unibridge-setup-0.1.2-202612051739.exe を appshelf へ）。
- 残り（次のセッション）: 英語の画面に日本語のまま出る文（Unity 側の例外 約 200 か所・ジョブの名前・BLM のダウンロード名・「（画像）」・作成とクローンの進み具合・再開の文）。一覧と直し方の案は `docs/i18n-remaining.md`。
- 前からの見た目の崩れ（今回と無関係）: ファイルパネルの見え方の選択欄が日本語で「フ」まで縮む。

### 12-05 夜: 画面の日本語の見直し（済み・push していない・windows-host へ反映していない）
- 本人の依頼: アプリの画面の日本語を共通の決まり（丁寧語・短いボタン・定着したカタカナ語。落とす→ダウンロード、版→バージョン）にそろえる。全プラットフォーム。
- できたこと: Web の辞書 ja.ts 616 件・Windows アプリとインストーラーと frontend の直書き 81 件・backend と Unity 側から画面に出る文 41 件を直した（13cd782）。決まりと用語の表は `docs/ui-wording.md`、前後の一覧は `docs/ui-wording-changes.md`、理由と仮決定は decisions.md 12-05。SPEC の「全体」に決まりの項目（確定）。
- 戻らないように `scripts/check-ui-wording.mjs`（`pnpm check:ui-wording`、`pnpm check` に入れた）。
- 仮決定（本人に見てもらう）: リポジトリの「取り込む」→「クローン」・Claude の操作の一行は名詞止め（「ファイルの編集」、失敗は「（未実行）」）・「読むモード」→「リーダー表示」。英語は変えていない。
- 確かめ: backend・frontend の tsc、check-ui-wording、ps1-bom が通る（check:tool-names は今回触っていない 3 か所で前から落ちる）。Unity 側の C# 27 ファイルは csc で通った（sample-avatar の rsp）。手元の dev で browser-read-auto・read-zoom・read-limits が通った。browser-multi-panel は「読み込み直したあと 1 枚目のアドレス欄が空」で落ちるが、文言を直す前（d7fbfe3）の画面でも 3 回中 2 回落ちる前からの揺れ（12-04 の「付け直し直後にアドレス欄が空」の直しが足りていない可能性）。
- 版: Windows のアプリを 0.1.1 にし（ba6d022）、`ローカルのパッケージ掲載スクリプト` で windows-host で組んで appshelf に載せた（unibridge-setup-0.1.1-202612050643.exe。組み立てに next build・dotnet publish・ISCC を含むので、組み立ての確認を兼ねる）。claude-lab の VM はメモリの枠が埋まっていて使えなかった。
- 残り: push（夜間モードのため温めている。朝以降も push は温める指示）・windows-host への反映（ローカル反映スクリプト）は本人の判断のあと。
- 手元の dev サーバー（pnpm dev）と読むモードの試験用サーバー（127.0.0.1:3190）は止めた。
- 画面の点検（screen-auditor、プロジェクト一覧と編集画面を 1400・390px）: 文言の切れ・常体は見つからず。今回と関係なく前からある物として、ファイルパネルの見え方の選択欄が「フォル」で切れる（プロジェクト一覧の右の狭いパネル）・Inspector の「Unity の表示のまま」が何のボタンか読み取りにくい・見えないブラウザで Scene の「ストリームを開始しています…」が映像の上に残る、を指摘された（直していない）。

### 12-04 夜: 「⋮」の文字の大きさを 1 行に・各項目にアイコン（push 済み・windows-host へ反映済み）
- 本人の依頼: (1) 文字の大きさを 1 行に「−」「今 n%」「＋」(2) メニューの各項目にアイコン。
- できたこと: 「[大小の A] 文字の大きさ [−] [n%] [＋]」の 1 行。今の値を押すと 100% に戻す（100% のときは押せないが薄くしない）・どれもメニューを閉じない・読み上げ名は前の 3 項目と同じ。アイコン: 取り直す＝写しと回る矢印・映像で見る＝画面と再生・読むモードで見る＝本・この端末で開く＝外へ出る矢印。作りは `PopupMenu` の `inline`（行は role=group、ボタンは menuitem）と `Icon` に 4 つ。SPEC のブラウザパネル、理由は decisions.md 12-04「「⋮」の文字の大きさを 1 行に」。
- 点検で見つけて直した: メニューの角の外に影が四角く出る（全メニュー共通。`.popupMenu` に丸み）・パネルの付け直し直後にアドレス欄が空（作り直した時点で URL を帯へ伝える）。
- 確かめ: browser-read-auto（幅 1400／800／390／320px でメニューを開いて 1 行・順・アイコン・収まる・切れない・押せる・アドレス欄、＋で 110%→今の値で 100%）・read-zoom・multi-panel が手元で通った。撮ったメニューを screen-auditor に 2 回見せ、2 回目はメニューの指摘なし（残りは開発用の「N」・320px で上の帯が 3 段など今回と無関係）。手元の dev サーバーは止めた。
- 反映: 1e065a6 を windows-host へ（ローカル反映スクリプト、DEPLOY-END・画面 3000／backend 3001 とも 200・windows-host の組んだ画面に新しいメニューの作りが入っていることを確かめた）。反映前に仕事・Claude の返答中が無いのを確かめた。反映後、トンネル越しの見えないブラウザで windows-host の画面（sample-world-test、1400・390px）の「⋮」を開き、新しいメニュー（1 行・アイコン・丸い角）が出るのを見た（本人のブラウザのパネルは移動させていない。main は空のページなので「この端末で開く」は押せない＝正しい）。

### 12-04: ブラウザパネルの上の帯を一列にした（push 済み・windows-host へ反映済み）
- 本人の依頼（取りまとめ役経由）: 上の帯を一列に。(1) 自動で取り直すを既定にして入・切の UI を無くす (2) 拡大率などの設定は「⋮」のメニューへ。
- 帯は `← → ⟳ [⌨ 映像のときだけ] アドレス ⬇ ⋮` の 1 本。読むモードの 2 段目の帯（A−・n%・A＋・自動で更新・取り直す）は無くした。「⋮」は Hierarchy と同じ `PopupMenu`（右端そろえの `alignRight` を足した）で、文字を大きく／小さく／戻す（今 n%）・写しを取り直す・映像で見る／読むモードで見る・この端末のブラウザで開く。狭いときはアドレス欄だけが縮み、URL の末尾に「…」。SPEC.md のブラウザパネル、理由は decisions.md 12-04。
- 確かめ: `browser-read-auto.e2e.mjs` を書き直し（自動で進む・入切の欄が無い・幅 1400／800／390／320px で一列・メニューの項目・取り直し。`SHOT=<フォルダ>` で帯とメニューを撮る）。`browser-read-zoom`・`browser-multi-panel` をメニューの形に直し、3 本とも手元で通った。映像のときの帯も 1400・320px で一列。screen-auditor の指摘のうち、320px の URL のぶつ切りとメニューの等幅の印を直した（Next の開発用の「N」・HN の右の白い帯は今回と無関係）。
- 反映: d560a8d と 2ca6e1d を windows-host へ（ローカル反映スクリプト）。appshelf のインストーラーは版（0.1.0）が変わらないので組み直していない。手元の dev サーバーは止めた。
- 注意: 前の「自動で更新」の覚え（`ub.browser.readAuto.<タブ>`）は読まなくなった（切っていたパネルも自動で取り直す）。狭い幅で Scene などに切り替わったとき、試験でブラウザのタブを名前で引けないことがある（タブがアイコンだけになる）。

### 12-03 夜: フェーズ 5（版を組んで appshelf に載せる）済み（push 済み・windows-host の本番は触っていない）
- Windows のインストーラー（Inno Setup・管理者なし・`%LOCALAPPDATA%\Programs\unibridge`）を作り、windows-host で組んで **appshelf の `unibridge`（Windows x86_64、0.1.0・202612032142）に載せた**: https://unity-host.example.net:9446/a/unibridge 。手元の控えは `dist/windows/`（git の外）。
- 次から載せるのは `ローカルのパッケージ掲載スクリプト '変更点'`（HEAD を windows-host で組んで載せる。約 4 分。`--no-publish` で組むだけ）。
- 確かめ: windows-host で `ローカルのインストーラー確認スクリプト` が全部通った（入る・起きて 200・同じ場所の常駐アプリだけ止める・更新・アンインストール）。日本語の最初の窓は画面で見た。結果と未確認（対話で最後まで押す・仕事中の確認・本番をインストーラーの場所へ移すか）は `docs/plans/windows-app.md`「フェーズ5の結果」、理由は decisions.md 12-03 夜「フェーズ 5」。
- 常駐アプリに `--quit --only-this-root` を足した（インストーラーが使う）。windows-host の本番の常駐アプリは古い版のまま（反映は ローカル反映スクリプト では入らない。app\ の入れ替えは HANDOFF 下の 12-01 の手順）。
- 試験で入れた node.exe に Windows ファイアウォールの確認が出た（初めて入れた人も出る。README に書いた）。試験の分の遮断の規則は消した。手元の dev サーバーは立てていない。

### 12-03 夜: フェーズ 4（読むモードの前後の実測）済み（push 済み・コードの変更は実測の道具だけなので windows-host 反映なし）
- 前＝801718f・後＝620a0a3 を手元で交互に 3 回ずつ。表と読み方は decisions.md 12-03 夜「フェーズ 4」。画面で開くまで BOOTH 8.24→1.41 秒・MDN 9.57→2.19・Wikipedia 3.69→0.80・戻る 6.17→0.15（中央値）。サーバーの 1 回あたりは前後で同じ。BOOTH の取り直しの 1.5 秒の大半は MHTML を撮る所（約 1.25 秒）。
- HN だけ後が遅く見えたのは、開いた直後のパネルの開き直しの取り直しを待っていたため（6 秒待ってから開くと 0.54〜0.74 秒で前と同じ）。直していない（直すなら移動が来たら撮るのをやめる）。
- 実測の道具 `read-mode-e2e.mjs` の画像の数え方を直した（自動の取り直しで文書が替わると 0 枚と出ていた。画像の欠けは無い）。
- 手元の dev サーバー・前の版の worktree は止めて消した。

### 12-03 夜: フェーズ 3（「BLM へ引き渡す」の実機確認）済み（push 済み・windows-host へ反映済み＝a976ae6、12-03 21:17 頃）
- **BLM 本体が v0.7.0 に更新され、DB の版が 20261119 になっていて、本番の BLM の同期と引き渡しが「未確認の版」で止まっていた**。版の差分を全部見て足すだけと確かめ、20261119 を確認済みにした（付け直したタグ・カテゴリの新しい意味も読む）。3d5ee11。
- 本番の画面で押した: 1 品目（5387922）は BOOTH から品が消えていて（404）断られた（BLM を止める前に断るので何も変わらない。知らせを分かりやすくした）。2 品目 Milk Tea Twintails（7933986）は引き渡せた: 知らせ・BLM 12 品・フォルダが BLM の保存先へ移った・BLM を開き直して一覧の先頭に出て、品の中にフォルダが見えた。DB の控え: windows-host の `~/.unibridge/library/blm-backups/blm-db-2026-12-03T12-08-55-739Z`。
- 見つけて直した: 引き渡した品・BLM が展開した品・unibridge 側にも残る品で、ファイルの行が 2 つに分かれる（「1/2」や同じ名前の行が 2 つ）。BLM の 12 品とも重複なし（f1e9588・a976ae6）。詳細は decisions.md 12-03 夜「フェーズ 3」。
- 後片付け: BLM は**動いたまま**にした（作業前は止まっていた）。本番のレイアウトに足したライブラリのパネルは閉じた。トンネルは閉じた。手元の dev サーバーは立てていない。
- 未確認のまま: BLM の更新の知らせ（本物の更新が無い）。

### 12-03 夜: フェーズ 2（BOOTH 以外のページの崩れ）済み（push 済み・windows-host 反映は下の【反映】を見る）
- 比べる道具 `dev/checks/read-layout-compare.e2e.mjs <URL…>`（手元の backend と画面が要る。`VIEW=` 画面の大きさ・`STYLE=n`・`PROBE=<文字>`・`OUT=` スクショ）。MDN・BOOTH の一覧と検索・Wikipedia・VRChat の文書とフォーラム・GitHub・Zenn・Qiita・Unity の文書を見た。
- 直したもの（decisions.md 12-03「BOOTH 以外のページの崩れ」）: 重ねて出すスクロールバーの端末で全部 15px ずれる・サーバーのページが帯の分 28px 高い・MDN の左の目次の枠の中のスクロール位置・BOOTH の一覧の「カテゴリ」など選択欄／入力欄の今の値・開くたびに「Failed to generate MHTML」の赤い知らせが一瞬出る（撮り直す）。change-reviewer の指摘 8 件も直した（入力した値はサーバーのページの DOM に書かない、など）。
- 残る差は字体（Murecho）による字幅の数 px と、フォーカス・広告の枠だけ（仕様どおり）。MDN は全要素一致。
- 試験 8 本（browser-readable・reopen-url・events・read-morph・multi-panel・read-auto・read-zoom・read-limits）が手元で通った（12-03 22 時台）。read-limits の後半（パネル 6 枚まで）も通った。手元の backend・画面・試験のページは止めた。
- 【反映】06e429f を windows-host へ反映済み（12-03 21:00、DEPLOY-END・画面 3000／backend 3001 とも 200）。本番の backend で、別のタブ `ubcheck` を使い、MDN の position で左の目次の位置（`data-ub-scroll="0,7256"`）、BOOTH の一覧で「カテゴリ」が「3Dモデル」に選ばれた写しが返るのを確かめた（`ubcheck` のタブは BOOTH の一覧を開いたまま。使われていない順に閉じられる）。本人のパネル（main）は触っていない。

### 12-03 夕: レビューで残した 5 件を直した（push 済み・windows-host へ反映済み＝d687d4d、12-03 20:14）
- 中身は decisions.md 12-03「レビューで残した 5 件を確かめて直した」・SPEC の読むモード。新しい試験 `dev/checks/browser-read-limits.e2e.mjs`（時計のページで自動の取り直しが幅を送らず間が広がる・パネル 6 枚まで・7 枚目で知らせ）と、既存の読むモードの試験 7 本が手元で通った（20:20 頃）。
- 12-03 20:08: 取りまとめ役の依頼で、この機の systemd ユーザーサービス `unibridge-a2ui-trial-frontend`（next dev、18:14 に 4.5GB で OOM）に `NODE_OPTIONS=--max-old-space-size=1536`・`MemoryHigh=2G`・`MemoryMax=2560M`・`RestartSec=5` を足した（dev のまま。超えたらこのサービスだけ止まって起き直す）。元の単位ファイルの控えは `~/Documents/git-cloned/unibridge-a2ui-trial-frontend.service.bak-20261203`。戻すなら控えを `~/.config/systemd/user/` へ戻して `systemctl --user daemon-reload && systemctl --user restart unibridge-a2ui-trial-frontend`。

# 引き継ぎ（今の状態。2026-11-25 に書き直し・12-03 更新）

経過の日誌ではなく「今の状態」。経緯・決めたこと・試して駄目だったことは `docs/decisions.md`（日付順）、仕様の正本は `SPEC.md`、計画は `docs/plans/`（`booth-library.md`・`windows-app.md`）。

## 目的

unibridge＝Unity エディター（VRChat のアバター・ワールド）を Web から操作する試作。サーバー（windows-host の Windows）で Unity・Chromium を動かし、スマホ・別 PC のブラウザから使う。**リポジトリは友人のためにいずれパブリックにする予定**（本人の方針。非公開版は作らず、本人が使うのも公開版そのもの）。

## 今の状態（ブランチ `feat/editor-tool-integration`）

- **origin へ push 済み（この更新の commit まで。11-25 は本人が push・反映・実機操作を自律的にと指示）**。作業ツリーはきれい。**windows-host の本番は 5a32ad1 相当（連携・ダイアログの直し・アイコンフォントの直しまで反映済み）**。
- 「BLM で DL」はサーバーが落とす形（b457e34）。連携を有効にした品は BLM が正本（本人の方針 11-25・decisions.md）。**windows-host の本番（`C:\Users\example-user\ub-app\install\unibridge.exe`、画面 3000・backend 3001・Redis 6391）は 5a32ad1 相当（連携・ダイアログの直し・アイコンフォントの直しまで反映済み）**。
- 本番の戻し方: `install\unibridge.exe --quit` → install の `packages`・`frontend`・`unity-editor`・`tool-data` を消し、`ub-app\install-prev-20261123-lib`（直前の版）から戻す → `ub-app\start-app.ps1`。その前の版は `-lib2`。

### ライブラリ（BOOTH の買った物の管理。公開版の線引きで作った）— 反映済み

- Web の「ライブラリ」パネル。品の入口は 3 つ: (1) **BLM の同期**（読み取り専用。`booth/blm-reader.ts`・`library/blm-sync.json`。起動時 1 回＋「BLM と同期」。BLM の DB はコピーして `node:sqlite` で読み、BLM のデータには書かない・動かさない。確かめは前後の sha256）(2) **本人が貼った URL／ID**（`booth/item-meta.ts`。公開の `items/<id>.json` を Cookie なし・直列・2 秒以上の間隔・20 件ずつ・30 日キャッシュ。貼った ID は全部「待ち」で、「次の 20 件を取る」を本人が押して進める）(3) **過去の控え**（`snapshot.json`・`links.json`・`installs.json`。読み取り専用。「待ちに足す」で品の ID を待ちに入れる）。
- BLM のフォルダ（`blm:b<品 id>/…`）は読み取り専用の外の置き場として、取り込み・中身の表示・品ごとの整理に使える（実機で sample-world-test に取り込めた）。品ごとの整理（段階 2a）: Files パネルの「見る場所」が今のプロジェクトのとき「フォルダ／品ごと」。包みの GUID と .meta の GUID を突き合わせる（読むだけ）。
- **BOOTH の Cookie 系は削除済み**（購入一覧の読み取り・直に落とす・`booth_library`／`booth_download`）。`booth_search`・`booth_item` は本人が残すと決めた（Cookie なし）。
- 公開版の線引き（本人の方針）: 入れない＝ログイン／Cookie の保管・購入履歴の巡回・DL の自動化・情報の外部送信・購入履歴から ID を拾う手段。入れてよい＝本人が渡した ID の商品情報・DL 済みファイルの整理・BLM の読み取り専用の参照・BLM を開いて本人が押す導線。根拠と BOOTH への問い合わせ案は **Vault の `Human/Projects/Unibridge/booth-公開前の確認メモ.md`**（問い合わせは公開直前に本人がまとめて行う。こちらから送らない。メモへの追記 6〜10 は Vault に commit・push 済み）。
- 併用の原則（BLM は任意・書かない・横取りしない・二重に落とさない・品の鍵は BOOTH の品 id）は `docs/plans/booth-library.md` の「BLM との併用の原則」。

### ブラウザパネルの「読むモード」— 操作の転送まで反映済み

- 「読む」ボタンで、映像の代わりに**読み込み後のページを静的なコピーにして、クライアントの sandbox iframe で描く**（`browser/readable.ts`・`BrowserReadView.tsx`）。MHTML → CSS インライン・画像／フォントは内容の印（`ub-res://`）でサーバーが配る（`resource-store.ts`・`GET /api/browser/res/:id`）・スクリプト除去・CSP。フォントは MHTML に入らないので、ページが読んだ公開 URL だけをサーバーから取る。
- **操作の転送**: 要素の安定な印 `data-ubn` で、画面の操作（押下・hover・文字入力・キー・フォーカス・スクロール・チェック・フォーム送信＝POST／ログイン）をサーバーのページの同じ要素へ送り、結果は**差分で直して**反映（`lib/dom-morph.ts`。入力値・フォーカス・スクロールが飛ばない）。ページの変化は MutationObserver の `domSeq`。パネルの幅もサーバーへ伝える。
- 反映済み: ファイルのリンク・JS・`data:` のダウンロードは落ちる。押した直後 20 秒はダウンロード一覧を 1 秒ごとに更新。「BLM で DL」の deeplink は、端末へ渡さず、サーバーが処理する（連携の設定による。SPEC.md）。
- 動かないもの: ファイルの選択・ドラッグ・右クリック・動画／canvas／WebGL・`blob:` のダウンロード（サーバーのブラウザが知らせを出さない）・反応までの約 1 秒の遅れ。足りなければ全面の DOM 差分の流し込み（rrweb 型）を検討（decisions.md 11-24）。
- 確かめ: `dev/checks/browser-readable.check.mts`・`browser-readable-events.check.mts`・`read-morph.check.mjs`（本物の Chromium）と、windows-host の試験用の口でのパネル操作（`ローカル検証資料`、下）。

### Windows アプリ（WinUI 3 の常駐アプリ）— フェーズ 1〜4 済み

- 計画と結果: `docs/plans/windows-app.md`（末尾にフェーズごとの結果と注意）。`app/`（WinUI 3）は **windows-host でしか組めない**（`scp app/* windows-host:C:/Users/example-user/ub-app/app-src/` → `dotnet build -c Release -p:Platform=x64`）。windows-host は既にこのアプリだけで動いている（旧 ub-test-dev は無効。移行の戻し方は decisions.md 11-23「windows-host を旧環境から…」）。
- フェーズ 5（Inno Setup・自動起動・self-contained publish・appshelf）は 12-03 に済み。未確認: 設定の窓の winget・クローン・pull・ダウンロード削除・口を変えた再起動、仕事中の確認ダイアログ、Unity を起こす仕事・Claude パネルの返答・Web Push が移行後に動くか。

## BLM との連携・読むモードの詰め（11-25。本人の指示: 反映・push・実機操作（デスクトップ・ブラウザ・BOOTH のログイン済み画面）は確認なしで自律的に。止まらないことを最優先）

- 「BLM に任せる」設定（`POST /api/booth/library/blm/delegate`・windows-host は ON）: 「BLM で DL」の 302 をサーバーの OS で開き BLM に落とさせる。ダウンロード一覧に品の名前・落とした量・総量（`probeBoothFile` で先に調べる）を出し、完了で BLM を同期、ライブラリのパネルは同期を 2 秒おきに見て自動で読み直す。**反映済みは 9065262 まで**。完了の検知: 新しい品は BLM の DB の登録の更新で約 2 秒、登録済みの品への足し落としは「総量に届いて 3 秒」（DB の更新が無いため。9065262 で足した分は実機で未確認）。経過はバックエンドのログ（`/api/logs`、`[BLM]` の行）に出る。
- 読むモードのフォント: ページの font-family の一覧に `UBMurecho` を総称の前へ挟み（`withFontFallback`）、画面側が Next の Murecho の @font-face を `UBMurecho` の名前で iframe へ渡す（`BrowserReadView.tsx` の `uiFontStyle`）。windows-host へ反映済み・**実機の見た目は未確認**。

### 11-25 の結果と残り

- **完了検知は実機で確認済み**（decisions.md 11-25）: 登録済みの品の足し落としで、最後の増加から 3 秒で完了・誤判定なし。
- **連携（手順 2・3）は実機で通った**: `booth/blm-writer.ts`・`blm-integrate.ts`・`/api/booth/library/blm/integrate`。windows-host の本物で 8997892（Sharp Edge）を引き渡し、DB の控え（windows-host の `~/.unibridge/library/blm-backups/blm-db-2026-11-24T16-23-48-229Z`）・ファイル移動・BLM の再起動と検索・詳細表示まで確認（BLM は私が止めて開き直した。今は動いている）。ライブラリの品の展開に「BLM へ引き渡す」ボタン（確認つき）。**未確認**: 画面のボタンを実機で押す・BLM の更新の知らせ（variations の order_id を書かないため出ない可能性）・BLM のファイル一覧（品の窓の中）の見え方。引き渡した後、ライブラリの一覧に同じ品の行が 2 つ出ることがある（zip の元の記録と BLM のファイル。`fileStates` の重複表示。要整理）。
- **読むモード(a)** 解決（実機で確認）: 本当の原因は「BLM で DL」後に BOOTH の confirm ダイアログが出てページが止まることで、自動で閉じるようにした（decisions.md 11-25）。画面側の取り直しの取りこぼしも直した（c4fdfa0）。(b) 遅さ: サーバー側の取得は約 0.3 秒、BOOTH のライブラリのページで配置の崩れは見えなかった。広く見るなら別のページで再確認。

### 残り（上から。本人の許可は不要）

1. 読むモードの (c) アイコンフォントの欠けは直した（decisions.md 11-25）。ほかのページ（商品一覧など）でも見て、まだ崩れがあれば直す。windows-host の frontend 3000 は `ssh -f -N -L 3300:127.0.0.1:3000 windows-host` で手元の 3300 へ。
2. 画面の「BLM へ引き渡す」ボタンの実機確認（重複行の整理は済み。BLM を止めるので、引き渡した後は BLM を開き直す）。
3. 本人の確認事項（下）。

## 11-25 の後片付けメモ

- windows-host の BLM は私が止めて開き直した（今は動いている）。試験で落ちた直の 80MB の psd は消した。ただし BLM 経由で b6667755（Chibi_DressUpTool 7.6MB）が BLM に落ちた（試験の副作用。BLM のフォルダなのでそのまま）。
- 連携の DB の控えは windows-host の `~/.unibridge/library/blm-backups/`。

## 11-30 夜の実機確認の巡回（結果）

- 通った: A2UI 試作 `/a2ui-trial`（linux-host＝この Linux 機の dev server・Playwright で、チェック／スライダー／文字／送信・許可外の拒否まで）。windows-host 本番の画面が開き Unity が起動・停止できた。
- 追記: メモリが空いたあと、windows-host 本番のライブラリのパネル（BLM 同期の表示・品の展開・「BLM へ引き渡す」ボタンの表示）を Linux の Playwright で確認済み。ボタンは押していない。
- 残り（12-01 更新）: 確認一覧は 11-19 の a6a1c615（Preview・スクロール・Scene・Web Push。Web Push は実機の通知が要る）と「公開は別リポジトリ」の記録だけ。BLM 引き渡しは押して確認済み・日本語表示も確認済み・Inspector は RefreshInspectors の仕組みを確認済み（窓での見え方は未確認）。未確認: 仕事中の確認ダイアログ・BLM の更新通知。詳細は decisions.md 12-01。
- 追記（12-01・本人了承の windows-host 実機確認）: WinUI 3 アプリの「ダウンロードの削除」は本番版で確認が出ず消せなかったので ConfirmWindow に直した（b7df000）。**12-01 に本番へ反映済み**（unibridge.dll・.pdb・resources.pri だけ入れ替え。戻し方: `--quit` → `ub-app\install-prev-20261201-app` の 3 ファイルを install へ戻す → `start-app.ps1`。本番で確認の窓が出て削除できることを実画面で確認）。クローン・git pull・口の保存と再起動の帯は試験用の口で通った。試験用の残り物は 12-01 に本人の了承で消した。詳細は decisions.md 12-01。
- 機械: mac-computer は家の常時 Mac、cramshell は持ち歩きの MacBook、cramgent はその中の omarchy。確かめたときは機械名を書く。

- 12-01 夜: 読むモードの商品一覧（BOOTH browse）は崩れなし（確認済み）。winget 導入ボタンは windows-host の実画面で動いた（vrc-get が 1.9.2→1.9.3 になった以外は元どおり・後片付け済み。詳細は decisions.md 12-01 夜）。BLM の更新通知は本物の更新が無く未確認。

## 12-02〜03 読むモードの拡充（ブランチ feat/a2ui-trial。**push 済み・windows-host へ反映済み（cdbc99c、12-03 14:07）**）

本人の依頼: (1) 読むモードを拡充し、速さを詰め、読み直しを適切にし、既定のモードにする（映像へ戻す手段は残す）(2) 字体を UI と同じ Murecho に (3) ブラウザパネルを複数出して別々のページを読む (4)（12-03）BOOTH の「最近見た商品」の画像が細い・アイコンや文字の位置のずれを、元のページと並べて直す。仕様は SPEC.md「ブラウザパネルの『読むモード』」、経緯は decisions.md 12-02・12-03。

### できたこと（各 commit に SPEC の更新と試験つき）
- 字体（UBMurecho／UBCode）・既定を読むモードに・速さ（URL の印・長いポーリング・合流・同じなら送らない・画面側のキャッシュ）・自動で更新の入／切・backend の起動し直しで開き直す・iframe の中身・canvas／video の絵・Ctrl／中ボタンで新しいパネル・文字の大きさ。
- **12-03 BOOTH の崩れ（原因 3 つ。decisions.md 12-03）**: MHTML が CSS の順を入れ替える（撮る前の印 `data-ub-sheet` で戻す）・Shadow DOM の中の CSS を落とす（撮る前に集めて戻す `data-ub-sc`）・独自の部品が全部「未定義」になる（`data-ub-undef` で `:defined` を解く）。BOOTH の品・トップ・検索一覧・ショップ・ライブラリで、元のページと全要素の位置・大きさが 2px 以内で一致（手元）。windows-host の本番でも「最近見た商品」の正方形・アイコン 82 個の中身を確認。
- 文字の大きさ: iframe を「幅÷倍率」で作って iframe ごと拡大する形に変えた（元は html に zoom で、メディアクエリがパネルの幅のままだった）。SPEC は確定。差分で新しく出た要素の Shadow DOM が空になる不具合も直した（パンくずの「＞」が消えていた）。
- push 前のレビュー（change-reviewer）の指摘のうち 7 件を直した。残り 5 件は decisions.md 12-03「push 前のレビュー」の「残した」。
- 反映の手順は今のブランチ（HEAD）を取り込む形にした（`ローカル反映スクリプト`・windows-host の `ub-app\build-lib.ps1` も置き換え済み）。

### 12-03 夕: レビューで残した 5 件を直した（commit 済み・**未 push・windows-host 未反映**）
- 中身は decisions.md 12-03「レビューで残した 5 件を確かめて直した」・SPEC の読むモード。型の確認は backend・画面とも通った。
- 新しい試験 `dev/checks/browser-read-limits.e2e.mjs`: 前半（時計のページで 40 秒。自動の取り直しが幅を送らない・間が 1.5→9 秒に広がる）は手元で通った。**後半（パネル 6 枚まで・7 枚目で知らせ・片付け）は、この機のメモリ不足で試験が止められ未確認**（帯が混むとタブがアイコンだけになり名前で引けないので、タブの `title` で数える形に直したところ）。手元の画面のレイアウトに、試験で足したブラウザのパネルが数枚残っている（試験の片付けで閉じる）。

### 残り（本人の 12-03 の指示の順。phase-board のフェーズ 2〜5。フェーズごとにセッションを替える。本人の許可は不要）
- ~~フェーズ 2~~: 済み（12-03 夜。上の「フェーズ 2」）。
- ~~フェーズ 3~~: 済み（12-03 夜。上の「フェーズ 3」）。
- ~~フェーズ 4~~: 済み（12-03 夜。上の「フェーズ 4」）。
- ~~フェーズ 5~~: 済み（12-03 夜。上の「フェーズ 5」）。
- その後（指示なし）: ファイルの選択（`input[type=file]`）を足すか（足りない機能: ドラッグ・右クリック・動画の再生・`blob:` のダウンロード）。
- 手元の試験はメモリを食う（next dev が膨らむ）。立てるときは `NODE_OPTIONS=--max-old-space-size=1536` を付け、終わったら止める。

### 試験の動かし方（手元 linux-host）
- backend: `cd packages/backend && npx tsx watch src/index.ts`（3001）、画面: `cd packages/frontend && npx next dev -p 3107`、試験のページ: `node dev/fixtures/read-mode-fixture-server.js`（127.0.0.1:3190）。長く使うなら `setsid nohup … &` で切り離す。**このセッションで立てたものは全部止めた**。
- 試験: `cd packages/backend && npx tsx ../../dev/checks/browser-readable.check.mts`・`reopen-url.check.mts`・`browser-readable-events.check.mts`、`node dev/checks/read-morph.check.mjs`・`browser-multi-panel.e2e.mjs`・`browser-read-auto.e2e.mjs`・`browser-read-zoom.e2e.mjs`。画面は `/project/batch-flow`（Unity は起きない）。12-03 に全部通った。
- **元のページとの比べ方**: 道具にした＝`node dev/checks/read-layout-compare.e2e.mjs <URL…>`。中身は: サーバーの Chromium に `~/.unibridge/browser/profile/DevToolsActivePort` の口で playwright-core の `connectOverCDP` でつなぎ（`browser.close()` は呼ばない）、元のページと `/api/browser/readable` の HTML（`ub-res://`→`/api/browser/res/`、`__UB_ORIGIN__`→画面の生まれ）を同じ幅で描いて、`data-ubn` ごとの位置・大きさを比べる。当たっている規則は CDP の `CSS.getMatchedStylesForNode`。
- 手元のサーバーの Chromium のプロファイル（`~/.unibridge`）は BOOTH にログイン済み。公開の品ページ・トップ・検索・ショップ・ライブラリ（自分の購入一覧の表示だけ）を開いた。ダウンロード・操作はしていない。

## 次のセッションが最初にやること

1. このファイルと `docs/decisions.md` の末尾（11-24）を読む。`git status`・`git log origin/feat/editor-tool-integration..HEAD` で未 push を確かめる。確認一覧（phase-board の check）の自分の項目を見て、本人の返事があれば従う。
2. 本人の判断を待つもの（下）は、本人の返事が来るまで進めない。反映・push・実機操作は本人が 11-25 に自律でよいと指示済み。
3. 反映は `ローカル反映スクリプト`（確認不要）。

## 本人の判断待ち（確認一覧にも載せてある）

- **公開は別リポジトリ。その時に整理する**（本人の方針 12-01。今のリポジトリの履歴は書き換えない・整理は今は進めない）。公開の時が来たら、新しいリポジトリへ持っていく中身を選ぶ（個人のパス・購入品の名前・Cookie を借りるコードは除く）。選ぶときの確認項目: (1) 全 commit の作者メールが個人の gmail（noreply に・履歴の作り直しと一緒に）(2) `docs/` に個人のパス（`C:\Users\example-user\…`）・購入品の名前・試験の記録がある（作業メモは除く）(3) 履歴に、削除済みの Cookie を借りるコードが残る（そのまま出すか作り直すかを公開直前に決める）(4) commit メッセージの `Claude-Session:` のリンク。
- windows-host のライブラリで「過去の一覧の控えに …件」→「待ちに足す」→「次の 20 件を取る」を本人が押す（本番にはまだ足していない）。

## 触ってはいけないもの・注意

- push・windows-host への反映は確認なしで進めてよい（本人 11-25・12-03。Unibridge に本番は無い）。反映の前に `/api/tasks` と Claude の返答中（`/api/assistant/sessions` の running）でないことを確かめる。本番の入れ替えは `ローカル反映スクリプト`（`ローカルの反映スクリプト群` の build-lib.ps1・swap-lib.ps1 を windows-host の `ub-app\` へ置いたものを使う。仕事中は swap が BLOCKED で止まる）。windows-host で pwsh に渡す文字列に「ub-lib」「ub-fixture-server」を含めると、`lib-kill.ps1` が自分自身を止める。
- **試験用の口**（`C:\Users\example-user\ub-lib`。src は clone、config はブラウザのプロファイルの写し＝**BOOTH のログインの Cookie を含むので windows-host の外へ出さない**、**downloads は本物へのジャンクション**＝試験で落ちたファイルは本物の downloads に残るので、終わりに削除 API（`POST /api/browser/files/delete`）で消す）。起動: 手元から `ssh -L 3120:127.0.0.1:3120 -L 3121:127.0.0.1:3121 windows-host 'pwsh -NoProfile -File C:\Users\example-user\ub-lib\run.ps1'`（画面 http://localhost:3120・backend 3121。止めるのは `lib-kill.ps1`）。**今は止めてある**。clone の更新は `git fetch ..\lib.bundle <枝>; git reset --hard FETCH_HEAD`（bundle は `scp` で `ub-lib\lib.bundle` へ）。
- 読むモードの試験: `dev/fixtures/read-mode-fixture-server.js`（windows-host で `node`・127.0.0.1:3190）と `ローカルの画面確認スクリプト`（playwright-core。共有の Playwright MCP のブラウザは別セッションが使っていることがあるので、`~/.npm/_npx/*/node_modules` の playwright-core を直に使った）。ヘッドレス Chromium では、映像（ストリーム）が元々出ず、外部アプリを開く確認が出ると以降の入力が止まる（試験環境の都合）。
- 本人の windows-host の BLM（`%LocalAppData%\BOOTH Library Manager`・データ `%AppData%\pm.booth.library-manager\data.db`）は読み取りだけ。窓は最大化→小さくして画面の左上に置いたまま、本人のブラウザに BOOTH の購入一覧のタブが 2 つ増えている（本人は「そのままでよい」）。Windows の画面操作ツール の座標は、見えた位置を 1.5 で割った値で当たり、画面の下の端は当たらない（窓を小さくして上へ寄せる）。
- windows-host は夜間試験（kite-rebuild）が動いている間は重い。WSL（旧 Redis）は Stopped。
- `scripts/check-no-tool-names.mjs` は前から落ちている（`unity-editor/UnibridgeShapeChangerRender.cs` の NDMF 2 か所・`evals/run.mjs` 1 か所）。

## 段階の残り（本人の指示があれば）

- ライブラリ: 更新の印（見送り。理由は decisions.md 12-01 夜。要るなら BLM の `notifications` の読み取りだけ）・フォルダ／リスト・BLM のリストの扱い。`p:<id>` で品ごとを出さない件は済み。
- 読むモード: `blob:` のダウンロード・hover 以外の細かい操作・差分の流し込み（rrweb 型）。
- 本人が画面で見る予定のまま残っているもの（古い確認事項）: 右上の状態の点の動き・UI の動きの速さの好み・Claude パネルの自動の引き継ぎの区切りの出し方・Inspector の値の戻りの直し（d6e0655）・11-19 の直し（Preview の滑らかさ・ブラウザのスクロール・Web Push）。詳しくは decisions.md の各日付。
