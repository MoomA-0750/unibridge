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
