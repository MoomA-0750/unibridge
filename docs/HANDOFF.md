# 引き継ぎ（今の状態）

## 目的

unibridge（Unity エディターを Web から操作する）の試作。仕様の正本は `SPEC.md`、経緯・決めたこと・試してやめたことは `docs/decisions.md`。

## ライブラリ（BOOTH で買った物の管理。BLM のように、2026-11-23 本人の依頼）— 段階1・段階2a を tofu の本番へ反映済み

- 計画・BLM の調べ・設計・仮決定: `docs/plans/booth-library.md`。仕様は `SPEC.md` の「14b」、経緯は decisions.md の 2026-11-23
- できたこと（commit 済み・**push していない**。本人の「仮決定のままで本番反映」で 15:37 に tofu の常駐アプリへ入れた）: Web の「ライブラリ」パネル（Panels・Window から。一覧・サムネイル・検索・タグ・メモ・ファイルごとの落とした状態・取り込んだプロジェクト・落とす・取り込む）。backend は `~/.unibridge/library/` の JSON（snapshot・user・links・installs）、`/api/booth/library/state|items/:key|download`、取り込みが成功したら installs に記録（jobs/worker.ts）。確かめ `dev/checks/booth-library.check.mts`
- tofu で確かめたこと（試験用の別の口。下）: 本物の一覧 295 品・1085 ファイルが 17 秒で控えに入る／直に落とす口で png 1 つ（1.18MB）が落ちて品と結ばれる（Node の fetch で BOOTH のリダイレクトを辿れた）／FREE28colors__.zip を ub-world-test に取り込むと「Dot Eye for Salt」に ub-world-test が付く（取り込み 92 秒）／既にあった downloads 13 件のうち 12 件が品に結ばれる（zip を消してフォルダだけの物が 9 件）／画面で本物の一覧と品の中身が出る
- 試験の副作用: 本物の downloads に `魔法の部屋＿Chiffon＿Princess_eye_texture_赤.png` が増えた。ub-world-test（git 無し）に FREE28colors の資産が入った
- tofu の試験用の置き場 `C:\Users\MoomA\ub-lib`（src は clone、config はブラウザのプロファイルの写し＝BOOTH の Cookie を含むので tofu の外へ出さない・要らなければ消す、downloads は本物へのジャンクション、run.ps1・kill.ps1）。止めてある。動かすときは手元から `ssh -L 3120:127.0.0.1:3120 -L 3121:127.0.0.1:3121 tofu 'pwsh -NoProfile -File C:\Users\MoomA\ub-lib\run.ps1'` → http://localhost:3120 。ssh を切っても子が残るので、終わったら `kill.ps1`
- 本番への反映（11-23 15:37）: `ub-lib\src`（この枝の a981cf9）から `stage-win.ps1` で `ub-app\stage-lib` に組み、`ub-app\swap-lib.ps1`（見える側のタスク ub-lib-swap で走らせ、終わったら消した）で `--quit` → install の packages・frontend・unity-editor・tool-data を入れ替え → start-app.ps1。前の版は `ub-app\install-prev-20261123-lib` に退避。**戻し方**: `install\unibridge.exe --quit` → install の 4 つを消して退避から戻す → `start-app.ps1`。反映後: /health ok・プロジェクト 8 件・画面 200・ライブラリ 295 品（読み直し 16 秒）。試験の記録（links.json・installs.json）は事実どおりなので本番の `~/.unibridge/library/` へ写した
- **段階2a（プロジェクトの中を品ごとに整理して見せる）できた・本番へ反映済み（11-23 16:03、d92e005）**: Files パネルの「見る場所」が今のプロジェクトのとき、見え方「フォルダ／品ごと」を切り替えられる。落としてある包み（zip の中も）の GUID と .meta の GUID を突き合わせ、品ごとに今のパスで並べる。**読むだけでファイルは動かさない**。設計・理由は decisions.md の 11-23、仕様は SPEC 14b、確かめは `dev/checks/library-scan.check.mts`。backend は `booth/library-scan.ts`・`projects/guid-index.ts`、画面は `ProjectByItemView.tsx`（panels.tsx の ExplorerDockPanel）。受け口 `POST|GET /api/booth/library/scan`・`GET .../scan/group`。取り込み成功のあとにも裏で走る（worker.ts）。結果は `~/.unibridge/cache/library-scan/`・包みの索引は `cache/library-index/`（捨てても作り直せる。installs.json には書かない）
- tofu で測ったこと（本物の 8 プロジェクト・downloads の 12 包み）: 走査は 1.2〜4 秒（初回は包みの索引づくりで salt-avatar 14 秒）。差分の走査は要らなかった。salt-avatar は 7 組（6 品＋品に結べないファイル 1）、ub-world-test は既知の正解の FREE28colors の 1 品だけ。画面で品名・サムネイル・展開・アセットを押して「フォルダ」へ飛んで光る・スマホ幅を確かめた
- 11-23 19:03 に「その他」を外した版（bed030b）へ再反映済み（/health ok・プロジェクト 8・画面 200）。退避は `ub-app\install-prev-20261123-lib2`（その前の版 d92e005 ではなく、段階1の版。直前の d92e005 は `install-prev-20261123-lib`）。以下は最初の反映の記録
- 本番への反映（11-23 16:03）: 前回と同じ手順（bundle を `ub-lib\lib.bundle` へ → タスク ub-lib-build で `build-lib.ps1`（`ub-app\stage-lib` に組む）→ タスク ub-lib-swap で `swap-lib.ps1`、終わったらタスクは消した）。前の版（段階1）は `ub-app\install-prev-20261123-lib`、その前は `...-lib1`。戻し方は上と同じ（`--quit` → install の 4 つを消して退避から戻す → start-app.ps1）。反映後: /health ok・プロジェクト 8・ライブラリ 295 品・画面 200・本番で ub-world-test の走査が通った。tofu の試験用の口（ub-lib）は止めてある。**push していない**（この枝にライブラリの 8 commit がある）
- 仮決定は本人が 11-23 に了承（置き場・50%・取り込み後の自動走査はそのまま、**「その他」は出さない**に変えた）
- **段階3（BLM のボタン・BOOTH のカテゴリとタグ。本人の依頼 11-23）: 設計案まで済み・実装は本人の決定待ち**。調べた事実・推す案・退けた案は `docs/plans/booth-library.md` の末尾「段階3」。決めてもらう点は確認一覧（BLM 連携）。**11-23 本人の指摘「クローラーでの収集は禁止事項。DL まで unibridge がやるのは当たらないか」を受け、規約の全文調査の結果が出るまで、ダウンロードの自動化は入れず、設計も「情報の表示＋本人が 1 件ずつ押す導線」だけを前提にした**（計画の「前提の改め」。品の情報の巡回取得と deeplink の代行は取り下げ・保留）
- **11-23 本人の方針: リポジトリを友人のためにパブリックにする予定 → 段階3 は公開版の前提**（ログイン・Cookie の保管・購入履歴の巡回・DL の自動化・情報の外部送信・購入履歴から ID を拾う手段は本体に入れない。入れてよいのは、本人が渡した URL／ID の商品情報の取得・DL 済みファイルの整理・BLM のデータの読み取り専用の参照・BLM を開いて本人が押す導線）。設計は計画の「段階3 の設計（公開版の前提）」。根拠・問い合わせの案は Vault の `Human/Projects/Unibridge/booth-公開前の確認メモ.md`（BOOTH への問い合わせは公開直前に本人がまとめて行う。こちらからは送らない。問い合わせたい点はそのメモへ追記）。**方針（本人の決定 11-23）: 非公開版は基本作らず、本人が使うのも公開版そのもの。手元だけの機能分岐・非公開ブランチ・環境変数の裏の個人用機能を前提にした設計・実装はしない**（decisions.md の 11-23）。今のライブラリ段階1 の Cookie 系（購入済み一覧の読み取り・直に落とす・booth_library/booth_download など）は個人用に分けず削除する。ただし代わりの入口（3a 本人が渡した ID の商品情報・3b BLM のデータの参照）を作ってから削除し、tofu を入れ替える（それまで本番は今のまま）。公開時の履歴の扱い（そのまま出すか作り直すか）は公開直前に本人が決める。実装はまだ始めていない（3a から。次の判断は確認一覧）。**11-23 本人の方針追加: BLM はオプション（無くても unibridge 単体で同等に動く。BLM は Windows のみ）・連携はデータの同期（読み取り専用）くらいに絞る・BLM を操作する／ダウンロードを呼ぶ導線は必須にしない。tofu の BLM の実物を読み取りだけで調べた（計画の「BLM の実物の調べ」）: DB は `%AppData%\pm.booth.library-manager\data.db`（journal_mode=delete、コピーして読む）、DL ファイルは `item_directory_path` の下の `b<品 id>\`。DB が持つのは BLM 経由でダウンロードした品だけ（品名・店・カテゴリ・BOOTH タグ・サムネイル・説明・variation・リスト）で、未 DL の購入済み品・ファイル一覧・downloadable id は無い。ログイン情報は DB に無い**
- 11-23 本人の方針: **unibridge と BLM は競合せず併用できるようにする**（BLM のユーザーがいる）。原則は計画の「BLM との併用の原則」（BLM のデータに書かない・動かさない／deeplink やスキームを横取りしない／BLM の保存先を読み取り専用で参照し二重に落とさない／BLM が無くても動く／品の鍵は BOOTH の品 id で 1 つにまとめる／BLM のタグは一方向で読むだけ）
- **段階3a・3c できた・tofu の本番へ反映済み（11-23 20:03、c0c8896。/health ok・プロジェクト 8・ライブラリ 295 品・画面 200・新しい受け口が応答）。退避は `ub-app\install-prev-20261123-lib`（直前の bed030b）と `-lib2`（その前の d92e005）。戻し方は上と同じ。push していない（本人の指示待ち）**: 品を URL・番号で足して BOOTH の公開情報（名前・カテゴリ・タグ）を取る（`booth/item-meta.ts`・`library/booth-meta.json`・受け口 `POST /api/booth/library/items|meta`・`DELETE .../added/:id`、確かめ `dev/checks/booth-meta.check.mts`）・カテゴリと BOOTH タグの絞り込み・「BOOTH で開く」は自分のブラウザのリンク。仕様は SPEC 14b、理由は decisions.md。次は **3b（BLM の同期。本人了承済みの方針は上）→ 3d（段階1 の Cookie 系の削除・tofu の入れ替え）**。3b は `node:sqlite` で DB のコピーを読み取り専用で・`b<品 id>` を外の置き場として読み取り専用で許可（今の取り込みは downloads の外を断る）・同期は押したときと起動時に 1 回・BLM で足した／消したタグ（`overwritten_*`）も反映・BLM のデータは書かない（前後の sha256 で確かめる）
- **3d は tofu の本番へ反映済み（11-23 夜、bfd3e4c。/health ok・旧 `GET /library` 404・過去の控え 295 件が「待ちに足す」の対象・BLM 2 品・画面 200）、unibridge の 30 commit を origin へ push 済み（387583a。本人の直接の指示・点検済み）。退避は `ub-app\install-prev-20261123-lib`（直前の 60de26d）と `-lib2`**
- **3d できた（11-23 夜。本人の了承済み）: BOOTH の Cookie 系を削除**（購入一覧の読み取り `boothLibrary*`・直に落とす `downloadLibraryFile`・`browserSession.cookiesFor`/`downloadDirect`・MCP の `booth_library`/`booth_download`・画面の「BOOTH から読み直す」「ブラウザでログイン」「落とす」・文言・SKILL）。**非公開版は作らない（本人の方針）ので個人用にも残していない**。代わりの入口: 本人が貼った ID は何件でも「待ち」で受け、`POST /library/meta/next`（「次の 20 件を取る」）で 20 件ずつ取る・過去の控え（`snapshot.json`・`links.json`・`installs.json`）は読み取り専用で残し `POST /library/legacy`（「待ちに足す」。1 回きり）で品 ID を待ちに足せる。残した BOOTH 系: `booth_search`・`booth_item`（Cookie なし。11-24 に本人が「問題なければ残したい」と判断して残す。公開前の問い合わせで確かめる）・ブラウザパネル（本人が使う汎用のブラウザ。`fetchDownload` は本人が押したダウンロードの代行）。tofu の試験用の口で、過去の控え 293 品を待ちに足して 20 件を取った（13 品が取れ 7 品は BOOTH に見つからず gone。本番の `~/.unibridge` にはまだ足していない＝本人が押す）。確かめ `dev/checks/booth-meta.check.mts`・`booth-library.check.mts`ほか。仕様は SPEC 14b
- **段階3b できた・tofu の本番へ反映済み（11-23 20:23、60de26d。/health ok・プロジェクト 8・画面 200・本番の起動時の同期で BLM の 2 品を読めた・本番反映後も BLM のデータの指紋は変わらず）。退避は `ub-app\install-prev-20261123-lib`（直前の c0c8896）と `-lib2`（その前の bed030b）。push していない**（本人の了承済み）: BLM の読み取り専用の同期（`booth/blm-reader.ts`・`library/blm-sync.json`・`/api/booth/library/blm`・`blm/sync`・`blm/allow`、起動時 1 回＋ボタン）・BLM だけの品も一覧に出る・BLM のフォルダ（`blm:b<品 id>/…`）を読み取り専用の外の置き場として取り込み・中身の表示・走査に使う。**tofu の本物の BLM で、前後の指紋（DB と全ファイルの sha256・更新時刻）が変わらないことを確かめた**。BLM のフォルダからの実際の取り込みは、本人の了承で試験用プロジェクト ub-world-test に対して実機で確かめた（取り込みの記録が `blm:…` で付き、一時の写しは消え、BLM のデータの指紋は変わらず）。確かめ `dev/checks/blm-sync.check.mts`。仕様は SPEC 14b、理由は decisions.md。
- **公開前の整理（公開リポジトリにする前に必ず。11-23 の push 前の点検で出た分）**: (1) 全 commit の作者メールが個人の gmail（noreply に変える・履歴の作り直しと一緒に）(2) `docs/HANDOFF.md`・`decisions.md`・`plans/` に tofu の個人のパス（`C:\Users\MoomA\…`）・購入品の名前（FREE28colors など）・試験の記録がある（公開用の README・仕様だけにするか、作業メモは除く）(3) 履歴に Cookie を借りるコード（削除済み。履歴をそのまま出すか作り直すかは公開直前に本人が決める）(4) commit メッセージの `Claude-Session:` のリンク。11-23 の点検では、認証情報・Cookie の値・秘密鍵・内部 IP・Tailscale のホスト名・データファイルは commit に入っていなかった。リポジトリは今 PRIVATE
- **ブラウザパネルの「読むモード」できた（11-24 夜間。本人の了承済み: 推奨案を先に・足りなければ DOM の差分を流す案も）。tofu の本番へ反映済み（11-24、本人の直接の指示。本人の試用で出た 3 件（下部の画像・遷移後のスクロール位置・映像のホイール）の直しと、メニューの開閉（押下の転送・表示幅）も反映済み（a4a5f63 まで）。/health ok・プロジェクト 8・画面 200・`/state` に loadSeq・domSeq・`POST /readable` が応答。退避は `ub-app\install-prev-20261123-lib`＝直前の bfd3e4c と `-lib2`）。未 push（本人の指示待ち）**: 「読む」ボタンで、読み込み後のページを静的なコピーにして sandbox の iframe で描く（`browser/readable.ts`・`BrowserReadView.tsx`・`POST /api/browser/readable`）。フォントは公開 URL から補い、画像・フォントは内容の印でサーバーが配る（埋め込まない・近づいた画像だけブラウザが読む）、取る前にページを下までなぞって遅延読み込みの画像を読み込ませる、画面（コピー）で起きた操作（押下・hover・文字入力・キー・フォーカス・スクロール・チェック・フォームの送信＝POST／ログイン）をサーバーのページの同じ要素へ送り、結果は差分で直して反映する（`data-ubn`・`POST /readable/events`・`lib/dom-morph.ts`。11-24 に追加。**tofu の本番へ反映済み（本人の指示。退避は `ub-app\install-prev-20261123-lib`＝直前の a4a5f63 系）・未 push**）・パネルの幅をサーバーへ伝える、BLM の deeplink（`booth-library-manager://`）はサーバーで捕まえて画面の端末の BLM で開く（`openLink`。11-24、未反映）・`data:` のダウンロード、ページの中の変化は `domSeq`（MutationObserver）で取り直す。仕様は SPEC「ブラウザパネルの読むモード」、理由・退けた案は decisions.md の 11-24、確かめ `dev/checks/browser-readable.check.mts`。tofu の試験用の口（ub-lib）で Wikipedia・BOOTH・MDN・GitHub・HN と、パネル上の操作（リンク・自動の取り直し）を確かめた。**足りなかったら次は rrweb 型の DOM の差分**。映像に戻す処理は試験環境の都合で未確認
- 次にやること: 本人が画面を触る・段階2・3 の残り（BLM の更新の知らせの反映・フォルダ／リスト・更新の印）・段階2の残り: 更新の印（snapshot.prev との差・包みの MD5 比べ）・フォルダ／リスト・Claude の booth_download を新しい口へ・booth_library に導入先とタグ・ほかのプロジェクト（`p:<id>`）の見る場所では品ごとを出さない
- 注意: Import のボタンは開いているプロジェクトへ取り込む（管理画面でプロジェクトを開いていないと押せない。理由はボタンの title だけ）

