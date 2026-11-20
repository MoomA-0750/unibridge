# 引き継ぎ（今の状態）

## 目的

unibridge（Unity エディターを Web から操作する）の試作。仕様の正本は `SPEC.md`、経緯・決めたこと・試してやめたことは `docs/decisions.md`。

## 今どこまでできたか（2026-11-20 昼の時点）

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

- check_clipping が、パーカーの UpperArm_OFF で肩の上が平たく潰れるのを「見えている」と数えない（髪を外しても 0）。11-20 夕の調べ: 写しを eval-base に戻し、with Jacket・Jacket_Chain で rest・arms_down を測ると hiddenChecked 8040 のうち coveredRay 8040（縮めた頂点が全部「遮られている」）。肩だけでなく全部なので、閾値（14 方向中 4）より、遮る物の中に体を覆う何かがあるか、光線の始点が体の内側にある疑い。測る処理に内訳（seenFrom: 何方向から見えたかの数の表、occluders: 遮る物の名前）を足した（commit 済み・tofu には未反映。コンパイルは手元の csc で通った）。次はこれを tofu に入れて同じ測りを流し、occluders に余計な物が無いか・seenFrom がどこに寄るかを見る

- 画面まで（復号と描画）を含めた実測。Playwright の Chromium は H.264 を解けず、cramgent は ssh が届かず、手元の Google Chrome は作業の囲いの中で DevTools の口につながらなかった。本人の画面で見てもらう
- Web Push が実機で届くこと（本人に試してもらう。手順は下）
- Preview の 1080p の読み出しが Scene より重い（PreviewRenderUtility の BeginStaticPreview の灰色の下地の分と見ている）
- 取り置きの無い初めての大きさで Scene を開くときの約 200ms（エンコーダの起き上がり）
- `SPEC.md` 末尾の「未決事項」1〜4

## 次のセッションが最初にやること

1. このファイルと `SPEC.md` の未決事項、phase-board の確認一覧（unibridge の分）を読む
2. 上の check_clipping の続き（内訳を足した処理を tofu に入れて測る。写しは eval-base に戻してある）
3. 取りまとめ役からの追加の依頼（下の「Claude パネルの消費の効率化」）に取りかかる
4. 本人の返事（見てもらった結果・アップロード・Web Push）があれば、その事項から進める

## Claude パネルの消費の効率化（取りまとめ役の依頼、2026-11-20。本人の依頼に基づく。未着手）

取りまとめ役が tofu の会話の記録（%USERPROFILE%\.claude\projects、直近48時間）を集計した結果:
- パネルの会話は始めた時点の文脈がどれも約 69k トークン（システムプロンプト・道具の定義・設定やスキル）
- 最大は salt-avatar の会話 8676276e（11-18 04:26〜23:08）: 770 回・文脈の中央値 179k・最大 655k・画像 245 枚（scene_screenshot 212 回）、tofu の分の約 77%
- get_inspector の結果が1回 30k 字前後、list_history も 23k 字
- 評価の会話（salt-avatar-eval）は1本 40 回前後・画像 30〜75 枚

やること（変える前と後を、始めの文脈・1回の呼び出しの文脈・画像1枚のトークンで測って比べる）:
1. 始めの 69k の内訳を調べて減らす（設定・CLAUDE.md・スキル・プラグイン・MCP の道具の数と説明の長さ。--setting-sources・--strict-mcp-config、道具の説明を短く、使う場面の少ない道具は後から読み込む）
2. scene_screenshot など画像を返す道具は既定で縮めて返す（長辺の上限・JPEG の質。細かく見たいときだけ大きくする引数）
3. get_inspector・list_history などの大きい結果は既定で要点だけ、続き・全部は引数で
4. 会話が長くなったら（例: 150k 超）パネルに文脈の大きさを出し、要点を引き継いで新しい会話にする操作を勧める（自動で切り替えるかは仮決めし、確認一覧へ）
5. 既定のモデル（今は Opus）を作業の種類で Sonnet に替えるかは、案と測った差を添えて確認一覧へ
- 直したら tofu に入れ、commit と push をしてよい（本人の了承）。評価の会話の記録など長いものはサブエージェントに読ませる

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
