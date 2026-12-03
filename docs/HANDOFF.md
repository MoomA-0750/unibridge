# 引き継ぎ（今の状態。2026-11-25 に書き直し）

経過の日誌ではなく「今の状態」。経緯・決めたこと・試して駄目だったことは `docs/decisions.md`（日付順）、仕様の正本は `SPEC.md`、計画は `docs/plans/`（`booth-library.md`・`windows-app.md`）。

## 目的

unibridge＝Unity エディター（VRChat のアバター・ワールド）を Web から操作する試作。サーバー（tofu の Windows）で Unity・Chromium を動かし、スマホ・別 PC のブラウザから使う。**リポジトリは友人のためにいずれパブリックにする予定**（本人の方針。非公開版は作らず、本人が使うのも公開版そのもの）。

## 今の状態（ブランチ `feat/editor-tool-integration`）

- **origin へ push 済み（この更新の commit まで。11-25 は本人が push・反映・実機操作を自律的にと指示）**。作業ツリーはきれい。**tofu の本番は 5a32ad1 相当（連携・ダイアログの直し・アイコンフォントの直しまで反映済み）**。
- 「BLM で DL」はサーバーが落とす形（b457e34）。連携を有効にした品は BLM が正本（本人の方針 11-25・decisions.md）。**tofu の本番（`C:\Users\MoomA\ub-app\install\unibridge.exe`、画面 3000・backend 3001・Redis 6391）は 5a32ad1 相当（連携・ダイアログの直し・アイコンフォントの直しまで反映済み）**。
- 本番の戻し方: `install\unibridge.exe --quit` → install の `packages`・`frontend`・`unity-editor`・`tool-data` を消し、`ub-app\install-prev-20261123-lib`（直前の版）から戻す → `ub-app\start-app.ps1`。その前の版は `-lib2`。

### ライブラリ（BOOTH の買った物の管理。公開版の線引きで作った）— 反映済み

- Web の「ライブラリ」パネル。品の入口は 3 つ: (1) **BLM の同期**（読み取り専用。`booth/blm-reader.ts`・`library/blm-sync.json`。起動時 1 回＋「BLM と同期」。BLM の DB はコピーして `node:sqlite` で読み、BLM のデータには書かない・動かさない。確かめは前後の sha256）(2) **本人が貼った URL／ID**（`booth/item-meta.ts`。公開の `items/<id>.json` を Cookie なし・直列・2 秒以上の間隔・20 件ずつ・30 日キャッシュ。貼った ID は全部「待ち」で、「次の 20 件を取る」を本人が押して進める）(3) **過去の控え**（`snapshot.json`・`links.json`・`installs.json`。読み取り専用。「待ちに足す」で品の ID を待ちに入れる）。
- BLM のフォルダ（`blm:b<品 id>/…`）は読み取り専用の外の置き場として、取り込み・中身の表示・品ごとの整理に使える（実機で ub-world-test に取り込めた）。品ごとの整理（段階 2a）: Files パネルの「見る場所」が今のプロジェクトのとき「フォルダ／品ごと」。包みの GUID と .meta の GUID を突き合わせる（読むだけ）。
- **BOOTH の Cookie 系は削除済み**（購入一覧の読み取り・直に落とす・`booth_library`／`booth_download`）。`booth_search`・`booth_item` は本人が残すと決めた（Cookie なし）。
- 公開版の線引き（本人の方針）: 入れない＝ログイン／Cookie の保管・購入履歴の巡回・DL の自動化・情報の外部送信・購入履歴から ID を拾う手段。入れてよい＝本人が渡した ID の商品情報・DL 済みファイルの整理・BLM の読み取り専用の参照・BLM を開いて本人が押す導線。根拠と BOOTH への問い合わせ案は **Vault の `Human/Projects/Unibridge/booth-公開前の確認メモ.md`**（問い合わせは公開直前に本人がまとめて行う。こちらから送らない。メモへの追記 6〜10 は Vault に commit・push 済み）。
- 併用の原則（BLM は任意・書かない・横取りしない・二重に落とさない・品の鍵は BOOTH の品 id）は `docs/plans/booth-library.md` の「BLM との併用の原則」。

### ブラウザパネルの「読むモード」— 操作の転送まで反映済み