## いま進めていること: Windows 版をアプリとして入れる（2026-11-22、本人の依頼）

- 依頼: (1) インストーラーで入れる (2) 起動すると redis とサーバーの設定ができる (3) 通知領域に常駐する。組めたら appshelf に載せる（appshelf の README「載せ方」）
- 計画・選ぶ点 A〜G・本人の決定（E は入れ直すだけ）: `docs/plans/windows-app.md`。**フェーズ1の結果と後のフェーズへの注意は同じ文書の末尾**
- フェーズ1（済み、11-22）: 同梱の Node 26.7.0・Redis 7.2.16（redis-windows の msys2 ビルド）で、tofu の別の口（redis 6390・backend 3101・画面 3100、データ `C:\Users\MoomA\ub-app\data`）に起こして、画面・API・koffi・BullMQ（60 秒の長い仕事）・Unity（batch・GUI の見えないデスクトップ）・Claude パネルの MCP が通ると確かめた。組み方は `scripts/package/stage-win.ps1`、起動・停止は `try-start.ps1`・`try-stop.ps1`。つまずきと直しは decisions.md の 2026-11-22
- 後のフェーズへ効く点: Redis の引数は Cygwin の形（`/cygdrive/c/...`）／画面の `/api/*` の中継先は組むときに焼き込まれる（backend の口を決め打ちにするか起動時に書き換える）／node_modules は hoisted のリンク無しの木／backend は `node dist/index.js` で動く（`.js` の import を直した）
- フェーズ2（済み、11-22）: backend に `/api/lifecycle/can-stop`・`prepare-stop`・`stop`。127.0.0.1 の直の呼び出しだけ（画面の中継・別ページは 403）、仕事中は 409、force で通す。止めるとき Unity の常駐を保存して閉じてから終わる。結果とフェーズ3への注意は計画の末尾、理由は decisions.md。確かめ `dev/checks/lifecycle.check.mts`。未確認: Unity を実際に閉じる経路・中継から呼んで 403 になること
- フェーズ3（済み、11-22。11-23 に WinUI 3 の `app/` へ作り直し。詳しくは計画の「WinUI 3 への作り直し」）: 旧 `tray/`（.NET 9 WinForms）。子の監督・起こし直し・Job Object・メニュー・`--quit/--restart [--force]`（名前付きパイプ）。tofu の別の口で、起動・起こし直し・Job Object（トレイを落とすと全部消える）・`--quit`・`--restart`・画面の中継から lifecycle が 403 を確かめた。結果と注意は計画の末尾。メニュー（5項目・状態の下の子の状態・再起動）は 11-23 に tofu の画面で確かめた。未確認は仕事中の確認ダイアログ。試験は `scripts/package/try-tray.ps1`
- フェーズ4（設定の窓・config.json）は 11-23 の WinUI 3 の作り直しで実装済み（セットアップ・プロジェクト・ダウンロード・一般）。押して確かめていないもの: winget の導入・クローン・pull・ダウンロード削除・口を変えた再起動
- 設定の窓の直し（11-23、本人の依頼）: タイトルバー除去・右はみ出し・状態の実態表示（管理外の口の検出とサーバーの実際の置き場）・Tailscale serve のページ。詳しくは計画の末尾。tofu の `ub-app\app-out2` が新しい版（旧 `app-out` の pid 30552 は既定の口で動いたまま・触っていない）
- 11-23 続き: アプリは「入れ方の一つ」（本体の設定は環境変数）、先に立っている Redis・サーバー・画面は使う（auto／決めた Redis だけ）、メニューの右はみ出しを直した。tofu で偽のサーバー（3201）と 6379 の Redis を先に立てて、使う・終了しても残ることを確かめた
- 次にやること: フェーズ5（Inno Setup・自動起動・self-contained の publish・appshelf）。`app/` は tofu でしか組めない（`dotnet build -c Release -p:Platform=x64`、組む前に `scp app/* tofu:C:/Users/MoomA/ub-app/app-src/`）。未試験: ビルド中の負荷をかけた BullMQ の長い仕事、15 分近い実要求の中継、T4（Job Object）・T6（上書き更新）
- 11-23 の変更点（本人の依頼）: 常駐アプリを WinUI 3 の `app/`（`unibridge.exe`）に作り直した（Mica のメニュー・設定の窓・日英）。tofu の `ub-test-dev` の action を `-WindowStyle Hidden` に変えた（戻すなら Minimized。次のログオンから効く）。`tray/` は無い（履歴 229d11d）。`app/` を組むのは tofu だけ（`app-src` に scp → `dotnet build -c Release -p:Platform=x64 -o ...\app-out`）。見える側の画面の確かめは `scripts/package/try-app-ui.ps1`（`conhost.exe --headless powershell` で起こす）。確認一覧に「未確認の操作を tofu で押して確かめる」を載せた。フェーズ5（Inno Setup・self-contained publish・appshelf）は新しいセッションで
- tofu に残したもの: `C:\Users\MoomA\ub-app\`（src は組み立て用の clone、stage は組んだ木、data・data-tray は試験のデータ、dl は bundle と zip、app-src・app-out は WinUI アプリのソースと組んだ物）。止めてあり、今の 3000・3001 は触っていない。要らなければ消してよい（stage の中にリンクは無い）。kite-rebuild は取りまとめ役が止めてあった（再開は取りまとめ役）
- 注意: tofu は夜間試験（kite-rebuild、`systemctl --user status kite-rebuild-forever`）が動いている間は重い。使う前に状態を見る。tofu の WSL（Redis の置き場）は 11-22 に Stopped だった。push は本人に確かめてから（この枝は origin に未 push の commit がある）


## tofu を旧環境（ub-test-dev）から Windows アプリへ移した（2026-11-23 済み、本人の依頼）

- 結果: tofu は `C:\Users\MoomA\ub-app\install\unibridge.exe`（現在の HEAD から組んだ配る木＋WinUI 3 のアプリ、既定の口 3000・3001・Redis 6391）だけが動いている。旧サーバー（ub-test の tsx watch・next start）と旧 app-out は止まっている。確かめ: backend /health ok・プロジェクト 8 件（置き場 `C:\Users\MoomA\Documents\git-cloned`）・設定の置き場 `~/.unibridge`（既定）・画面の中継 8 件・https（tailscale serve の 443）200・lifecycle can-stop・Redis PING と BullMQ の列 36 キー（プロジェクトごとの stalled-check）・履歴の API が移したデータを返す。Unity を起こす仕事は試していない
- 退避（`C:\Users\MoomA\ub-backup-20261123`）: 旧 config を mirrors 以外コピー（4.3GB、Chromium の部品キャッシュ 3 ファイルだけ ACL でコピーできず＝作り直せる物）、旧 `.env`、ub-test-dev のタスク定義 XML、移行前の `~/.unibridge`、アプリの config.json。log は同じ所の backup.log・migrate.log
- 移したもの: 旧 `ub-test\config`（26GB。mirrors 21.9GB を含む）を `C:\Users\MoomA\.unibridge` に**改名で移動**（元の `.unibridge` は tool-data だけだったので `.unibridge.pre-migrate-20261123` に残した）。`%APPDATA%\unibridge\config.json` に ProjectsRoot、ユーザー環境変数 UNIBRIDGE_CACHE_SERVER=127.0.0.1:10080、自動起動（HKCU Run → install\unibridge.exe）を足した。ub-test-dev は無効化。Redis は旧が WSL（Stopped）で BullMQ の列だけ＝移す物なし（WSL の Redis は触っていない）
- 戻し方: アプリを `--quit` → `.unibridge` を `ub-test\config` へ改名で戻し、`.unibridge.pre-migrate-20261123` を `.unibridge` に戻す → `Enable-ScheduledTask ub-test-dev`（旧 .env の REDIS_HOST は WSL の IP で、WSL を起こす必要がある）→ HKCU Run の unibridge を消す
- つまずき: (1) ssh から起こした pwsh は ssh が閉じると一緒に消える（ビルドが tsc で止まった）→ 見える側のタスク（schtasks /it）で走らせる (2) タスクの環境では `$env:APPDATA` が空・あとから足したユーザー環境変数が見えない（起動は start-app.ps1 がレジストリから読んで渡す。ログオン時の Run は問題なし）(3) `Move-Item 元 先` は先が既存のフォルダだと中へ入れる（`.unibridge` が先にあって config がその中に入った。直して再確認済み）
- 11-23 続き: トレイのアイコンがエクスプローラーの作り直しで消えたままになる件を直した（通知窓を HWND_MESSAGE から普通の窓へ・10 秒ごとの付け直し。decisions.md 参照）。push 済み。窓が出せないときは `install\unibridge.exe --settings`
- 次にやること: フェーズ5（Inno Setup・自動起動・self-contained の publish・appshelf）。install の木は stage-win.ps1（画面の中継先は既定 3001）。未確認: Unity を起こす仕事（取り込み・アップロード）・Claude パネルの返答・Web Push が移行後に動くか（本人の画面で）
- 旧 `ub-app\app-out`・`app-out2`・`stage`・`data-tray*` などの試験の物は残してある（消してよい）

## 今どこまでできたか（2026-11-21 の時点）

- 11-21: dotfiles の型の設計の手順7（本人の依頼）。MCP の alwaysLoad はパネルの中だけ（`UNIBRIDGE_PERMISSION_UI=1` か `UNIBRIDGE_ALWAYS_LOAD=1`）。外には initialize の短い instructions と、外だけの遅延の道具 `get_guide`（topic なしで使い方、topic で skill の本文）。パネルの指示の正本は `packages/backend/assistant/guide.md`（`<!-- panel -->`・`<!-- outside -->` で分ける。claude.ts・MCP・bench が読む）。パネルの指示と tools/list は前と1字も同じ。確かめ: `dev/checks/assistant-guide.check.mts`。測り: unibridge で `claude -p` 36.4k → 29.4k、bench の full は前後 32,221、evals 69/72（前 34/36 と同じ項目が落ちる）。tofu に反映・push 済み（0a556ea・913e8b3）。dotfiles の `docs/notes/2026-11-21-after-apply-measure.md` に追記（dotfiles は commit だけ、push していない）
- `scripts/check-no-tool-names.mjs` は前から落ちている（`unity-editor/UnibridgeShapeChangerRender.cs` の NDMF 2 か所・`evals/run.mjs` 1 か所。手順7とは別）

- 11-20 夜: 本物の salt-avatar のパーカーの Shape Changer から UpperArm_OFF を外した（本人の判断。保存済み・操作履歴から戻せる）。パーカーを着た立ち姿の exposedHidden 45 → 0。歩く姿勢の左上腕の出っ張り 19 → 38 頂点（深さは同じ 7.8mm）。Elbow_OFF・LowerArm_OFF は残した。首の左右の肩の肌の下の黒い所は、パーカーを脱いでも出るのでデザイン（下の服の黒い袖）で、縮めのせいではない
- 11-20 夜: Claude パネルの会話の自動の引き継ぎ（d68ff83）と check_clipping の肩の直し。tofu に反映・origin へ push 済み

- 11-20 夕: 通知を見る必要があるときだけにした。「返答が終わった」は選択肢で返事を待つときと 3 分以上かかったときだけ（試験の会話だけの例外は本人の判断で入れない）。本文は Markdown の記号を外した平文、許可待ちは Claude の添えた説明。どこかの端末で画面を見ているあいだ（前に出ていて 2 分以内に操作）はほかの端末へ送らない（設定の「通知」で端末ごとに切れる、既定はオン）。tofu に反映済み。本人の iPhone で、PC を触っている間に届かず、離れたら届くかは未確認


- ブランチ `feat/editor-tool-integration`。11-19 の分を GitHub（origin）へ push 済み（本人の了承）。tofu の試験環境（to-fu:3000・backend 3001、https は https://to-fu.zonkey-musical.ts.net）は最新を反映済み。
- 11-19 に入れたもの（詳しくは `docs/decisions.md` の同じ日付）:
  - ブラウザの「HTTP 409 The browser is not running」が消えずに残っていた: ページの無いタブは backend が作り直して付ける。画面は 409 をバナーにせず起こし直す。バナーに「閉じる」
  - Preview タブの大きい絵: 回す・寄る間は Scene と同じ配信（H.264）。1280×720 で 53fps・遅れ p50 43ms（前は 6〜9 枚／秒・100〜200ms）。止まったら細かい1枚（2048px）を重ねる。ホイール・2本指で寄る、ダブルクリックで戻す
  - ブラウザの配信: JPEG を動画にするとき 1枚ごとに 25〜50ms 待っていたのをやめた。100ms 越えの途切れ 8 秒で 25 回 → 0〜1 回、スクロールから最初の1枚 146ms → 10ms 以下
  - Scene を開いたとき・大きさを変えたとき: 開き直し 543〜611ms → 29〜71ms（温めたエンコーダの取り置き）、境目を引いたとき 284〜336ms 止まった → 新しい形の絵が 30〜70ms（引き伸ばして見せ、落ち着いたら替える）
  - Scene の止まったときの細かい1枚の上限: 設定（自動・4K・1440p・1080p）と回線で決める。4K を既定で確定
  - ブラウザへのプッシュ通知（Web Push）: 設定の「通知」。https の名前で開いたときだけ。iPhone はホーム画面から
- 昼に足したもの: 等幅の字体を Source Code Pro に統一・Console を同じ形の行にして「すべて・unibridge・Unity」とピル（選ぶと色が付き左端へ、横に送る）・「操作から」・「AI で直す」・UI の動き（SegmentGlide・押すと沈む・メニューとダイアログが広がる、値は globals.css の --motion-*）・部品の高さをそろえた（dev/checks/control-sizes.js で 0 件）・iPhone のホーム画面から開いたとき、メニューバーを上に貼り付いた不透明な帯にした（ぼかしが消えるかは本人の実機待ち）・起動時は編集画面へ
- 11-19 夜〜11-20 朝に足したもの（Claude パネルと値のカード。詳しくは decisions.md）: 入力欄を .field の形に・モデルとエフォートは既定の項目に「default」の薄い札・モードも同じメニュー・文脈の輪は最初から空で出す・セッション一覧を Hierarchy の形に・Unity の点の数字の色・値のカードの「提示した値に戻す」と「シェイプキーを足す」（各行にプレビューの値とその元）・カードの写真が表情と違っていた（BakeMesh の拡大の二重がけ）・Unity が止まっている間も写真の枠とスライダーを薄く残し、起きたら読み直す
- 「↓ Latest」は下の中央へ（右下でカードの欄に重なった）。Console の Unity 停止中の文言を直した
- Scene の「API error (HTTP 400) [object Object]」: 撮影ジョブの大きさが各辺 1920 を越えていた（縦長のスマホ）。頼む側で縮めた（63e99a8）。本人の iPhone で出なくなったかは未確認
- 右上の状態の点はいつも字の右。数が付く・消えるときに点が広がる・縮む（616f820。速さの好みは本人待ち）
- Claude の指示: 服の着脱を作るときは素体の縮め・付属・ほかの服の合わせも一緒に切り替え、着た・脱いだ両方を check_clipping（without）で測る（a5e979a）。おちびソルトの素体には Chest/Spine/Hip/Ankle/Foot/Toe の *_OFF がまだシーンに直接 100 で入っている（Tops・Pants・Boots を着脱にすると同じ崩れになる。移すかは本人待ち）
- Claude への指示を整理: 基本の指示 11KB ＋ plugin の skill 5つ ＋ フック（点検せずに上げない・着脱を作ったら脱いだ状態を測る）＋ set_values の shrinkWarning。check_clipping は服の内側からの光線が素通りしていたのを直し、with/without で着脱の両方を測れる
- Claude パネルの試験（packages/backend/assistant/evals、README あり）: 手戻りの会話から 8 場面。`node packages/backend/assistant/evals/run.mjs --base https://to-fu.zonkey-musical.ts.net --project salt-avatar --repeat 2 --label …`。変える道具は断るのでシーンは変わらない。Claude の使用量を使う。backend を入れ替える前に、流していないか確かめる
- 変えさせる試験（--apply）: tofu の salt-avatar-eval（写し、git の印 eval-base）で流す。README に命令（4 場面で 15〜20 分、Claude の使用量を使う）。最後の回は帽子 9/9・トップス合格・肩 6/6・耳の表情合格。流して見つけて直した: 撮る絵と Scene の配信に Shape Changer の縮めが入っていなかった（UnibridgeShapeChangerRender.cs、描く間だけ当てる）・check_clipping が Shape Changer に移した縮めを入れずに測っていた・髪を遮る物にしていた。本人への報告は済み（1f906f3 まで push・tofu 反映済み）
- 読み込み直後の API: 値のカード・返答の絵は画面に入ってから取る（lib/useSeen.ts）。426 件・1.17MB → 236 件・0.25MB。残り: 裏のタブを開くまで組み立てない案・Hierarchy の二度読み・小さい重複
- tofu の backend の記録は %LOCALAPPDATA%\unibridge-logs\backend.log（scp で持ってきて `--> POST /api/jobs 400` などを数える）
- salt-avatar: PC 版 8・Quest 版 9・iOS 版 10 で上がった（PhysBone 付き）
- salt-avatar の Blueprint ID は avtr_149d6cae-a1c7-409e-8957-9341200ea5bc で入っている（本人が貼った値のまま。書き直し不要だった）。PC の上書きは本人が同意を押して版 8 で上がった（08:24）。Quest・iOS は上げていない

