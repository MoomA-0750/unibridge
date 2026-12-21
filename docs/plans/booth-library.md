# BOOTH の買った物を管理する（ライブラリ）計画

2026-11-23、本人の依頼:「BOOTH Library Manager（BLM）のようにアセットを管理できないか試す」。

## BLM がすること（公開の情報、2026-11-23 調べ）

- BOOTH 事務局（pixiv）の公式アプリ。Windows のみ。2025-12-24 にアーリーアクセス（公式 Discord で配布）。出典: https://booth.pm/announcements/893 、https://www.4gamer.net/games/991/G999106/20251225010/
- 取り込み方: 品のページ・ライブラリの「BOOTH Library Manager で DL」を押すと BLM が開いて受け取る（独自の URL スキームと思われる）。アカウントの一覧をまとめて取る機能は無く、非公式の Chrome 拡張がライブラリを巡って埋めている
- 整理: カテゴリ・タグの絞り込みと並べ替え、自分のタグ、手で作る「リスト」と条件の「スマートリスト」、自動の振り分け（髪型・衣装・テクスチャ・ツール）。メモ・フォルダは不明
- ダウンロード: ワンクリックで落として zip を展開。保存先の下に `b<品 id>` のフォルダ。更新の知らせがある（利用者が一番の利点と言う）。データは `%AppData%\pm.booth.library-manager` の SQLite
- プレビュー: 画像・音・FBX をアプリの中で見られる
- **Unity への取り込みは手作業で、どのプロジェクトに入れたかの記録も無い**。BLM Connector・ALManager などの外の道具が blm.db を読んで埋めている。不満は「一括 DL が無い」「二重に入れる・どれを入れたか分からない」「登録情報が消える」「Mac 版が無い」
- 似た道具: KonoAsset（メモ・依存関係・アバター素体と衣装を分ける）、VRC Avatar Explorer、ScratchAsset（対応アバター）

## unibridge にある物と足りない物

| BLM の機能 | unibridge の今 | 足りない物 |
|---|---|---|
| 買った物の一覧 | `booth_library`・`/api/booth/library?all=1`（ブラウザの Cookie で読む。10 分だけメモリに控える） | 永続の控え、一覧の画面（Claude の道具と返答のカードだけ） |
| 検索・タグ・リスト | 無い | 自分のタグ・メモ、絞り込み |
| ダウンロード | `booth_download`（ブラウザを navigate して待つ）。downloads/ に平らに置く。zip の自動展開あり | どの品・どのファイルを落としたかの紐付け、画面から落とす |
| 更新の確認 | 無い | 前の一覧との差 |
| Unity への導入 | 取り込み（zip の中の包みも、選んだ GUID だけも）・写す・ほかのプロジェクトから写す | **どのプロジェクトに入れたかの記録**（BLM にも無い所） |
| 重複・容量 | WinUI の設定の「ダウンロード」に合計の大きさと削除 | 品ごとの使用量、重複 |

unibridge はサーバーの上で落とし、同じサーバーで取り込むので、BLM に無い「どこに入れたか」を確かに持てる。ここを売りにする。

## 設計（design-planner、2026-11-23。仮決定）

- 置き場: **Web のパネル「ライブラリ」**（iPhone・別の PC からも使え、取り込み・ブラウザと同じ画面）。WinUI の設定の窓には置かない
- 保存: `~/.unibridge/library/` に役目ごとの JSON（tmp に書いて rename）
  - `snapshot.json` BOOTH の一覧の永続の控え（買った物＋贈り物）。前の版は更新の確認に使う
  - `user.json` 品ごとのタグ・メモ
  - `links.json` 落としたファイル（downloads からの相対）→ 品 id・downloadable id・時刻
  - `installs.json` プロジェクト → 落としたファイル → 時刻・出どころ（import／scan）
- 紐付け: 新しい口 `POST /api/booth/library/download { downloadableId }` でサーバーが `booth.pm/downloadables/<id>` を直に落として記録する（ブラウザの画面は動かさない）。前から落としてあったファイルは BOOTH のファイル名と一致（末尾の ` (n)` を除く）で**推定**として出す
- 導入先: (a) 取り込みが成功したら記録 (b) 過去の物は包みの GUID とプロジェクトの .meta の GUID の突き合わせ（押したときだけ、**推定**として出す）
- SQLite は使わない（数百品の規模。ネイティブの依存が増える）。フォルダ名での推定はしない（外れて嘘を出す）

### 仮決定（確認一覧に載せる）

1. 置き場は Web のパネルだけ（WinUI は後で「Web で開く」程度）
2. 保存は backend の `~/.unibridge/library/` の JSON（サーバー側。端末ごとではない）
3. 整理はタグとメモだけ（フォルダ・リストは段階2）
4. 名前で推定した紐付け、GUID で推定した導入先は「推定」と分けて出す
5. 贈り物は同じ一覧に混ぜ、印を付ける
6. Claude の `booth_download` は今のまま（新しい口への切り替えは段階2）

## 段階