- 「読む」ボタンで、映像の代わりに**読み込み後のページを静的なコピーにして、クライアントの sandbox iframe で描く**（`browser/readable.ts`・`BrowserReadView.tsx`）。MHTML → CSS インライン・画像／フォントは内容の印（`ub-res://`）でサーバーが配る（`resource-store.ts`・`GET /api/browser/res/:id`）・スクリプト除去・CSP。フォントは MHTML に入らないので、ページが読んだ公開 URL だけをサーバーから取る。
- **操作の転送**: 要素の安定な印 `data-ubn` で、画面の操作（押下・hover・文字入力・キー・フォーカス・スクロール・チェック・フォーム送信＝POST／ログイン）をサーバーのページの同じ要素へ送り、結果は**差分で直して**反映（`lib/dom-morph.ts`。入力値・フォーカス・スクロールが飛ばない）。ページの変化は MutationObserver の `domSeq`。パネルの幅もサーバーへ伝える。
- 反映済み: ファイルのリンク・JS・`data:` のダウンロードは落ちる。押した直後 20 秒はダウンロード一覧を 1 秒ごとに更新。「BLM で DL」の deeplink は、端末へ渡さず、サーバーが処理する（連携の設定による。SPEC.md）。
- 動かないもの: ファイルの選択・ドラッグ・右クリック・動画／canvas／WebGL・`blob:` のダウンロード（サーバーのブラウザが知らせを出さない）・反応までの約 1 秒の遅れ。足りなければ全面の DOM 差分の流し込み（rrweb 型）を検討（decisions.md 11-24）。
- 確かめ: `dev/checks/browser-readable.check.mts`・`browser-readable-events.check.mts`・`read-morph.check.mjs`（本物の Chromium）と、tofu の試験用の口でのパネル操作（`dev/tofu/`、下）。

### Windows アプリ（WinUI 3 の常駐アプリ）— フェーズ 1〜4 済み

- 計画と結果: `docs/plans/windows-app.md`（末尾にフェーズごとの結果と注意）。`app/`（WinUI 3）は **tofu でしか組めない**（`scp app/* tofu:C:/Users/MoomA/ub-app/app-src/` → `dotnet build -c Release -p:Platform=x64`）。tofu は既にこのアプリだけで動いている（旧 ub-test-dev は無効。移行の戻し方は decisions.md 11-23「tofu を旧環境から…」）。
- 残り: **フェーズ 5（Inno Setup・自動起動・self-contained publish・appshelf）**。未確認: 設定の窓の winget・クローン・pull・ダウンロード削除・口を変えた再起動、仕事中の確認ダイアログ、Unity を起こす仕事・Claude パネルの返答・Web Push が移行後に動くか。

## BLM との連携・読むモードの詰め（11-25。本人の指示: 反映・push・実機操作（デスクトップ・ブラウザ・BOOTH のログイン済み画面）は確認なしで自律的に。止まらないことを最優先）

- 「BLM に任せる」設定（`POST /api/booth/library/blm/delegate`・tofu は ON）: 「BLM で DL」の 302 をサーバーの OS で開き BLM に落とさせる。ダウンロード一覧に品の名前・落とした量・総量（`probeBoothFile` で先に調べる）を出し、完了で BLM を同期、ライブラリのパネルは同期を 2 秒おきに見て自動で読み直す。**反映済みは 9065262 まで**。完了の検知: 新しい品は BLM の DB の登録の更新で約 2 秒、登録済みの品への足し落としは「総量に届いて 3 秒」（DB の更新が無いため。9065262 で足した分は実機で未確認）。経過はバックエンドのログ（`/api/logs`、`[BLM]` の行）に出る。
- 読むモードのフォント: ページの font-family の一覧に `UBMurecho` を総称の前へ挟み（`withFontFallback`）、画面側が Next の Murecho の @font-face を `UBMurecho` の名前で iframe へ渡す（`BrowserReadView.tsx` の `uiFontStyle`）。tofu へ反映済み・**実機の見た目は未確認**。

### 11-25 の結果と残り

- **完了検知は実機で確認済み**（decisions.md 11-25）: 登録済みの品の足し落としで、最後の増加から 3 秒で完了・誤判定なし。
- **連携（手順 2・3）は実機で通った**: `booth/blm-writer.ts`・`blm-integrate.ts`・`/api/booth/library/blm/integrate`。tofu の本物で 8997892（Sharp Edge）を引き渡し、DB の控え（tofu の `~/.unibridge/library/blm-backups/blm-db-2026-11-24T16-23-48-229Z`）・ファイル移動・BLM の再起動と検索・詳細表示まで確認（BLM は私が止めて開き直した。今は動いている）。ライブラリの品の展開に「BLM へ引き渡す」ボタン（確認つき）。**未確認**: 画面のボタンを実機で押す・BLM の更新の知らせ（variations の order_id を書かないため出ない可能性）・BLM のファイル一覧（品の窓の中）の見え方。引き渡した後、ライブラリの一覧に同じ品の行が 2 つ出ることがある（zip の元の記録と BLM のファイル。`fileStates` の重複表示。要整理）。
- **読むモード(a)** 解決（実機で確認）: 本当の原因は「BLM で DL」後に BOOTH の confirm ダイアログが出てページが止まることで、自動で閉じるようにした（decisions.md 11-25）。画面側の取り直しの取りこぼしも直した（c4fdfa0）。(b) 遅さ: サーバー側の取得は約 0.3 秒、BOOTH のライブラリのページで配置の崩れは見えなかった。広く見るなら別のページで再確認。