## 残っていること

- check_clipping の肩の件は直した（11-20 夜、decisions.md の同じ日付）: 見えるかを 64 方向のうち 3 方向で見る。写しでパーカーを着た立ち姿で上腕 13・32 頂点が出て、脱いだ状態は 0。調べ用の `probe: "shoulder"` は残してある（Claude の道具からは外したまま）。揺れ: 反映直後の 2 回目の測りだけ肩が 0 だった（ほかの 5 回は 13・32 で同じ。続けた 3 回は previewRenderers 0）。NDMF のプレビューの仮の Renderer が付いているときは形が違う疑い。本人の Unity（画面あり）ではプレビューが付くので、previewRenderers が 0 でない状態で測って確かめる。4 姿勢の測りは 7.8〜10.0 秒。残り: 変えさせる試験（--apply）の肩の場面を流し直して、Claude が数から肩を見つけるかを見る（Claude の使用量を使う）

- 画面まで（復号と描画）を含めた実測。Playwright の Chromium は H.264 を解けず、cramgent は ssh が届かず、手元の Google Chrome は作業の囲いの中で DevTools の口につながらなかった。本人の画面で見てもらう
- Web Push が実機で届くこと（本人に試してもらう。手順は下）
- Preview の 1080p の読み出しが Scene より重い（PreviewRenderUtility の BeginStaticPreview の灰色の下地の分と見ている）
- 取り置きの無い初めての大きさで Scene を開くときの約 200ms（エンコーダの起き上がり）
- `SPEC.md` 末尾の「未決事項」1〜4