- 段階1（この試作）: store・snapshot の控え・状態の API・直に落とす口・取り込み時の記録・パネル（一覧・サムネイル・検索・タグ・ファイルごとの状態・落とす・導入先）。確かめは `dev/checks/booth-library.check.mts` と windows-host
- 段階2: 更新の印、GUID の突き合わせ（過去の導入）、フォルダ・リスト、`booth_download` の切り替え、Claude の `booth_library` に導入先とタグ
- 段階3: 重複・容量の一覧と削除（WinUI の DownloadsPage と揃える）、BOOTH 側のタグ・カテゴリの取り込み

## 不確かな点

- Node の fetch が `booth.pm/downloadables/<id>` を Cookie 付きで最後のファイルまで辿れるか（段階1で windows-host で 1 件試す。だめならブラウザの navigate に戻して順に結ぶ）
- BOOTH の一覧のファイル名と落としたときのファイル名が一致するか

## 段階2a: プロジェクトの中を品ごとに整理して見せる（2026-11-23 本人の依頼）

本人の言葉: 取り込むと Assets が散らかるが、好き勝手に動かすと unitypackage で更新するときに面倒になる。ライブラリの情報から、プロジェクトの中のアセットを整理して見せる画面がほしい。

- 方針: **ファイルは動かさない。見え方だけを品ごとにまとめる**（更新のときに困らない）
- 仕組みの案: 落としてある .unitypackage（zip の中も）の中身の GUID とパス（`listUnityPackage`・`listUnityPackagesInZip`、包みのキー＝名前＋大きさ＋mtime で控える）と、プロジェクトの Assets 以下の .meta の GUID → 今のパスを突き合わせる。動かしていても GUID で追える。資産の GUID の一定の割合以上が入っていれば、その品は「入っている（推定）」として installs に source "scan" で書く（段階2の「過去の取り込み」もこれで片付く）。フォルダの GUID は品どうしで共有しうるので数えない
- 画面の案: 品ごと → 中のアセット（今のパス）の木。押すと本物の場所（Project パネル）へ飛ぶ。どの品にも当たらないアセットは「その他」。同じ品の版違い・欠け（包みにあるのにプロジェクトに無い）・余り（動かした先）も出せるとよい。置き場（Project パネルの見え方の一つにするか、ライブラリのパネルにプロジェクトの切り替えを付けるか、別のパネルか）は design-planner で決める
- 気をつけること: 走査の重さ（8 プロジェクト・Windows）。押したときと取り込んだあとだけ走らせ、裏の仕事として進み具合を出す。数百 MB の zip を開き直さないよう控える

### 段階2a の結果（2026-11-23）

作った。仕様は SPEC.md「14b」、理由は decisions.md。残り: 版違いの「更新がある」（中身の MD5 比べ）、「その他」の木の見せ方（今はフラットな一覧の先頭 500 件）。ほかのプロジェクト（`p:<id>`）の見る場所では品ごとを出さない（見え方の選択は「今のプロジェクト」のときだけ出る。panels.tsx。12-01 に確認済み）。

## 段階3: BLM のボタンと BOOTH の品の情報（2026-11-23 本人の依頼・設計のみ、実装は本人の決定待ち）

本人の依頼: 「BOOTH Library Managerでダウンロード」ボタンを unibridge で機能させたい。BOOTH 上のカテゴリ・タグなども品に持たせたい。

### 調べたこと（公開の品ページ・AssetConnect のコード・取りまとめ役の規約調査）
- 品ページの HTML の `data-test="other-downloads-button"`（「その他のDL方法」）の `data-dropdown-items`（JSON）に、`deeplinkDownloadableUrl: https://booth.pm/downloadables/<downloadable_id>/deeplink?client=booth-library-manager&variation_id=<vid>` がある。ログインなしの公開ページにも出る。署名・トークンは付かない
- 押すと、ログイン済み Cookie があれば BOOTH が 302 で `booth-library-manager://<payload>`（書式は**未確認**）へ飛ばし、OS に登録された BLM が起動する（未ログインは sign_in へ 302）。BLM の配布は公式 Discord のみで技術文書は無い。非公式拡張 AssetConnect は同じ Location を見て `vrcae://` に書き換えている
- 品の情報は `https://booth.pm/ja/items/<id>.json`（非公式仕様）が未ログインで取れる: name・description・price・category{id,name,parent}・tags・shop・images・variations[{id, downloadable.no_musics[…]}]。購入履歴・ライブラリはログイン要。BLM のローカル DB（SQLite）は `booth_item_tag_relations` などタグを持つ
- 規約: 未 DL 品が取れないのが規約の壁だという根拠は見つからず、BLM の仕様か技術の可能性が高い（推測）。BOOTH ガイドラインは利便性向上・創作のための情報解析目的の収集は可・極端な負荷や権利侵害は不可と読める。pixiv 共通規約 第14条に負荷・機械的大量操作・包括条項。API・DL 自動化の明文なし。線引き: 低リスク＝本人が開いた画面の情報／公開の商品 JSON を低頻度・低並列・キャッシュありで個人端末内のみ。グレー＝cookie でのライブラリの自動読み取り、DL の自動化。避ける＝情報・画像の再配布、高頻度の大量アクセス、cookie の外部送信・保存、DL の無人一括