### 残り（上から。本人の許可は不要）

1. 読むモードの (c) アイコンフォントの欠けは直した（decisions.md 11-25）。ほかのページ（商品一覧など）でも見て、まだ崩れがあれば直す。tofu の frontend 3000 は `ssh -f -N -L 3300:127.0.0.1:3000 tofu` で手元の 3300 へ。
2. 画面の「BLM へ引き渡す」ボタンの実機確認（重複行の整理は済み。BLM を止めるので、引き渡した後は BLM を開き直す）。
3. 本人の確認事項（下）。

## 11-25 の後片付けメモ

- tofu の BLM は私が止めて開き直した（今は動いている）。試験で落ちた直の 80MB の psd は消した。ただし BLM 経由で b6667755（Chibi_DressUpTool 7.6MB）が BLM に落ちた（試験の副作用。BLM のフォルダなのでそのまま）。
- 連携の DB の控えは tofu の `~/.unibridge/library/blm-backups/`。

## 11-30 夜の実機確認の巡回（結果）

- 通った: A2UI 試作 `/a2ui-trial`（general-console＝この Linux 機の dev server・Playwright で、チェック／スライダー／文字／送信・許可外の拒否まで）。tofu 本番の画面が開き Unity が起動・停止できた。
- 追記: メモリが空いたあと、tofu 本番のライブラリのパネル（BLM 同期の表示・品の展開・「BLM へ引き渡す」ボタンの表示）を Linux の Playwright で確認済み。ボタンは押していない。
- 残り（12-01 更新）: 確認一覧は 11-19 の a6a1c615（Preview・スクロール・Scene・Web Push。Web Push は実機の通知が要る）と「公開は別リポジトリ」の記録だけ。BLM 引き渡しは押して確認済み・日本語表示も確認済み・Inspector は RefreshInspectors の仕組みを確認済み（窓での見え方は未確認）。未確認: 仕事中の確認ダイアログ・BLM の更新通知。詳細は decisions.md 12-01。
- 追記（12-01・本人了承の to-fu 実機確認）: WinUI 3 アプリの「ダウンロードの削除」は本番版で確認が出ず消せなかったので ConfirmWindow に直した（b7df000）。**12-01 に本番へ反映済み**（unibridge.dll・.pdb・resources.pri だけ入れ替え。戻し方: `--quit` → `ub-app\install-prev-20261201-app` の 3 ファイルを install へ戻す → `start-app.ps1`。本番で確認の窓が出て削除できることを実画面で確認）。クローン・git pull・口の保存と再起動の帯は試験用の口で通った。試験用の残り物は 12-01 に本人の了承で消した。詳細は decisions.md 12-01。
- 機械: mac-computer は家の常時 Mac、cramshell は持ち歩きの MacBook、cramgent はその中の omarchy。確かめたときは機械名を書く。

- 12-01 夜: 読むモードの商品一覧（BOOTH browse）は崩れなし（確認済み）。winget 導入ボタンは tofu の実画面で動いた（vrc-get が 1.9.2→1.9.3 になった以外は元どおり・後片付け済み。詳細は decisions.md 12-01 夜）。BLM の更新通知は本物の更新が無く未確認。

## 12-02〜03 読むモードの拡充（ブランチ feat/a2ui-trial。push・tofu 反映はまだ。最新 990f6a7）

本人の依頼: (1) 読むモードを拡充し、速さを詰め、読み直しを適切にし、既定のモードにする（映像へ戻す手段は残す）(2) 字体を UI と同じ Murecho に (3) ブラウザパネルを複数出して別々のページを読む。仕様は SPEC.md「ブラウザパネルの『読むモード』」、経緯は decisions.md 12-02。