## 次のセッションが最初にやること

1. このファイルと `SPEC.md` の未決事項、phase-board の確認一覧（unibridge の分）を読む
2. 本人の判断待ちを確かめる（下と phase-board）。肩の場面の試験を流し直すかは本人と相談
3. 本人の返事（見てもらった結果・アップロード・Web Push）があれば、その事項から進める
4. check_clipping の揺れ（反映直後に肩が 0 になった 1 回）を、プレビューの仮の Renderer があるとき（previewRenderers が 0 でない）に測って確かめる。詳しくは上の「今どこまでできたか」

## Claude パネルの消費の効率化（取りまとめ役の依頼、2026-11-20）

- 済み（tofu に反映・push 済み。詳しくは decisions.md の同じ日付）:
  1. 始めの文脈: ToolSearch を切っていたため組み込みの道具（約 27.6k）と unibridge の道具（約 18.5k）が全部最初から入っていた。よく使う 16 個だけ `_meta` の `anthropic/alwaysLoad` で最初から、ほかは ToolSearch で読む。組み込みは `--tools` で使う物だけ。手元の測りで 59.3k → 37.0k。測る道具は `dev/bench/assistant-context-bench.mjs`
  2. scene_screenshot の既定 960×540 → 768×432（1 枚 約 690 → 440 トークン。トークンは画素数で決まり JPEG の質では変わらない）
  3. get_inspector は既定で要点（入れ子 8 行・12000 字、`component`・`full`）、list_history も要点（`details`）
  4. 会話の大きさ: 11-18 の自動の整理（15 万で /compact）が効いていた。返答の途中の上限を 30 万 → 20 万に。「新しい会話で続ける」操作は足さず、確認一覧に載せた
  5. モデル: 試験の 8 場面を Opus・Sonnet で各1回 → どちらも 34/36、読んだ文脈の合計は Opus 20.6M・Sonnet 14.5M。本人の判断で既定を Sonnet にした（tofu に反映済み）