### 推す案（design-planner）
- 「ボタンが機能する」＝**unibridge の「ブラウザ」パネル（サーバー側の Chromium）で押したら、サーバーが落として取り込む**。パネルで CDP の `Fetch.enable`（`https://booth.pm/downloadables/*/deeplink*`、Request の段）で要求を BOOTH へ送る前に止め、URL の downloadable id を今ある「直に落とす」経路（`downloadLibraryFile`）へ渡す。要求は 204 で終える。deeplink は BOOTH へ送らず、`booth-library-manager://` の中身を読まず、BLM のスキームも横取りしない。端末の普通のブラウザで押せば今までどおり BLM が受ける（併用）。iPhone・別 PC もパネル越しなら同じ
  - 退けた案: OS にスキームを登録（BLM と取り合う・iPhone 不可）／端末の BLM に渡す（サーバーで取り込めない）／拡張機能・userscript（端末ごとに入れる・BOOTH の DOM に頼る・CORS を開く）／ページへ JS を注入（DOM に頼る）／302 の Location を取る（署名付きかもしれない URL がサーバーを通る）
- 品の情報: ログインせず（Cookie を付けない）、公開の `items/<id>.json` を裏の仕事で**同時 1 件・間隔 2 秒以上（揺らぎ）・1 回 400 件まで**、期限（例 30 日）の過ぎた品と情報の無い品だけ。404 は gone（前の情報は残す）、429・403・5xx が 2 回続いたら止める。`library/booth-meta.json` に別に持つ（snapshot には混ぜない。品が BOOTH から消えると取り直せないので cache ではなく library/）。ItemState に合わせ、画面はカテゴリ選択・BOOTH タグ（自分のタグと見た目を分ける）・探す範囲に入れる
- 段階: **3a 品の情報**（先に出す。規約の面でも一番安全）→ **3b ブラウザパネルでボタンを効かせる** → 3c（任意）端末のブラウザから品を unibridge で開くブックマークレット
- Fable審査点: (1) `browser/session.ts` の Fetch で止める所（deeplink にしか合わない・ほかのダウンロードを壊さない・URL や Cookie をログに書かない）(2) `item-meta.ts` の取り方の決まり（Cookie 無し・間隔・上限・止める条件）
- 先に確かめること: ボタンが同じタブで移動するか新しいタブか（新しいタブだと attach 前に要求が出るかもしれず、`Target.setAutoAttach` が要る）。ログインなしで公開の品ページをパネルで開いて押すと分かる（sign_in へ 302 するだけで何も落ちない）。ほかに: 未購入 id を押したときの `downloadables/<id>` の返し（text/html なら失敗にする）・R-18／非公開／削除品の JSON の返し

### 段階3 の前提の改め（2026-11-23、本人の指摘。規約の全文調査の結果が出るまで有効）

本人の指摘: BOOTH には「クローラーなどで商品を収集する行為」を禁じる定めがある。unibridge がダウンロードまでするのはそれに当たらないか。→ 規約を全文で読み直す調査が別に走っている。**結果が出るまで、ダウンロードを自動化する実装は入れず、設計も自動の一括ダウンロードを前提にしない。情報の表示と、本人が 1 件ずつ押す導線だけを前提にする。**

上の「推す案」のうち、前提と合わなくなる所:
- **品の情報を裏の仕事で 295 品ぶん巡回して取る案（3a の元の案）は取り下げる**（間隔・上限を設けても、機械的な収集に見える。「クローラーなどで商品を収集」に最も近い）。
- **ブラウザパネルで deeplink を止めてサーバーが落とす案（3b の元の案）は保留する**。1 件ずつ本人が押す形ではあるが、unibridge がダウンロードを行う点は今ある「落とす」ボタンと同じ性質で、規約調査の結果を待つ。
- 今すでにある物の扱いも、調査の結果を見て本人が決める（触らない）: 「BOOTH から読み直す」（ログインした Cookie で購入済み一覧を全ページ読む）・ライブラリの「落とす」（1 ファイルずつ、本人が押す）・取り込み後の自動走査（BOOTH には行かない。影響なし）。

組み直した案（BOOTH への余計な要求を増やさず、本人の操作の結果だけを使う）:
- **3a' 品の情報（カテゴリ・タグ・説明）を、本人が開いたものだけ持つ**。候補を軽い順に:
  1. **本人がブラウザパネルで開いた品ページから受け身で拾う**: 本人の操作で BOOTH が返したページの HTML（`data-product-category`・タグなど）を、追加の要求なしで読んで控える。BOOTH への要求は増えない（本人が開いた画面の情報）。ページに出ていない項目は取れない
  2. **ライブラリの品を開いた（展開した）ときに、その 1 品の `items/<id>.json` を 1 回だけ取る**（Cookie なし・控えがあれば取らない・「取り直す」は本人が押したとき）。要求は本人の操作 1 回につき 1 件で、巡回しない
  3. 一括・自動の巡回: やらない
  - 保存は `library/booth-meta.json`（snapshot とは別）、画面は品を開いたところに BOOTH のカテゴリ・タグ（自分のタグと見た目を分ける）。カテゴリ・タグでの絞り込みは、情報を持っている品だけが対象になる（持っていない品が多いうちは弱い）