### できたこと（各 commit に SPEC の更新と試験つき）
- 字体: 原因 2 つ（url を CSS の場所で解いていなかった・端末の字体より後ろに挟んでいた）を直した。ページのウェブフォントの直後、端末の字体の前に `UBMurecho`（等幅は `UBCode`＝Source Code Pro）を挟む。
- 既定を読むモードに（`ub.browser.read.<タブ>` が `0` のパネルだけ映像）。
- 速さ（設計役の案を採用）: 下までなぞる prep をやめ、未読の画像は URL の印（`ub-res://u…`、`Network.loadNetworkResource`）で後から配る／DOMContentLoaded・pushState・bfcache で loadSeq を進める（`docSeq` で同じ文書か判断）／`/state` は長いポーリング／同じ依頼の合流／中身の印で「同じなら送らない」／フォントを URL で覚える／画面側のキャッシュ（`lib/read-cache.ts`。戻るで先に出す・位置を戻す）。
- 実測（手元・画面で URL を入れてから出るまで。前→後）: HN 0.94→0.64s、Wikipedia 5.2→0.8〜1.3s、BOOTH 品 9.3→1.6〜5s（回線で揺れる）、MDN 11.9→1.8〜2.8s、戻る 4.4→0.12s。画像の欠け 0。
- 読み直し: 「自動で更新」入／切（切ると「ページが変わりました」→「更新する」）・backend の起動し直しで各パネルが最後のページを開き直す・帯の古い説明を外した。
- 機能: 埋め込みの枠（iframe）の中身を入れ子の静的なコピーで出す・canvas／video を今の絵で出す・Ctrl／⌘／Shift／中ボタンのリンクを新しいブラウザのパネルで開く・文字の大きさ（A−／A＋。**画面での確認はまだ・SPEC は仮**）。
- (3) は前からできていた（パネルごとに別のタブ・設定・URL、レイアウトの復元でも戻る）。

### 残り（次のセッション。この順）
1. 文字の大きさを画面で確かめる（Playwright でパネルの A＋ を押し、横にはみ出さない・差分の後も倍率が残る・スクロールの送り先がずれないか）。良ければ SPEC を確定に。
2. ファイルの選択（`input[type=file]`。画面で選んだファイルを backend へ上げ、`DOM.setFileInputFiles` で入れる）を足すか決めて進める（足りない機能の残り: ドラッグ・右クリック・動画の再生・`blob:` のダウンロード）。
3. 前後の実測を 3 回ずつ取り直して decisions.md に表で残す（`dev/bench/read-mode-e2e.mjs`・`read-mode-server.mjs`）。BOOTH の残り（capture 約 1.2s）は MHTML をやめる自前の写し（設計役の手順 9）を測ってから決める。
4. 画面のスクショを screen-auditor に、差分（`git diff 32b1c40..HEAD -- packages`）と目的を change-reviewer に渡す（push の前）。指摘を直す。
5. push と tofu への反映（`scripts/deploy-tofu-lib.sh`。反映の前に `/api/tasks` と Claude の返答中でないことを確かめる）。tofu の実機で BOOTH・読むモードの見た目を確認。

### 試験の動かし方（手元 general-console）
- backend: `cd packages/backend && npx tsx watch src/index.ts`（3001）、画面: `cd packages/frontend && npx next dev -p 3107`、試験のページ: `node dev/tofu/read-mode-fixture-server.js`（127.0.0.1:3190。`/clock`・`/canvas` あり）。長く使うなら `setsid nohup … &` で切り離す。**このセッションで立てたものは全部止めた**。
- 試験: `cd packages/backend && npx tsx ../../dev/checks/browser-readable.check.mts`・`node dev/checks/browser-multi-panel.e2e.mjs`（`RESTART=packages/backend/src/index.ts [NORELOAD=1]` で再起動の復元も）・`node dev/checks/browser-read-auto.e2e.mjs`。画面は `/project/batch-flow`（Unity は起きない）。
- 手元のサーバーの Chromium のプロファイル（`~/.unibridge`）は BOOTH にログイン済みの状態だった（以前から）。公開の品ページを 1 件開いただけで、ログイン・巡回・ダウンロードはしていない。

## 次のセッションが最初にやること

1. このファイルと `docs/decisions.md` の末尾（11-24）を読む。`git status`・`git log origin/feat/editor-tool-integration..HEAD` で未 push を確かめる。確認一覧（phase-board の check）の自分の項目を見て、本人の返事があれば従う。
2. 本人の判断を待つもの（下）は、本人の返事が来るまで進めない。反映・push・実機操作は本人が 11-25 に自律でよいと指示済み。
3. 反映は `scripts/deploy-tofu-lib.sh`（確認不要）。