- 反映した版の試験の会話で、最初の呼び出しは平均 39k（前は 68.7k）・1回の平均 55k・ToolSearch の往復 0 回

## 会話の自動の引き継ぎ（本人の頼み、2026-11-20。済み d68ff83、tofu 反映・push 済み）

- 区切りで 15 万を越え、前の整理の直後が始めより 1 万以上大きかった会話は、/compact の代わりに 3000 字以内の要点を書かせて Claude Code の会話を替える。測った値と理由は decisions.md の同じ日付。確かめは `dev/checks/assistant-handoff.check.mts`（偽の claude）
- 本物の会話で引き継ぎが起きたかは、tofu の backend.log の「新しい会話へ引き継ぎました」で見る

## 本人の判断待ち（phase-board の check に記録済み）

- 右上の状態の点の動きの速さの好み・UI の動きの触った感じ

- salt-avatar の iOS: Quest は PhysBone 付きで版 9。iOS は 15.6MB で上限を越え未送信。会話（「コミットが適切に…」）が収める案を出すので本人が選ぶ。check_mobile が iOS も測るようにするか
- Inspector の直し（d6e0655）を本人のシーンで確かめるか
- iPhone のホーム画面から開いて、上のぼかしが消え、帯とメニューバーが同じ色か

## 本人に試してもらう Web Push の手順