- **3b' BLM の導線は「本人が 1 件ずつ押す」だけ**: ライブラリの品の行・展開に **「BOOTH で開く」**（品ページの URL）を出す。そのページの「その他のDL方法」→「BOOTH Library Managerで DL」は、本人が自分のブラウザで押せば今までどおり BLM が受ける（unibridge は何も取り次がない）。unibridge が横取り・代行する物は作らない
- 3c（端末のブラウザの品を unibridge で開くブックマークレット）は、BOOTH にも unibridge の API にも触らないので前提と矛盾しない。要るかは本人が決める
- **規約調査の結果しだいで見直す点**: 3b の元の案（deeplink を止めてサーバーが落とす）を復活させるか／既存の「落とす」を残すか／「BOOTH から読み直す」の頻度

### 段階3 の設計（公開版の前提、2026-11-23。上の「前提の改め」「推す案」を置き換える。実装は本人の決定待ち）

本人の方針: 友人の求めでリポジトリをパブリックにする予定。**設計は公開版の前提**で作る。詳細と根拠は Vault の `Human/Projects/Unibridge/booth-公開前の確認メモ.md`（問い合わせは公開直前に本人がまとめて行う。こちらから送る・Issue を建てることはしない。問い合わせたい点はそのメモへ追記）。

- 本体に**入れない**: BOOTH へのログイン・Cookie の保管、購入履歴・ライブラリの自動巡回、ダウンロードの自動化、情報の外部送信、購入履歴から ID を拾う手段（拡張機能・ブックマークレット・deeplink の代行や読み取りも含む）
- 本体に**入れてよい**: (1) 本人が URL／ID を渡す商品情報の取得（名前・カテゴリ・タグ。間隔を空け、キャッシュあり） (2) ダウンロード済みファイルの整理 (3) BLM のデータの読み取り専用の参照 (4) BLM を開いて本人が押す導線

#### 公開版の中身（案）
1. **商品情報（本人が渡した ID／URL だけ）**: ライブラリに「品を足す」入力欄（URL・ID を貼る。複数でも 1 回 20 件まで）。公開の `booth.pm/ja/items/<id>.json` を **Cookie なし・直列・間隔 2 秒以上（揺らぎ）・サーバーの中だけ**で取り、取るのは name・category{親を含む}・tags・shop の名前と URL・サムネイル URL だけ（説明文・価格は持たない）。`library/booth-meta.json` にキャッシュし、30 日は取り直さない（取り直しは本人が押す）。404 は「見つからない」と出し、429・403・5xx が続いたら止める。外へは送らない。一括の自動更新はしない
2. **ダウンロード済みファイルの整理**: 既存の downloads の整理・取り込み・品ごとの整理（段階2a。BOOTH には行かない）はそのまま入る。ファイルと品の結び付けは、(a) BLM のデータ（下）の `b<品 id>` フォルダ・ファイル場所、(b) 本人が「このファイルはこの品」と手で結ぶ（品の ID・URL を渡す）、(c) 名前の一致（推定。今のとおり）。購入済み一覧（snapshot）を BOOTH から読んで自動で結ぶ今の作りは公開版に入れない
3. **BLM のデータの読み取り専用の参照**: BLM は `%AppData%\pm.booth.library-manager` に SQLite を持つ（非公式に調べた範囲。表の名前・列は未確認）。**読み取り専用で開き**（書かない・ロックしない・コピーを読む）、品 id・名前・タグ・ファイルの場所・展開先を品に持たせる。購入済み一覧は BOOTH ではなくここから得る（BLM が取った物をそのまま読むだけで、unibridge は BOOTH にログインしない）。SQLite の読みは Node 組み込みの `node:sqlite`（Node 22.23 で動くのを確認。実験扱いの警告が出る・Node 26 の同梱版でも使える見込み）で、ネイティブの依存を足さない。**BLM と unibridge のサーバーが同じ Windows 機のときだけ使える**（windows-host に BLM が入っているかは未確認。別機のときは本人がファイルを指定して置く）。表の構造は BLM の更新で変わりうるので、読めなければ黙って使わない（壊れない）
4. **BLM を開いて本人が押す導線**: 品の行・展開に「BOOTH で開く」（品ページの URL）を出す。そのページの「BOOTH Library Managerで DL」は本人が自分のブラウザで押す。unibridge は deeplink を取り次がない・読まない・代行しない。BLM が落としたら、BLM の保存先（`b<品 id>`）が（3）で品と結ばれ、取り込みは今どおり本人が押す

#### 今ある段階1 との関係（本人の決定 11-23: 非公開版は作らない。本人が使うのも公開版そのもの）
公開版の線引きは本人が了承した。**非公開版は基本作らず、手元だけの機能分岐・非公開ブランチ・環境変数の裏の個人用機能を前提にしない**（本人が使うのも公開版そのもの。使用感を詰めるため）。したがって、公開版の線引きの外にある今の段階1の物は**個人用に分けず、削除する**（windows-host の本番も公開版に入れ替える）。

