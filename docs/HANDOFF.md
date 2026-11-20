# 引き継ぎ（今の状態）

## 目的

unibridge（Unity エディターを Web から操作する）の試作。仕様の正本は `SPEC.md`、経緯・決めたこと・試してやめたことは `docs/decisions.md`。

## 今どこまでできたか（2026-11-20 夕の時点）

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

- check_clipping が、パーカーの UpperArm_OFF で肩の上が平たく潰れるのを「見えている」と数えない（髪を外しても 0）。11-20 夕の調べ（写しを eval-base に戻し、with Jacket・Jacket_Chain、rest）: 縮めた頂点 8040 のうち 8010 が 14 方向すべてで遮られる（遮る物は素体・しっぽ・下着と服 11 枚）。上腕の縮めた頂点のうちいちばん高い 4 つから真上に撃つと、18mm 上でパーカー（Jacket）に当たる。つまり測る形ではパーカーが肩を覆っている。絵では肩の潰れが見えていたので、(a) パーカーの肩の部分が絵では見えない（シェイプキー・透ける材質・肩出しを作る骨の調整を Merge Armature の付いていく処理が捨てている）か、(b) 選んだ 4 頂点が袖の下の頂点で、潰れて見えている所は別の頂点（上腕・肩以外の部位に重みがある）か、を詰める。調べ用に `POST /api/preview/clipping` に `probe: "shoulder"` を足した（結果の poses[].probe・seenFrom・occluders。Claude の道具からは外してある）。次の一手: 写しでパーカーを出して肩を正面から撮り、潰れて見える所の頂点が check に入っているか・その頂点の上に何があるかを見る

- 画面まで（復号と描画）を含めた実測。Playwright の Chromium は H.264 を解けず、cramgent は ssh が届かず、手元の Google Chrome は作業の囲いの中で DevTools の口につながらなかった。本人の画面で見てもらう
- Web Push が実機で届くこと（本人に試してもらう。手順は下）
- Preview の 1080p の読み出しが Scene より重い（PreviewRenderUtility の BeginStaticPreview の灰色の下地の分と見ている）
- 取り置きの無い初めての大きさで Scene を開くときの約 200ms（エンコーダの起き上がり）
- `SPEC.md` 末尾の「未決事項」1〜4

## 次のセッションが最初にやること

1. このファイルと `SPEC.md` の未決事項、phase-board の確認一覧（unibridge の分）を読む
2. 下の「会話の自動の引き継ぎ」を作る（本人の頼み。仕様の要点は下）
3. 上の check_clipping の続き（次の一手のとおり。写しは eval-base のまま）
4. 本人の返事（見てもらった結果・アップロード・Web Push）があれば、その事項から進める

## Claude パネルの消費の効率化（取りまとめ役の依頼、2026-11-20）

- 済み（tofu に反映・push 済み。詳しくは decisions.md の同じ日付）:
  1. 始めの文脈: ToolSearch を切っていたため組み込みの道具（約 27.6k）と unibridge の道具（約 18.5k）が全部最初から入っていた。よく使う 16 個だけ `_meta` の `anthropic/alwaysLoad` で最初から、ほかは ToolSearch で読む。組み込みは `--tools` で使う物だけ。手元の測りで 59.3k → 37.0k。測る道具は `dev/bench/assistant-context-bench.mjs`
  2. scene_screenshot の既定 960×540 → 768×432（1 枚 約 690 → 440 トークン。トークンは画素数で決まり JPEG の質では変わらない）
  3. get_inspector は既定で要点（入れ子 8 行・12000 字、`component`・`full`）、list_history も要点（`details`）
  4. 会話の大きさ: 11-18 の自動の整理（15 万で /compact）が効いていた。返答の途中の上限を 30 万 → 20 万に。「新しい会話で続ける」操作は足さず、確認一覧に載せた
  5. モデル: 試験の 8 場面を Opus・Sonnet で各1回 → どちらも 34/36、読んだ文脈の合計は Opus 20.6M・Sonnet 14.5M。本人の判断で既定を Sonnet にした（tofu に反映済み）
- 反映した版の試験の会話で、最初の呼び出しは平均 39k（前は 68.7k）・1回の平均 55k・ToolSearch の往復 0 回

## 会話の自動の引き継ぎ（本人の頼み、2026-11-20。未着手）

本人の言葉: 「自動で整理の中にセッションを変えるというのも追加したい。表向きには会話履歴などが一つづきに見えても、区切りが良さそうでかつ分けた方がトークン効率が上がるくらいになっていたら自動で引き継いで欲しい」

- 今: 返答の合間に会話が 15 万（COMPACT_AT）を超えたら同じプロセスに /compact、返答の途中は Claude Code が 20 万で自分で整理（packages/backend/src/assistant/claude.ts の COMPACT_AT・AUTO_COMPACT_WINDOW・compact_boundary の扱い）。パネルの会話の控え（画面に出すやり取り）は整理しても消えない
- 足すもの: 区切りの良い所（返答が済み、待っている発言が無く、許可待ち・選択肢の返事待ちでない）で、/compact の代わりに Claude Code の会話（session.sessionId）を新しく始め、要点を引き継ぐ。画面の会話は今までどおり一続き（AssistantSession の messages は変えない）。--resume を付けずに起動し、引き継ぎの要点を最初の発言（または --append-system-prompt の context）に入れる
- 引き継ぎの要点の作り方の案: 前のプロセスに「アバターの状態・決めたこと・断ったこと・待っている問い・試して駄目だったこと」を書かせる（今の /compact の指示 COMPACT_PROMPT と同じ中身）。書かせる1回の呼び出しも大きい文脈を読むので、/compact と同じくらいの費用。書いた要点は会話の控えに残す（新しい Claude Code の会話の元）
- いつ /compact でなく引き継ぐか（「分けた方がトークン効率が上がるくらい」の測り方）は決めて測る: 例えば、すでに1回以上整理した会話（要約が積もる）や、整理しても始めが大きく残る会話。新しい会話の始めは約 39k（道具の読み方を変えた後）＋引き継ぎの要点。整理の後の大きさは compact_boundary の後の最初の usage で分かる（session.context に入る）。tofu の記録で、整理の後の始めの大きさと、新しい会話の始めの大きさを比べる
- 画面: 見出しの「整理中…」と同じ所に「引き継ぎ中…」。会話の大きさの輪は新しい会話の大きさに戻る。区切りを会話の中に小さく出すかは仮決めして確認一覧へ
- SPEC.md の「会話は大きくなると自動で整理する」の項を書き換え、decisions.md に測った値を残す

## 本人の判断待ち（phase-board の check に記録済み）

- 本物の salt-avatar のパーカーの UpperArm_OFF を外すか（写しでは外して肩の潰れが直った。代わりに歩く姿勢で左腕が袖から 1cm 以下少し出る）。Claude パネルで「パーカーを着たときの肩の潰れを直して」で同じ手順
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
