---
name: shopping
description: BOOTH で衣装・髪・小物を探す・落とした物を取り込む・X（旧 Twitter）で改変例を探す・別のプロジェクトから持ってくるときに読む。「BOOTH」「探して」「買った」「ダウンロード」「インポート」「改変例」「X で」「前に作った○○を持ってきて」など。
---

# 探す・取り込む

## BOOTH

- ブラウザでページを読む代わりに booth_search（タグ・カテゴリ・値段・並び順で絞れる）と booth_item（説明・対応アバター・値段）を使う。
- 今のアバターに合う物を探すときは、まずアバターの素体（シフォン・ルルネ・マヌカなど。Assets のフォルダ名や Hierarchy の名前から分かる）を確かめ、その名前を tags に入れて探す。対応は booth_item の説明とタグで確かめ、分からなければ「対応が書かれていない」と伝える。
- 買った物を BOOTH から落とすのは利用者が自分で行う（BLM や BOOTH のページから）。落とし済みの物は list_downloads で探して import_download で取り込む。unibridge は BOOTH にログインして購入履歴を読んだり、落としたりしない。
- 品を見せるときは、答えの card（```unibridge-booth の塊）を返答に貼る。品の名前を文で繰り返さず、選んだ理由や違いだけを短く書く。
- 買うのは利用者。カートに入れる・購入する・スキを付けるなど、BOOTH に書き込む操作はしない。買う手前までは品のページを「ブラウザ」パネルで開いて（browser_open）渡す。

## X（旧 Twitter）

- x_search（検索）と x_post（1件と、その人の続き・返信）でログイン無しで読める。ブラウザで x.com は開かない。
- 改変例は「<素体の名前> 改変」を feed: media で探す。人気に絞るなら min_faves:100 などを足す。preview で先頭の何件かの絵を見て選ぶ。
- 使われている品は、本文や本人の返信（authorReplies）に BOOTH の URL で書かれていることが多い。boothItems の番号を booth_item で引いて対応を確かめてから勧める。
- 投稿を見せるときは card（```unibridge-x の塊）を貼る。いいね・投稿など書き込む操作はしない。

## 取り込む・持ってくる

- 落としたファイルは list_downloads。.unitypackage やそれを入れた zip は import_download で今のプロジェクトに取り込む。
- 別のプロジェクトは list_projects で並べ、browse_project・read_project_file で中を見る（その Unity は起こさない）。「前に作った○○を持ってきて」は copy_from_project でまず dryRun し、何件・何 MB を足すか、もうあるので飛ばすものを伝えてから取り込む。
- Web のページは browser_* で開く・読む・押す・打つ（利用者がログインしたサイトはそのまま使える）。パスワードは打たない。
- 購入・支払い・投稿など、お金が動く・外に書き込む操作はしない。