削除する物: `booth/booth.ts` の `boothLibrary`・`boothLibraryAll`・`parseLibrary`・`boothCookies`（Cookie を借りて購入済み一覧を読む）、`library.ts` の `refreshSnapshot`・`downloadLibraryFile`（Cookie 付きで直に落とす）と、その口 `POST /api/booth/library/download`・`GET /state?refresh=1` の読み直し、`browser/session.ts` の `cookiesFor`・`downloadDirect`（ほかに使われていなければ）、画面の「BOOTH から読み直す」「ログイン」「落とす」ボタン、Claude の MCP の `booth_library`・`booth_download`。`booth_search`・`booth_item`（検索ページ・品ページを読む）は、Cookie は使わないが機械的な読み取りなので、公開版に残すなら `booth_item` を 3a の決まり（本人が渡した ID だけ・間隔・キャッシュ）に寄せ、`booth_search` は本人が決める。
- 残る物: タグ・メモ（user.json）・段階2a の品ごとの整理・取り込み・ダウンロード済みファイルの整理・取り込みの記録
- **順番**: 削除すると今の一覧（BOOTH から読んだ 295 品）の元が無くなるので、**3a（本人が渡した ID の商品情報）と 3b（BLM のデータの参照）で代わりの入口を作ってから**削除し、windows-host を入れ替える。削除までの間、windows-host の本番は今のまま（段階1 を含む）で動く。既存の `snapshot.json`・`links.json`・`installs.json` は、削除後も読んで使い続けられるよう形を保つ（品の元データとして残す。BOOTH から新しく取ることはしない）
- **公開リポジトリの履歴**: Cookie を借りるコードは過去の commit に残る。個人用に分けても削除しても、公開すると履歴で見える（ぷまソフト事件で問題視されたのは配布物に BOOTH ログイン機能を持たせたこと）。履歴をそのまま出すか、公開用に新しいリポジトリへ作り直すかは本人の判断のまま（公開の直前に決める）

#### 段階と確かめ
- 3a 商品情報（本人が渡した ID）: `booth/item-meta.ts`（純粋な整形関数 `parseItemMeta` と、直列・間隔つきの取得。Cookie の見出しを付けないことを試験で固定）・`library/booth-meta.json`・品の追加欄とカテゴリ・BOOTH タグの表示と絞り込み。確かめ: 偽の fetch で間隔・上限・404・429 で止まる・Cookie を付けない・前の情報が残る（`dev/checks/booth-meta.check.mts`）。windows-host で本人が渡した数件を取る
- 3b BLM の読み取り専用の参照: `booth/blm-reader.ts`（`node:sqlite` の読み取り専用・コピーを読む・読めなければ無効）。**先に実測**: windows-host に BLM があるか、DB の場所と表・列の構造（本人の操作で BLM を入れる・起動が要る）
- 3c 「BOOTH で開く」導線（小さい。3a と同時でよい）
- 3d 段階1 の Cookie 系の削除（上の「削除する物」。3a・3b の後。削除したら windows-host を入れ替える）
- Fable審査点: 3a の取得の決まり（Cookie なし・間隔・上限・外へ送らない）、3b の読み取り専用（書かない・ロックしない）、3d の削除で、リポジトリの現在の木に Cookie を扱うコードが残らないこと
- SPEC: 取得の規則と読み取り専用は自動試験が通れば「確定」。BLM の DB の読み（構造が非公式）は「仮」

#### 問い合わせたい点として出たこと（メモへ追記済み）
BLM のローカル DB を読み取り専用で参照することについて（メモの 2 と同じ。BLM 側の規約に該当しないか）。商品 JSON の取得は、ライブラリの品を本人が 1 件ずつ足す形でも「低頻度」に収まるか。

### BLM の実物の調べ（2026-11-23、windows-host・読み取りだけ。BLM のデータは書き換えていない）

調べ方: windows-host の BLM（`C:\Users\example-user\AppData\Local\BOOTH Library Manager\booth_library_manager_client.exe`、WebView2 のアプリ）で、本人が 2 品を BLM 経由でダウンロードした状態の `data.db` を**コピーして**読んだ（コピーは調べ終わって消した）。BLM のブラウザのプロファイル（`EBWebView`。ログイン情報が入りうる）には触れていない。画面は、windows-host のデスクトップに他のアプリが映って撮れなかったので見ていない（要るなら本人の画面の写真を）。