## 本人の判断待ち（確認一覧にも載せてある）

- **公開は別リポジトリ。その時に整理する**（本人の方針 12-01。今のリポジトリの履歴は書き換えない・整理は今は進めない）。公開の時が来たら、新しいリポジトリへ持っていく中身を選ぶ（個人のパス・購入品の名前・Cookie を借りるコードは除く）。選ぶときの確認項目: (1) 全 commit の作者メールが個人の gmail（noreply に・履歴の作り直しと一緒に）(2) `docs/` に個人のパス（`C:\Users\MoomA\…`）・購入品の名前・試験の記録がある（作業メモは除く）(3) 履歴に、削除済みの Cookie を借りるコードが残る（そのまま出すか作り直すかを公開直前に決める）(4) commit メッセージの `Claude-Session:` のリンク。
- tofu のライブラリで「過去の一覧の控えに …件」→「待ちに足す」→「次の 20 件を取る」を本人が押す（本番にはまだ足していない）。

## 触ってはいけないもの・注意

- **push・本番の入れ替えは本人の指示があったときだけ**（権限の判定でも止まる）。本番の入れ替えは `scripts/deploy-tofu-lib.sh`（`scripts/package/tofu/` の build-lib.ps1・swap-lib.ps1 を tofu の `ub-app\` へ置いたものを使う。仕事中は swap が BLOCKED で止まる）。tofu で pwsh に渡す文字列に「ub-lib」「ub-fixture-server」を含めると、`lib-kill.ps1` が自分自身を止める。
- **試験用の口**（`C:\Users\MoomA\ub-lib`。src は clone、config はブラウザのプロファイルの写し＝**BOOTH のログインの Cookie を含むので tofu の外へ出さない**、**downloads は本物へのジャンクション**＝試験で落ちたファイルは本物の downloads に残るので、終わりに削除 API（`POST /api/browser/files/delete`）で消す）。起動: 手元から `ssh -L 3120:127.0.0.1:3120 -L 3121:127.0.0.1:3121 tofu 'pwsh -NoProfile -File C:\Users\MoomA\ub-lib\run.ps1'`（画面 http://localhost:3120・backend 3121。止めるのは `lib-kill.ps1`）。**今は止めてある**。clone の更新は `git fetch ..\lib.bundle <枝>; git reset --hard FETCH_HEAD`（bundle は `scp` で `ub-lib\lib.bundle` へ）。
- 読むモードの試験: `dev/tofu/read-mode-fixture-server.js`（tofu で `node`・127.0.0.1:3190）と `dev/tofu/read-mode-panel.mjs`（playwright-core。共有の Playwright MCP のブラウザは別セッションが使っていることがあるので、`~/.npm/_npx/*/node_modules` の playwright-core を直に使った）。ヘッドレス Chromium では、映像（ストリーム）が元々出ず、外部アプリを開く確認が出ると以降の入力が止まる（試験環境の都合）。
- 本人の tofu の BLM（`%LocalAppData%\BOOTH Library Manager`・データ `%AppData%\pm.booth.library-manager\data.db`）は読み取りだけ。窓は最大化→小さくして画面の左上に置いたまま、本人のブラウザに BOOTH の購入一覧のタブが 2 つ増えている（本人は「そのままでよい」）。to-fu-computer の座標は、見えた位置を 1.5 で割った値で当たり、画面の下の端は当たらない（窓を小さくして上へ寄せる）。
- tofu は夜間試験（kite-rebuild）が動いている間は重い。WSL（旧 Redis）は Stopped。
- `scripts/check-no-tool-names.mjs` は前から落ちている（`unity-editor/UnibridgeShapeChangerRender.cs` の NDMF 2 か所・`evals/run.mjs` 1 か所）。

## 段階の残り（本人の指示があれば）

- ライブラリ: 更新の印（見送り。理由は decisions.md 12-01 夜。要るなら BLM の `notifications` の読み取りだけ）・フォルダ／リスト・BLM のリストの扱い。`p:<id>` で品ごとを出さない件は済み。
- 読むモード: `blob:` のダウンロード・hover 以外の細かい操作・差分の流し込み（rrweb 型）。
- 本人が画面で見る予定のまま残っているもの（古い確認事項）: 右上の状態の点の動き・UI の動きの速さの好み・Claude パネルの自動の引き継ぎの区切りの出し方・Inspector の値の戻りの直し（d6e0655）・11-19 の直し（Preview の滑らかさ・ブラウザのスクロール・Web Push）。詳しくは decisions.md の各日付。
