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

- 段階1（この試作）: store・snapshot の控え・状態の API・直に落とす口・取り込み時の記録・パネル（一覧・サムネイル・検索・タグ・ファイルごとの状態・落とす・導入先）。確かめは `dev/checks/booth-library.check.mts` と tofu
- 段階2: 更新の印、GUID の突き合わせ（過去の導入）、フォルダ・リスト、`booth_download` の切り替え、Claude の `booth_library` に導入先とタグ
- 段階3: 重複・容量の一覧と削除（WinUI の DownloadsPage と揃える）、BOOTH 側のタグ・カテゴリの取り込み

## 不確かな点

- Node の fetch が `booth.pm/downloadables/<id>` を Cookie 付きで最後のファイルまで辿れるか（段階1で tofu で 1 件試す。だめならブラウザの navigate に戻して順に結ぶ）
- BOOTH の一覧のファイル名と落としたときのファイル名が一致するか

## 段階2a: プロジェクトの中を品ごとに整理して見せる（2026-11-23 本人の依頼）

本人の言葉: 取り込むと Assets が散らかるが、好き勝手に動かすと unitypackage で更新するときに面倒になる。ライブラリの情報から、プロジェクトの中のアセットを整理して見せる画面がほしい。

- 方針: **ファイルは動かさない。見え方だけを品ごとにまとめる**（更新のときに困らない）
- 仕組みの案: 落としてある .unitypackage（zip の中も）の中身の GUID とパス（`listUnityPackage`・`listUnityPackagesInZip`、包みのキー＝名前＋大きさ＋mtime で控える）と、プロジェクトの Assets 以下の .meta の GUID → 今のパスを突き合わせる。動かしていても GUID で追える。資産の GUID の一定の割合以上が入っていれば、その品は「入っている（推定）」として installs に source "scan" で書く（段階2の「過去の取り込み」もこれで片付く）。フォルダの GUID は品どうしで共有しうるので数えない
- 画面の案: 品ごと → 中のアセット（今のパス）の木。押すと本物の場所（Project パネル）へ飛ぶ。どの品にも当たらないアセットは「その他」。同じ品の版違い・欠け（包みにあるのにプロジェクトに無い）・余り（動かした先）も出せるとよい。置き場（Project パネルの見え方の一つにするか、ライブラリのパネルにプロジェクトの切り替えを付けるか、別のパネルか）は design-planner で決める
- 気をつけること: 走査の重さ（8 プロジェクト・Windows）。押したときと取り込んだあとだけ走らせ、裏の仕事として進み具合を出す。数百 MB の zip を開き直さないよう控える

### 段階2a の結果（2026-11-23）

作った。仕様は SPEC.md「14b」、理由は decisions.md。残り: 版違いの「更新がある」（中身の MD5 比べ）、「その他」の木の見せ方（今はフラットな一覧の先頭 500 件）、ほかのプロジェクト（`p:<id>`）の見る場所では品ごとを出さない。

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