**置き場所**
- DB: `%AppData%\pm.booth.library-manager\data.db`（SQLite、`journal_mode=delete`＝WAL ではない。`schema_version` は 20261112、BLM の 12 月の更新で 20261119）。同じ場所にはほかに何も無い
- ダウンロードしたファイル: `preferences.item_directory_path` の下（既定 `%LocalAppData%\BOOTHLibraryManager`。設定で変えられる）の `b<品 id>\` フォルダ。zip は自動展開（`auto_extract_archive`）され、中に `.unitypackage`・Readme などがそのまま入る（例 `b7977491\Li-ne_Neko_Tied_Bob_hair_v1.0.5\*.unitypackage`）

**DB の中身（同期で取れる物）**
- 登録した品: `registered_items(id='b<品 id>', booth_item_id, files_updated_at, user_item_info_id)`。**本人が BLM 経由でダウンロードした品だけ**が入る（2 品）。BOOTH の購入済み一覧を全部持つのではない。**購入済みでまだ BLM でダウンロードしていない品は DB に無い**（本人の認識「未 DL の品は BLM でも情報が取れない」を確認。規約の壁ではなく BLM の作り）
- 品の情報: `booth_items(id, name, shop_subdomain, thumbnail_url, sub_category, description, adult, published_at, updated_at)` ＋ `shops(subdomain, name, thumbnail_url)`
- カテゴリ: `sub_categories(id, name, parent_category_id)` ＋ `parent_categories(id, name)`（例 209 3D衣装／230 3D髪型、親は 3Dモデル）
- タグ: `booth_item_tag_relations(booth_item_id, tag)` ＋ `booth_tags`（BOOTH のタグそのもの。2 品で 73 件・18 件）。本人が BLM で足した・消したタグは `overwritten_booth_item_tags`、名前・説明・年齢区分の上書きは `overwritten_booth_items`
- 購入の型: `booth_item_variations(id=variation id, booth_item_id, variation_name, order_id)`（BOOTH の deeplink の `variation_id` と同じ id、購入の注文 id）
- 更新の印: `booth_item_update_history`、`notifications`（品の更新の知らせ。`referenced_variation_id`）、`registered_items.files_updated_at`
- 整理: `lists`・`list_items`（手で作るリスト）・`smart_lists`＋`smart_list_criteria`・`smart_list_tags`（条件のリスト）。BOOTH の品でない物の手登録は `user_item_info`（0 件）
- **DB に無い物**: ダウンロードファイルの一覧・BOOTH 上のファイル名・downloadable id・ファイルの大きさや内容の印（ファイルは**フォルダを読んで**知る）、unibridge でいうプロジェクトへの導入先、購入日（`order_id` の数だけ）、ログイン情報・Cookie・トークン（この DB には持たない。`analytics_identity` に Google Analytics の匿名 id があるが読まない）

**node:sqlite で実際に読めた**（`readOnly` で開いて、品・店・カテゴリ・親カテゴリを join。dev の Node 22.23。実験扱いの警告は出る）

#### 設計への反映（本人の方針: BLM はオプション・連携はデータの同期くらい・BLM を操作しない）
- **BLM が無くても unibridge 単体で同等に動く**: 品の入口は 2 つを同じ形（ItemState）で扱う。(i) 本人が渡した URL／ID の商品情報（3a。Windows・Mac・Linux のどれでも） (ii) BLM の同期（3b。BLM があるときだけ）。BLM 由来の品は、BLM が同じ情報（名前・カテゴリ・タグ・店・サムネイル）をくれるぶん取得の要求が要らない、という差だけにする。ダウンロードしたファイルの整理（品ごと・取り込み）は、どちらの入口でも使えるよう、ファイルの置き場を「ダウンロード」の置き場（unibridge の downloads）と、任意の「外の置き場」（BLM の `b<id>` が並ぶフォルダ）で持つ
- **同期でやること（読み取り専用・一方向）**: 設定に「BLM のデータの場所」（既定 `%AppData%\pm.booth.library-manager\data.db`。無ければ機能が出ない）を持ち、押したとき（と起動時に 1 回）、**DB を一時の場所へコピーして**（`journal_mode=delete` なので、BLM が書いている最中にそのまま開かない）`node:sqlite` の読み取り専用で読む。取り込む: 品 id・名前・店・カテゴリ（親つき）・BOOTH タグ・サムネイル URL・説明・variation・更新日・BLM のリスト名。unibridge の `library/blm-sync.json` に控え（BLM の物は上書きせず、unibridge 側の自分のタグ・メモ（user.json）とは別に持つ。BLM で本人が足した・消したタグ＝`overwritten_*` は反映した結果として読む）。BLM のデータには書かない・BLM のファイルは移動も削除もしない
- **ファイルの対応**: BLM のフォルダ `b<品 id>` が**品 id を直接教える**（ファイル名の推定が要らない）。品 id とフォルダを結び、フォルダの中の `.unitypackage`（展開済みのフォルダも）を段階2a の走査の入力に加える。「取り込む」は BLM のフォルダから**読むだけ**で取り込める（Unity のプロジェクトへ入れる側は今のまま。BLM のフォルダに書かない）。今の取り込みは落としたフォルダ（downloads）の外のパスを断っているので、**外の置き場として許可したフォルダ（読み取り専用）の追加**が要る
- **BLM を操作しない・ダウンロードを呼ばない**: 同期は DB とフォルダを読むだけ。BLM を起動する・deeplink を呼ぶ・ダウンロードを促す導線は必須にしない。要るなら品の行の「BOOTH で開く」（本人が自分のブラウザで押す）だけ
- **取れない物と補い方**: (1) BLM でまだダウンロードしていない購入済みの品（DB に無い）→ 本人が URL／ID を渡す（3a）。購入履歴から拾う手段は本体に入れない (2) BOOTH 上のファイル名・downloadable id → 持たない（フォルダの実物で見る）(3) 更新の印 → BLM の `notifications`・`files_updated_at` を参考に表示できるが、BLM が走っていないと古い (4) unibridge で「このプロジェクトに入れた」→ 今どおり unibridge が持つ（BLM には無い）
- **壊れ方**: 表・列が無い、`schema_version` が想定外、ファイルが読めない → 同期を黙って無効にして理由を出す（壊さない）。読む列は上の一覧に限り、`schema_version` が確認済みの版（20261112・20261119）以外のときは「未確認の版」と出して、本人が許したときだけ読む
- **Fable審査点**: 3b の「BLM のデータに書かない・BLM のフォルダを動かさない・ログイン情報の場所（EBWebView）に触れない・外の置き場の許可がほかのパスへ広がらない」

#### 段階の更新
3a 本人が渡した ID の商品情報 → 3b BLM の同期（実測済みの構造で。まず品・カテゴリ・タグ・`b<id>` の結び付け）→ 3c 「BOOTH で開く」→ 3d Cookie 系の削除。3b は windows-host の実物（2 品）で、品の名前・カテゴリ・タグ（73／18 件）・フォルダの結び付け・段階2a の走査の入力を確かめる。BLM のデータを書き換えていないことは、読む前後のファイルの大きさ・更新時刻・sha256 で確かめる

#### BLM の画面の調べ（windows-host のデスクトップ操作、2026-11-23。BLM v0.6.1。BLM の中の見るだけの操作で、データは変えていない）
- 窓は左のメニュー（Home・Lists・Notify、下に Library・Settings）。**Home**: 登録した品のグリッド（絵・名前・店）。上に検索（ヘルプ付き）・**Filter（Category → Sub Category・Age Restriction の All Ages／R-18 Only・Tag の複数選択＋検索）**・並べ替え（既定 Files Added (Newest)）・取り込みらしいボタン・右下の「＋」（品の手登録＝`user_item_info`）。**品を押すと詳細の窓**: 名前（鉛筆で編集＝`overwritten_booth_items`）・BOOTH へのリンクのアイコン・店・「…」メニュー・その品のフォルダの**ファイルのエクスプローラー**（グリッド／リスト・再読み込み・選んだ物の詳細）。**Lists**: All／Lists／Smart Lists の切り替えと Create New List（今は 0 件）。**Notify**: 通知（今は無し。品の更新の知らせ）
- 見ていない物: **Library**（BOOTH 側の購入一覧を BLM の中で見せる画面と思われる。本人のアカウントの購入履歴が出るので開いていない）・**Settings**（DB の `preferences`＝保存先・自動展開・テーマ・言語・隠しファイルの表示、で足りる）・品の「…」メニュー（開いても安定して出なかった）
- 設計への効き方: (1) BLM の見せ方（カテゴリ→サブカテゴリ・年齢区分・タグの絞り込み、リスト／スマートリスト、品の手登録、名前・タグの上書き）は、BLM が持つ DB の範囲そのもので、unibridge の同期で再現できる。unibridge 側の自分のタグ・メモ・品ごとの整理は BLM に無い（独自の価値）。(2) BLM の品は**「BLM で押した品」だけ**（Home に 2 品）。購入済みで未 DL の品を BLM は持たない（画面でも確認）。(3) BLM の画面は「ダウンロード」「取り込み（Unity）」を持たない＝品のフォルダの管理まで。unibridge の取り込み・導入先の記録は重ならない
- 操作の注意（Windows の画面操作ツール）: 入力座標は、撮れる画面（1280×720）の見えた位置を **1.5 で割った値**で当たった。画面下の端（Library・Settings）はこの補正でも当たらなかった。画面は 1 つ遅れて写ることがあるので撮り直す。窓を最大化したままにしている（元に戻すのは本人の都合）

#### BLM の画面の調べ・続き（本人の了承を得て Library と Settings も確認。2026-11-23）
- **BLM の「Library」ボタンは BLM の中の画面ではなく、本人の普通のブラウザで `accounts.booth.pm/library`（BOOTH の購入一覧）を開くだけ**。BLM 自身は BOOTH にログインしておらず、DB にもログイン情報が無い（先の DB の調べと合う）。**BLM が品の情報を持つのは、BOOTH の購入一覧のページで本人が押した deeplink（品・variation の id）を受けて、公開の商品情報で補うため**と考えるのが筋（payload の中身は未確認のまま）。だから BLM は「押した品」しか持たない
- BOOTH の購入一覧ページ（本人のブラウザで確認）: 上に BLM の宣伝バナー、「Bought Items／Gift／無料ダウンロード」の切り替え、キーワード・カテゴリ・年齢区分の絞り込み、新しい順、品ごとにファイルの行があり、各行に「Download」と「Other Downloads ▾」（この中に BLM でダウンロードが入る）。ここから ID を拾う手段は公開版の本体に入れない（本人の方針）
- BLM の Settings: General（Theme・Language・**Data Storage Location**＝既定 `%LocalAppData%\BOOTHLibraryManager`、変更可・**Automatically extract downloaded archives**（既定オン）・Show Hidden Files）、History（タグ絞り込みの履歴を消す）、**Backup（Create Backup＝圧縮 ZIP で作り、別の端末への移行に使う／Restore from Backup）**。保存先と自動展開の設定は DB の `preferences` と同じ。同期では `item_directory_path` を保存先として使い、自動展開がオフの人は zip のまま入っている場合があるので、zip の中の `.unitypackage` も読めるようにする（今の `listUnityPackagesInZip` で足りる）
- BLM のバックアップ ZIP は同期の入力にはしない（形式未確認。生きている DB を読む）
- **この調べの副作用（本人へ報告済み）**: windows-host の BLM の窓を最大化したあと小さくして画面の左上に置いた。BLM の「Library」を座標のずれで 2 回押し、本人のブラウザに BOOTH の購入一覧のタブが 2 つ増えた（BOOTH のアカウントの設定・購入などは何も押していない）。Windows の画面操作ツール は撮れる画面が 16:10 の画面を 16:9 に写していて、窓の下の方の座標がずれる。下の端を押したいときは窓を小さくして上に寄せる

#### BLM との併用の原則（本人の方針 11-23: unibridge と BLM は競合するアプリではなく、BLM のユーザーもいる。併用できるのが望ましい）
役割の分担: **BLM は「BOOTH の買った物を落として、フォルダで管理する」アプリ、unibridge は「落とした物を Unity のプロジェクトへ入れ、どこに入っているかを見せる」アプリ**。重ならないので、BLM で落とした物を unibridge が受け取る流れを基本にする。
1. **同期（読み取り）では BLM のデータに書かない・動かさない**: DB は読み取りだけ（コピーを読む）、`b<品 id>` のフォルダの中身を移動・削除・書き換えしない。BLM の設定・Backup ZIP・EBWebView には触れない。**唯一の例外が、本人が連携を有効にして品を 1 つずつ「BLM へ引き渡す」とき**（本人の方針 11-25: 連携するときは BLM を正本にする）。そのときだけ、BLM が止まっているのを確かめ・DB を丸ごと控え・版が確認済みのときに限り、品の情報を BLM の DB へ書き、ファイルを `b<品 id>\` へ移す（確認ダイアログつき・書いたあとに整合を読み直し崩れたら控えから戻す）。BLM が無い環境では書かず、unibridge 側が正本のまま。受け口と手順は SPEC.md の「連携」
2. **BLM の邪魔をしない**: `booth-library-manager://` を OS に登録し直さない・横取りしない・deeplink を読まない。BLM のボタンは本人が押して BLM が受ける、のまま。BLM の起動・終了・ダウンロードも操作しない。BLM が動いていても止まっていても同期は成り立つ（DB はコピーして読む。ロックしない）
3. **BLM の保存先をそのまま使う（二重に落とさない・コピーを増やさない）**: unibridge は BLM のフォルダを「外の置き場」として読み取り専用で参照し、unibridge 側にコピーを作らない。取り込むときだけ、Unity のプロジェクトへ書く（Unity のプロジェクトは本人のもの）。取り込みの途中で BLM が同じファイルを更新・削除しても壊れないよう、取り込みは一時の場所へ写してから行う（今の取り込みの作りに合わせて実装時に確かめる）
4. **BLM が無くても動く（Windows 以外・BLM を使わない人）**: 本人が渡した ID の商品情報と、落としたファイル（unibridge の downloads・手で置いたフォルダ）の整理で、同等に使える。BLM があるとき**だけ**入口が 1 つ増える
5. **同じ品を 2 つのアプリで別々に持たない**: 品の鍵は BOOTH の品 id（BLM の `registered_items.id`＝`b<品 id>` と同じ）。BLM の同期で入った品と、本人が渡した ID の品が同じ id なら 1 つにまとまる。タグ・メモ・導入先は unibridge 側（user.json・installs・段階2a の走査）に持ち、BLM のタグ（`booth_item_tag_relations`・`overwritten_*`）は読み取って表示するだけで、unibridge から BLM のタグを書き換えない（同期は一方向。書くのは 1 の「引き渡し」で品を足すときだけで、既に BLM が持つ品には書かない）。連携した品の正本は BLM
6. **BLM の更新で壊れない**: DB の版（`schema_version`）と表・列を確かめて読み、想定外なら同期だけ止めて理由を出す。ほかの機能（品の追加・整理・取り込み）は止まらない
7. **確かめ**: 実装時に windows-host の BLM（2 品）で、同期の前後で BLM のデータ（DB・`b<id>` の各ファイル）の sha256・更新時刻が変わらないこと、BLM を動かしたまま同期・取り込みができること、BLM を終了しても unibridge が使えることを確かめる