- PC（Chrome・Edge・Firefox）: https://to-fu.zonkey-musical.ts.net を開く → 設定 → 通知 → 「この端末で通知を受け取る」→ ブラウザの許可で「許可」→ 「試しに送る」で通知が出る。押すと unibridge が前に出る
- iPhone・iPad（iOS 16.4 以降）: Safari で https://to-fu.zonkey-musical.ts.net を開く → 共有 →「ホーム画面に追加」→ ホーム画面のアイコンから開く → 設定 → 通知 → 「この端末で通知を受け取る」→ 許可 → 「試しに送る」
- Android（Chrome）: PC と同じ
- 知らせる出来事は端末ごとに選べる（既定は「返答が終わった」以外）。Claude に何かを頼んで許可待ち・返答の終わりで届くかを見る

## 裏で動いているもの

- 手元で裏に動かしている処理は無い。tofu では本人の salt-avatar と、試験用の写し salt-avatar-eval の Unity が起きたままのことがある（写しは止めてよい: POST /api/unity/stop に X-Unibridge-Project: salt-avatar-eval）

## 注意

- 変えさせる試験を流している間は backend を入れ替えない

- tofu は最新（backend も画面も）。作り直しの最中に `schtasks /run` を頼むと2回目は走らないので、`/ub-build` の版で確かめる

- tofu へ反映する前は `/api/tasks`（各プロジェクト）と `/api/assistant/sessions` の running を、反映の命令とは別の呼び出しで確かめてから。backend を変えたら `dep.ps1`（backend を起動し直す。Unity も起動し直す）、frontend・Unity のスクリプトだけなら `dep-front.ps1`
- 調べる間に本人のシーンを保存しない。データを消すのは本人に直接確かめてから
- 試しに作るのは ub-world-test（試験用）で。salt-avatar は本人が使っている
- 確かめのスクリプトは backend の tsx で動かす（`cd packages/backend && npx tsx ../../dev/checks/<名前>.check.mts`）。web-push の確かめは一時フォルダに鍵を作る

## 詳しい資料

- `docs/decisions.md`（11-19 の項）: 各実測の表・試してやめたこと
- 測る道具: `dev/bench/stream-server-bench.mjs`（Scene・Preview の配信。`OBJECT=` で Preview）、`dev/bench/scene-startup-bench.mjs`（開いたとき・大きさを変えたとき）、`dev/bench/browser-stream-bench.mjs`（ブラウザ）
- 確かめ: `dev/checks/still-limit.check.mts`、`dev/checks/web-push.check.mts`
- `SPEC.md`: 今の仕様（確定・仮）
