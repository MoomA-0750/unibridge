# Findings — 通常のアバター改変をWebUIだけで最後まで通す

検証用プロジェクト: `~/Documents/git-cloned/kaihen-e2e`（画面の「新規プロジェクト」で作成。Avatar）。
ブラウザは Playwright（1280x860）。手順の一覧は `context.md` 1章。

## 通しの記録（手順ごと）

| # | 手順 | 結果 | 備考 |
|---|---|---|---|
| 1 | プロジェクト作成 | △ 作れたが**画面が「作成中…」のまま戻らない** | E1 |
| 2 | パッケージ追加（MA・lilToon・FaceEmo） | ○ 検索をまたいで選んだまま「3件インストール」できた | NDMFは依存で入った |
| 3a | unitypackage のアップロード | ○ | 1つずつしか選べない（`<input type=file>` に multiple が無い）。見た目の指摘としてまとめ待ち |
| 3b | unitypackage のインポート | ✕→○ 口が無かった（E2）。作ったら**1件も入らないのに成功と言った**（E3）。直して Plum 195件・衣装3件 | `e6755ab` |
| 4 | シーン作成 | ○ `Assets/Scenes/Kaihen.unity` を画面から作れた | |
| 5 | アバターをシーンに置く | ✕→○ 一番上に置けなかった（E4）。選択するとツリーが7pxに潰れた（E5） | `5c416b6` |
| 6 | 衣装をアバターの子に置く | ○ | |
| 7 | Setup Outfit | △→○ 実行できるが**保存されず、常駐の起動し直しで黙って消えた**（E6）。実行後もInspectorが古いまま（E7） | `21775f0` `b046c35` |
| 8 | 元の服を隠す | ✕→○ GameObjectの有効/無効を書けなかった（E8） | `b046c35` |
| 9 | 素体のBlendShape | （既存機能。未実施） | |
| 10 | MA Create Toggle for Selection | ○ `E2E_Outfit OFF`（Object Toggle / Menu Item / Menu Installer）ができ、保存できた | |
| 11 | FaceEmo/New Menu | ○ 保存後に「保存していません」が残る矛盾（E9）を直した | `20a96f8` |
| 11' | GUIモードへ切り替え | ✕→○ `.env` でしか選べなかった（E10） | `ae9c908` |
| 12 | FaceEmo の窓（対象アバター → Launch → 表情） | 進行中。Enter を送れない（E11） | |
| 13 | Apply to Avatar | ✕ 見込み: 確認ダイアログ（`ShowModalUtility`）の中は押せない（E12） | |

## E1. プロジェクト作成のSSEがgzipされ、画面に1バイトも届かない

- 症状: 作成は7分で完了（ログパネルには「完了」）。画面は「作成中…」のまま、進捗も1行も出ない
- 確認: `curl -sN -H 'Accept-Encoding: gzip' -D - localhost:3000/api/projects/create` の応答ヘッダが
  **`Content-Encoding: gzip`**。ジョブ・ログのSSEには `Content-Encoding: identity` が付いていたが、
  `routes/projects.ts`（作成・clone・watch）と `routes/vpm.ts`（6本）には付いていなかった
- 2026-08-02 にジョブ側で直した原因と同じ（記憶 `sse-not-arriving-check-encoding-first`）
- 直し方: `routes/sse.ts` の `streamSSEUnbuffered` に3行をまとめ、projects/vpm の全SSEをこれにした
- VPMのインストールは数秒で終わるので終了時のフラッシュで届いていた（症状が出ていなかっただけ）

## E2. unitypackage を取り込む口が無かった

- ジョブ `package-import` と Unity 側 `ImportPackage` は在った。route も画面も無かった
- 足したもの: `POST /api/files/import-package`（プロジェクト内・拡張子・存在を入口で確かめる）と、
  Files パネルの `.unitypackage` の行の「取り込む」

## E3. ★`ImportPackage` は**1件も取り込まないまま成功を返していた**（作った当初から）

```
[UnibridgeTools] Package imported: …/Plum_v.1.0.1.unitypackage   ← 出る
Asset Pipeline Refresh … Imports: total=0                        ← 何も入っていない
ls Assets → Editor Scenes                                         ← 空のまま
```

- `AssetDatabase.ImportPackage(path, interactive:false)` は batchmode でも**次のエディタ更新に予約して戻るだけ**
- 直後の `Done(0)` と、起動側が付ける `-quit` で、取り込む前に Unity が終わる
- 画面には「取り込みました」が出る＝**画面が嘘をつく**
- 直し方: `-quit` を付けない既存の仕組み（`selfExits`。アップロード用に在った）を使い、
  `importPackageCompleted / Failed / Cancelled` を受けてから `EditorApplication.Exit`。
  `onImportPackageItemsCompleted` の件数が0なら失敗にする。保険として30分のタイムアウト

## 踏んだ罠（運用）

- **ジョブ実行中に backend のコードを保存した。** `tsx watch` が再起動し、BullMQが
  実行中のジョブを stalled として再実行 → 生き残っていた1つ目のUnityとロックで衝突し、
  2つ目は `exit 134`（"Multiple Unity instances cannot open the same project"）。
  README「止めるときの注意」に書いてある通りのことが起きた。製品の不具合ではない
- **ブラウザのリストを読み込む前にクリックして空振りした。** 一覧の表示を待ってから押す
- セッションが切れたとき、セッションの子として起動していた `pnpm dev` も一緒に落ち、
  起動途中のUnityも道連れになった。夜間の長い実測では `setsid nohup` で切り離して起動する

## E4〜E12（手順5以降）

- **E4** 追加の欄が「選択中の配下」しか無く、空のシーンへアバターを置けなかった。parentId 空＝ルート
- **E5** `overflow-y:auto` のツリーが flex で高さ0まで縮み、選択すると7pxになった（26行あるのに見えない）
- **E6** メニュー実行の結果は常駐のメモリにしか無い（F3）。常駐が起動し直しただけで Setup Outfit の結果が消えた
  （衣装のコンポーネント 3→1、`Armature.1`→`Armature`）。「保存していない」の注記はルートが増えた時しか出なかった。
  → 「シーンに保存」ボタン（`scene-save` / `SaveOpenScene`。開き直さない。保存前を履歴に控える）
- **E7** メニュー後に取り直すのは「ルートが増減した時」だけで、Inspector は取り直さなかった
- **E8** GameObject 自身の欄（`m_IsActive` / `m_Name`）を書く口が無かった。componentIndex -1 で既存経路に乗せた
- **E9** ルートが増えるメニューでは注記が2つ出て、保存後も「保存していません」が残った
- **E10** GUI常駐は `UNITY_DAEMON_MODE` でしか選べなかった。一時切替（保存しない）にした。**朝の確認一覧に積んだ**
- **E11** EditorWindows パネルの入力はクリックとスクロールだけ。`ObjectSelector` の確定に Enter が要る（F32-3）
- **E12** FaceEmo の Apply は確認・完了の窓を `ShowModalUtility` で出す（`OptoutableDialog`）。
  モーダル中はそれを出した入力ジョブが Unity の中で止まっており、撮る・押すは再入ガード（F28-3）と
  ジョブキュー（同時実行1）の後ろに回る。使えるのは `/escape-modal`（＝キャンセル）だけ

## E13〜（FaceEmo の窓まわり。2026-10-05 04:30〜）

- **E13** Linux の GUI 常駐（`-force-glcore`）で撮った絵が上下逆さま。`GrabPixels` が反転して届くのは
  UV原点が上の API（Metal 等）だけ。`SystemInfo.graphicsUVStartsAtTop` のときだけ戻す（`09c3be5`）
- **E14** 常駐を止めるとき Unity 本体の pid だけ SIGKILL していたので、子（UnityShaderCompiler・
  unityhub-bin。pgid = 本体の pid）が孤児で残り、**ロックファイルを持ち続けて二度と開けなくなった**。
  `StartDaemon` を含まないので「人のUnity」扱いで断られる。→ グループごと落とす／長の居ない子は片付ける
- **E15** ページを開いた瞬間の自動撮影が常駐を起こしている最中だと、モード切替が 409 で断られた。
  断らずに上書きを入れ、次の要求で入れ替わる形にした
- **E16** ★モーダル中の通り道（`PumpModalPassthrough`）。脱出フックと同じ UIElements スケジューラの tick で、
  窓の一覧・撮影・入力だけを入れ子で実行する。backend は `inModal` を見て `chain` を飛ばす。
  実測: FaceEmo の「プリセットを追加しますか？」(OptoutableDialog) を**撮って「Add」を押せた**。
  閉じた瞬間に止まっていた入力ジョブが完了し、7表情（LeftHand Fist/Open/Point/Victory…）が入った
- **E17** ただしツールの `GetWindow<T>()` で出たダイアログは **DockArea** に載り、撮れない（F22-8 の門）。
  **先に同じ型を浮かせて開いておく**（F23-3）と、ツールはその窓を使い HostView のまま撮れた
- **E18** 画面側の取りこぼし: (a) モーダル中は一覧の Capture が押せない (b) 自動で選ぶのは「押す前に無かった窓」
  なので先に浮かせた窓を拾えない (c) 脱出（`/escape-modal`）は「手が空いていたときに無かった窓」しか閉じないので、
  先に浮かせたダイアログは閉じられない（closed:0） (d) 画面にダイアログを閉じる出口が無い
- **E19** 前面（`EditorWindow.focusedWindow`）は Xvfb の下では動かず、ダイアログが出ても押した窓のままだった。
  ダイアログは「押した窓以外で、押す前に無かった窓か、題名が変わった窓」で選ぶ（先に浮かせた窓は、
  ツールが使うと題名が型名からツール名に変わる）。続けて出るダイアログは、閉じた直後に同じ規則で拾い直す
- **E20** FaceEmo の Apply は 3枚（接頭辞の確認 → 適用の確認 → 完了）。先に浮かせる窓は**出る枚数だけ**要る
  （ツールはダイアログのたびに `GetWindow` し、閉じた窓は消える）。画面に「浮かせて3枚用意する」を置いた
- **E21** ツールの窓で押した結果（FaceEmoPrefab 等）には保存の口が無かった → Hierarchy に未保存の表示と保存を常設
- **E22** 表情エディタ（FaceEmo の PropertyEditorWindow / PreviewWindow）も `GetWindow` で開くので、先に浮かせれば撮れる。
  シェイプキーの数値欄は文字を受け付けず（受け取り0件）、**つまみのドラッグで値が入った**（25 → 93.8）。
  画面に「なぞるとドラッグ」を足した（スマホでは絵の上の一本指スクロールを止める。朝の確認に積んだ）
- **E23** 押したのは数値欄ではなく右隣の「x」（シェイプキーを Clip から外す）だった。テスト用の `F_angry_1.anim` から
  `eye_jito_2` が消えている（kaihen-e2e の中だけ。Plum の配布物は無傷）
- **E24** ★**新規 Clip（`SaveFilePanelInProject`）は試していない。** ネイティブのファイル保存ダイアログは
  `DisplayDialog` と同じく GUI 常駐ごと止めると見込まれ（UIElements のスケジューラも回らない）、
  凍結監視が 12分後に強制終了するまで戻らない。表情は「既存 Clip の割り当て ＋ 表情エディタで編集」で作れた
- **E25** 選択中のプロジェクトのスクリプトが古いだけで「自動配置に失敗」と出て「Unityで開く」が消えていた
  （配布元を更新すると次のUnity操作まで抜けられない）。一覧でも選択時と同じ配置をかける
- **E26** シーンの一覧を読む前の空配列を「シーンがありません」と表示していた（読み込みが遅いと見える）

## 通しの記録（手順9以降の追記）

| # | 手順 | 結果 |
|---|---|---|
| 12 | 表情（パターン追加 → プリセット7表情 → Clip 割り当て → 表情エディタでシェイプキー） | ○ 画面から。Clip の新規作成だけは不可（E24） |
| 13 | Apply to Avatar（3枚のダイアログ） | ○ 画面から。先に浮かせる必要あり（E17・E20） |
| 13' | 結果をシーンに保存 | ○ 未保存の表示から（E21） |
| 9 | 素体の BlendShape | 未実施（既存機能。今回は触っていない） |
| 14 | 確認（Play）・アップロード | 未実施（VRChat へのログインが要る。既存機能） |

最終的なシーン（`Assets/Scenes/Kaihen.unity`）: Plum の下に E2E_Outfit（MA Outfit Root / Mesh Settings、
Armature.1 に Merge Armature）・E2E_Outfit OFF（Object Toggle / Menu Item / Menu Installer）・FaceEmoPrefab、
ルートに FaceEmo（ランチャー）。元の服 `Costume_Dress` は無効。

## 衣装について

別売りの衣装が手元に無かったので、`Plum.fbx` から服のレンダラ（`Costume_*`）と Armature だけを残した
プレハブを別GUID・別パスで書き出した（`E2E_Outfit.unitypackage`。作ったスクリプトは scratchpad の
`outfitproj/Assets/Editor/MakeOutfit.cs`）。構造は本物の衣装と同じだが、マテリアルはシェーダーが
解決できずマゼンタになる（製品の問題ではない）。**本物の衣装（別のボーン名・別FBX）では試していない。**

## 本物の衣装・髪で（2026-10-05 昼。B16 Violet Chain Preppy / Milk Tea Twintails）

- **E27** BOOTH の zip を上げても「ダウンロード」しか出ず、手元で展開しないと進めなかった → zip の中の
  .unitypackage を取り出して順に取り込む（yauzl。取り出し先はプロジェクトの外、取り込み後に消す）。
  マテリアル 192件 → Plum 用 13件 → 髪 97件を画面から取り込めた（`6d9e794`）
- **E28** 衣装（Plum_Purple）は 配置 → Setup Outfit → 保存 がそのまま通った。プレビューで体に沿っていた
- **E29** 元の服を隠すのが1点3手だった → Hierarchy の行にチェック（1点 約1.2秒・1手）（`260f90c`）
- **E30** メニュー結果のカードは、Hierarchy 側で保存されても「まだ保存していません」と言い続けた（`3e00169`）
- **E31** 削除確認が「取り消せません（Gitで戻す）」と言っていたが、履歴パネルから戻せる（`3e00169`）
- **E32** ★髪は Hips の無い Armature（Armature/Head）で、**MA の Setup Outfit の対象外**（batch では NRE、
  GUI なら MA のエラー窓）。MA Bone Proxy（Bone Reference = Head / As Child At Root）を
  Add Component と Inspector だけで付けられた。NDMF の手動ベイク後も位置は同じ（二重にならない）
- **E33** プレビューの視点はストリーム中だけ動かせ、拡大の中心は体の中央なので頭を見るのに迷った →
  「選択中のものに寄せる」（`e3d1ac6`）
- **E34** Chocolat 版の髪は Plum の頭では前髪が見えない（帽子を外しても額が出ている）。
  髪のルートの位置・大きさの合わせ込みは未了。**本人に続けるか確認中**
- **E35** メニュー失敗文に日本語が混ざっていた（`a35842e`）
- 未解明: 行のチェックで7点外した直後、常駐が「Kaihen に未保存の変更あり」と言った（保存後は再現せず）
- **E36** ショコラ → プラムのスケールは **×1.051**（Plum 同梱 `scale.png`。プラム・ショコラ・シフォン・ライムは共通素体）。
  髪のルートを 1.051 にし、Bone Proxy は As Child Keep World Pose にした。それでも前髪が額にめり込んでいた
  （共通なのは首から下で、顔のメッシュはアバターごとに違う）。髪の Head ボーンを 1.06 → 1.10 にすると前髪が
  額から出てくる。最終的な合わせ込み（前へずらす等）は見た目の好みなので本人に委ねた。
  画面での「Inspector で数値 → 保存 → 選んで寄せる」は1回約30秒

## アップロードまで（2026-10-05 午後）

- **E37** ★新しいプロジェクトは必ず `not_logged_in` で止まる（SDKの資格情報は製品名ごと。
  `~/.config/unity3d/DefaultCompany/<製品名>/prefs`）。これまでの道は「ホストでUnityをGUIで開いて
  Control Panel から」だけ → アップロードの画面にログイン欄（ID・パスワード → 2FAコード）を足した（`f0b5dec`）。
  パスワードはRedis・ログ・履歴・引数に載せず、0600のファイルでUnityに渡して読んだら消す
- **E38** ログインが「Response was null」で落ちた。SDKは ID/パスワード付きのリクエストに
  `ApiCredentials.GetTwoFactorAuthTokenCookie()` を無条件で足すが、`Load()` 前は null（Control Panel は
  `InitAccount` で必ず `Load()` を呼ぶ）。IL は Unity 同梱 Mono の `ikdasm` で読めた（`255a97d`）
- **E39** GUIモードのUnityが Unity Hub を裏で起こし、Hub が標準出力のパイプを握ったまま残って
  **ジョブが永久に終わらない**。本体の終了後10秒で出力を閉じる（`255a97d`）＋ Hub を止める（`0dd8188`）
- **E40** 失敗表示とログイン欄がパネルの一番下に出て見えず、「何も起きない」に見えた → 自動スクロール（`99c03d9`）
- **E41** 2FAコードを送っても黙って失敗（自分の待ち処理の間引きの誤り）（`13cc0e1`）
- **E42** ★本物の衣装・髪で SDK の検査に1件（Streaming Mip Maps の無いテクスチャ）。Control Panel の
  「Auto Fix」相当が無かった → 記録を作る前に検査し、問題と「自動で直す」を出す（SDKの
  `Issue.fixThisIssue` をそのまま呼ぶ）（`c65fe31`）。直して下調べから自動でやり直せた
- **E43** アップロード成功: `avtr_29f836ab-e54c-4df5-a17c-e6f74fbedd78`（Private、「unibridge e2e test」、
  52.5MB、ビルド148秒・送信70秒）。結果欄がシーン上の名前（Plum）を VRChat の名前のように出していた（`0dd8188`）
- 未解明: 本番の前に常駐Unityが「起動した直後に通信失敗 → 起動し直し」を1回挟み、その間 backend の
  API が 408 を返した（後ろのジョブが8分詰まった）

## ツールの窓を本物の部品で描き直す（2026-10-05 夕。案A: 描画の横取り）

- **E44** FaceEmo の窓は外枠だけ UI Toolkit（uxml 6）、中身は IMGUI（TreeView 13・ReorderableList 3）。
  UI Toolkit の木を写すだけでは主要部分が取れない → IMGUI の描画を Harmony で横取りする方式にした（`51daa8c`）
- **E45** ★`GUIStyle.Internal_Draw` に差すと**何も拾えない**（17バイト。呼び出し元に埋め込まれ、差す前に JIT 済み）。
  行き着く先の大きい方に差す: private `Draw`（7引数・142バイト）/ `DrawWithTextSelection` / `DrawPrefixLabel` /
  `GUI.DrawTexture`（internal・12引数）。IL は Unity 同梱 Mono の `ikdasm` で読んだ
- **E46** UI Toolkit の Toggle の右側の文字は `label` ではなく `text`。文字の無い Button はアイコン。
  Slider は値の幅が分からないので絵を切り抜いて置き、押した点・なぞった跡を送る
- **E47** 実測（FaceEmo 1.7.0）: Inspector を描き直して「Launch FaceEmo」を押して起動 → メイン窓（1068x784、141件）を
  描き直し。チェックボックス・名前の欄（連続編集も）・Thumb Width のスライダーが Unity 側に反映された
- **E48** テキスト欄: 押すと全選択されるのは**フォーカスが無いときだけ**。直前に同じ欄を編集していると後ろに足された →
  `SelectAll`（エディタのコマンド。OSに依らない）を挟む。Enter と blur の両方で確定を送ると2回打っていた
- **E49** 描き直した領域が親の flex に縮められて下の帯が消えていた（`flex-shrink: 0`）
- 未対応: ポップアップ（押すと別窓の GenericMenu が出る）、並べ替えのドラッグ（RL DragHandle）、
  ToggleLeft の文字を押しても切り替わらない（箱と文字が別の要素）。Unity 側のスクリプトを変えると浮かせた窓が消える

## プレビューの大きさと、遠くから使うときの転送（2026-10-05 夜）

- **E50** プレビューは常に16:9で頼んでパネルの幅に縮めていた → 枠の実寸の縦横比で頼み、枠いっぱいに出す。
  画素数の上限は 960x540 相当のまま（`0784e0c`）
- **E51** ★遅さの主因は「1枚頼んで届くのを待つ」の繰り返し。遅延を足した中継（自作の Python）で実測:
  往復100ms 6.3fps / 200ms 3.8fps → 押し出し型のストリーム（`52559d3`）で 200ms でもドラッグ中 7.9fps
- **E52** 押し出し型でも、視点の更新を1件ずつ送ると 1÷往復時間 fps に戻る（同じ視点の絵は送らないため）。
  重ねて送り、通し番号で追い越しを捨てる。受け取り待ちの上限が小さい（2）と 上限÷往復時間 で頭打ち → 6
- **E53** ツールの窓の絵は、要素の一覧と一緒のときは JPEG（切り抜きにしか使わない）。回線上 97KB → 45KB
- **E54** ★GUI モードの常駐ではプレビューが **1fps** まで落ちる（batch は16fps）。
  当初は節電（Interaction Mode）を疑い、本人の了承を得て「常駐の間だけ No Throttling にして戻す」を入れたが
  **変わらなかった**。GLib のループを受信スレッドから起こす（`g_main_context_wakeup`）、`QueuePlayerLoopUpdate`
  も効果なし（ツールの窓の撮影は有り無しとも 0.5〜0.9秒）。どれも外した。
  本当の原因は **Unity の中で1枚描く時間**: GUI 0.6〜1.1秒 / batch 30〜45ms。GUI の常駐は Xvfb 上の
  `-force-glcore` で、ログに `Renderer: llvmpipe`（CPU のソフトウェア描画）。Xvfb が DRI3 非対応で Vulkan が上がらない
  （`graphics.ts`）。→ プレビューは batch で見る。GUI はツールの窓を使う間だけにする
- 未解明: この日2回、マシンごと再起動していた（GUI の Unity＋ブラウザ＋開発サーバーの負荷の時間帯）。原因は追えていない
- `tsx watch` が変更に反応しなくなったことが1回あった（開発サーバーの起動し直しで戻った）

## batch のまま（画面なしで）ツールの窓を扱えるか（2026-10-05 夜。調査）

調査用スクリプト（試験用プロジェクトにだけ置いて消した）で、batch・`-force-vulkan` の Unity から確かめた。

- **E55** batch で `EditorWindow.GetWindow` / `Show` を呼ぶと**プロセスごと落ちる**（Vulkan: No DRI3 → 表示先を作れない）
- **E56** ★ツール独自の Inspector（IMGUI の `OnInspectorGUI`）は、batch で**画面なしに描いて記録し、押せる**。要ったこと:
  - `GUIUtility.CheckOnGUI` を素通り（`guiDepth` はエンジン本体の値で 0 のまま。差し替え不可）
  - `Event.get_current` を差し替え（`guiDepth==0` だと null を返す）
  - 描画の行き着く先（GUIStyle の Draw 3つ・GUI.DrawTexture）を飛ばす（描くと Vulkan が落ちる。記録は取れる）
  - `GUIUtility.BeginContainerFromOwner(持ち主)` / `EndContainer()` で挟む（無いと回ごとに ID がずれ、クリックが成立しない。
    IMGUIContainer と同じやり方）
  - `BeginGUI` / `BeginArea` のあとにマウス位置を入れ直す（(0,0) に戻る）
  - 実測: FaceEmo のランチャーの Inspector を39件で記録（GUI と同じ中身）、「Launch FaceEmo」を押してランチャーが動いた
- **E57** ★ツールが窓を開く場合は、`EditorWindow.Show` 系（13個）を横取りして本物の窓を作らせず、`rootVisualElement` を
  `EditorPanel.FindOrCreate(窓)` の panel に載せて `ValidateLayout()` すると、**GUI と同じ配置**になる。
  FaceEmo のメイン窓（UI Toolkit 22件・IMGUIContainer 7つ、うち表情の一覧から36件）を batch で記録できた。
  取れなかった: パターンのツリーの行の文字・プリセット・WD 設定（未調査）
- 残る課題: UI Toolkit の部品への入力（panel にポインタのイベントを送る）、ツールのモーダル（`ShowModal` は呼び出し元を
  待たせる前提。batch では入れ子でこちらの要求を回しながら閉じるまで待つ必要がある）、`EditorUtility.DisplayDialog`
  （batch では即座に既定の答えを返す＝確認が勝手に通る危険）、窓の `OnGUI`（純粋な IMGUI の窓）

## batch のまま FaceEmo を最後まで（2026-10-05 夜。仮の窓の仕上げ）

FaceEmo の起動 → プリセットの追加（確認ダイアログ）→ 一覧のチェック → Apply（確認3つ）を、batch のまま
WebUI から通せた（画面からは起動・プリセット追加・ダイアログの Add/Cancel を目で確認）。

- **E58** ★窓が無いと、エンジン本体の「マウスの絶対位置」は (0,0) から動かない（入れる口も無い）。切り抜きは
  その点を含むときだけ有効で、無効の中ではマウスのイベントが Ignore になる。さらに切り抜きの座標の付け替え
  （`GUIClip.Clip`/`Unclip`）も素通しになる。結果、スクロール領域の中と後ろの部品が押せなかった。
  **親の切り抜きに「押す点を (0,0) に移す」平行移動を描画と入力の両方に入れる**
  （`Internal_PushParentClip(render, input, rect)`）と、エンジンが各切り抜きで正しく計算する。
  マウスや Ignore をこちらで書き換える案は、Event.type がエンジン側で Ignore を返すので効かなかった
- **E59** 仮の窓には入れ物（`m_Parent`）が無く、`EditorWindow.Close` が例外で窓が残る（ダイアログの OK が効かない）。
  横取りして壊す。**描いている途中で壊すと** "the GUIStateObj is deleted" になるので描き終わってから
- **E60** GUILayout の群は `Stack` の派生（`GenericStack`）。`Clone()` は素の Stack を返し、入れ子のモーダルの後に
  戻せなかった。同じ型で複製する
- **E61** ★`GUILayout.BeginArea` は Layout のとき**幅0の群**を作る。その中で `GUIClip.visibleRect` を読む部品
  （TreeView の行の幅）が幅1で組まれ、FaceEmo のパターン一覧が行の中身を描かなかった（FaceEmo の「初期配置の回避策」が
  未初期化のまま止まる）。IMGUIContainer と同じく**入れ物ごとの LayoutCache ＋ `LayoutFromContainer`** で組む
- **E62** テキスト欄の「編集中か」（`RecycledTextEditor.IsEditingControl`）は `GUIView.current.hasFocus` を読む。
  窓が無いと null で例外になり、欄を押したあと Inspector の見出しが消えた。画面なしの間は差し替える
- **E63** ★ツールは描くたびに UI Toolkit 側の大きさを変えることがあり、撮った直後でも Unity の更新の合間に配置が動く
  （FaceEmo を開いた直後の1枚目と2枚目で Add が 33 ずれ、画面から押すと空振りした）。**押すときに部品の目印
  （種類・文字・位置）を送り、Unity 側で今の配置の同じ部品に合わせて点をずらす**。見当たらなければ押さない
- **E64** Node の fetch（undici）は応答のヘッダを**5分**しか待たない。設定のタイムアウト（11分）より先に
  "fetch failed" で切れ、常駐まで止めていた（窓から重い処理を走らせたとき）。常駐への要求は http で送る
- **E65** ツールが窓の幅より広く組むことがある（FaceEmo は幅1000の窓に 1047 まで）。仮の窓は大きさを変えられない
  ので、画面ではみ出した部品まで含めて縮める
- 未対応: `EditorUtility.DisplayDialog` は横取りして仮の窓で出す（試験用メニューで Yes/No が正しく返るのを確認）が、
  FaceEmo 以外のツールでは未確認。FaceEmo の「新規 Clip を作る」（ネイティブの保存ダイアログ）は batch でも未対応

## GUI/batch の切り替えを「batch で扱えないときだけ」に（2026-10-06 夜中）

- **E66** ★batch では Undo が働かない（`Undo.GetCurrentGroup()` が 0 のまま）。Undo を通す変更
  （`SerializedObject.ApplyModifiedProperties`・`Undo.RecordObject`）でもシーンの `isDirty` が立たず、
  立つのは `EditorUtility.SetDirty` だけ。印が無いと常駐を止めたときに変更が**黙って消える**
  （Inspector で変えた名前が、モードの切り替えで消えた）。その口はエンジン本体にあり Harmony で差せない
  （"Methods without body cannot have prefixes"）。`EditorUtility.GetDirtyCount` は batch でも
  値が変わったときだけ増えるので、シーンのオブジェクトとコンポーネントの変更回数の合計と数を2秒ごとに見て、
  変わっていれば印を立てる。保存したら基準を取り直す（`sceneSaved`）。撮影・階層の読み込みでは立たない
- **E67** 確定してから反映する文字欄（`DelayedTextField`。Inspector の名前）は、
  `EditorGUIUtility.HasCurrentWindowKeyFocus`（GUIView.current。窓が無いと false）を見て確定しなかった。
  打った文字は欄に見えるので「変えられた」と見誤った（実際の名前は変わっていなかった）。
  さらに確定は**文字の '\n'** で起きる。本物の Enter は「キー Return」と「文字 '\n'」の2つを出すので、
  両方送る
- **E68** Harmony のこの版では `object[] __args` が使えない（"does not contain a valid index"）。位置で受けるなら `__0`
- **E69** モードの切り替えは常駐を止める。未保存のシーンがあると変更が消えていた（既存の不具合）。
  backend は未保存があると断り（`unity_mode_unsaved_scenes`）、画面は scene-save（履歴に控え）してから頼む
- **E70** Next.js の中継（rewrites）は既定で**30秒**しか待たない。Unity の起動を挟む同期の要求（窓の一覧・撮影）は
  GUI でも batch でも30秒を超えて "socket hang up" になった。`experimental.proxyTimeout` を15分に
- **E71** 起動の直後には通るときでも一度 `[Licensing::Module] Error: Access token is unavailable` が出る。
  これを拾って、コンパイルエラーで止まったのに「ライセンスが無効」と案内していた。あとで認証が通っていれば
  ライセンスのせいにしない
- 自動の切り替え: Unity が仮の窓を使えないと断ったとき（`needs-gui:` の目印）だけ、画面が1回 GUI へ切り替える。
  実測: 仮の窓をわざと失敗させて窓を開こうとすると、未保存のシーンを保存（履歴に「モードを切り替える前」）→
  GUI で開き直し → 窓の一覧まで、赤いエラー無しで通った。FaceEmo は batch のまま扱えるので、普段は切り替わらない

## batch だけで新規プロジェクトから通した（2026-10-06 夜中。4段目）

新規プロジェクト（batch-flow）→ パッケージ（MA・FaceEmo・lilToon）→ Plum と衣装（B16 の zip）の取り込み →
Plum と衣装をシーンへ → Setup Outfit → 保存 → FaceEmo（New Menu → Inspector の窓で Target Avatar を ◉ で
選ぶ → Launch → パターン追加 → プリセット → Apply・確認3つ）→ 保存 → アップロード前の確認、まで batch だけで通った。
確認は「このプロジェクトは VRChat にログインしていない」で止まった（ログインはプロジェクトごと。夜間は入れない）。

人が画面から迷わず進めるかで見た点。★は嘘の表示・データを失うもの（すぐ直す）。

- ★プロジェクトを切り替えても Files が前のプロジェクトの中身を出したまま
- ★Upload のアバター名に前のプロジェクトの名前が入ったまま（別のアバターに同じ名前で上げかねない）
- ★常駐が止まった・入れ替わったあとも、Unity windows に無い窓の一覧と古い絵が残る
- ★取り込んだのに「No prefabs found」（一覧を開いたときに1回しか読んでいなかった）→ 直した
- ★◉ が画面の部品になっておらず、画面から選択窓を開けなかった → 直した
- ★Unity 側スクリプトの入れ替えで常駐が起動し直し、未保存が黙って消える
- ★Unity を止めたとき（強制終了・落ちたとき）、プロジェクト直下に mono_crash.mem.*.blob（9.5MB）が溜まる
- 独自の画面を持つ部品（FaceEmoLauncherComponent）は unibridge の Inspector では見出しだけで、「Launch」に
  辿り着く入口が無い（Unity windows で Inspector を開き対象を合わせる手順は気づけない）
- 窓を「Open」しても撮って見せない。開ける窓は既定で Unity 本体を隠すので Inspector を探しにくい。
  同名の InspectorWindow が2つ並ぶ
- Menus: 最初に「Build the list」が要る。選ぶ物を変えるたびに赤い枠で作り直しを求める。Setup Outfit でも
  「Unity has not checked this / Really run」。「validate function」「308 excluded」と裏の事情を語る。
  Debug 用の項目が先頭。「Look at this」は選ばずにプレビューを向ける（見た目の無い物だと赤い失敗）
- 作業画面: 開いても Unity は起動せず、Hierarchy「Refresh を押して」・Menus「一覧が未作成」
- 新規作成: 作り終えても選ばれない。説明文が裏の仕組みを語る。作成中も上部は「Unity: stopped」。
  ラジオボタンと文字が離れる
- パッケージ: Installed/Add の切り替えが取り消し線の見た目で使えないように見える。選んだ物が検索を変えると見えない
- Files: .meta が全部並ぶ。進み具合の数字が帯に重なる。上げた unitypackage / zip がプロジェクト直下に残る
- Hierarchy: プレハブの選択肢が名前だけ（本体と衣装が区別しにくい）。足した物が木の下の方で見つけにくい
- Unity windows の絵: 広い窓を縮めすぎて文字が 7px 前後。見出しの文字が切れる。選択窓が小さい（200x390）。
  窓の下に「200x390px / scale 1 / image … / generation …」
- Upload: 初めてのログインが赤い失敗として出る。説明文が裏の仕組みを語る

### 直した（5段目、2026-10-06 夜中）

- 嘘の表示: Files・Upload の下書き・Menus などの控えをプロジェクトごとに分けた／常駐が入れ替わったら
  Unity windows の古い窓を捨てる／backend 再起動直後も「動いている」と出す／Hierarchy は開いたら
  1回読み直し、Unity の窓で操作したら取り直す／読み込み前に「選ばれていません」と出さない
- データ損失: 常駐を止める前に未保存のシーンを保存する（使わずに置いた・スクリプトの入れ替え・
  プロジェクトの切り替え・新規作成・VPM）。git やファイルの書き換えの後は保存しない（上書きになる）
- 入口: Inspector から Unity の Inspector を開く（独自の画面を持つ部品向け）／窓を開いたらすぐ撮る／
  メニューで足された物を「選ぶ」／新規作成したら自動で選ぶ／Hierarchy は控えが無くても自動で読む
- Menus: 開いたら一覧を出し、選び直したら自動で作り直す。裏の事情の文言・「本当に実行」を減らした
- 見た目: 窓は 0.8 倍まで（広い分は横に送る）・Foldout の文字を切らない・プレハブをフォルダで分ける・
  VPM のタブ・選んだ物の名前・ラジオボタンの間隔・.meta を隠す・アップロード前のログインを手順として出す

残り（小さいもの）: 選択窓が小さい（200x390）／作ったばかりの窓が一瞬空に見える／開ける窓の型の一覧で
同名の InspectorWindow が2つ並ぶ

## Claude パネル（6段目、2026-10-06 夜中）

開いている Unity プロジェクトについて、画面から Claude Code に聞く・頼む。claude -p（stream-json）を
プロジェクトのフォルダで発言ごとに起動し、--resume で会話を続ける。Unity は unibridge の MCP サーバー
（packages/backend/assistant/unibridge-mcp.mjs）越しにだけ触らせる（どれも操作履歴に載る）。

確かめたこと（batch-flow）:
- 「一番上の階層の GameObject を並べて」→ Hierarchy を読んで5つ答えた
- 「Bra を表示して」→ Inspector を読んで m_IsActive を変え、保存。Hierarchy のチェックも自動で入った
- 「3部品のマテリアル」→ Inspector を3回読んで答えた
- 止める → 「止めました」、MCP のプロセスも残らない

分かったこと:
- ★Claude は道具を同時に何件も呼ぶ。Hierarchy・Inspector の控えは1つのファイルなので、並べると取り違える
  （1件失敗した）。MCP の中で1つずつ動かすようにした。画面の Inspector と同時に読むと同じことが起きうるので、
  読んだ Inspector の id が頼んだ物か確かめる
- 止めると claude はシグナルを受けて自分で 143 で終わる（signal ではなく code で返る）
- 利用者の Claude Code の設定（夜間の Stop hook など）は --setting-sources project で読ませない
- Bra を有効にした直後に「未保存の変更あり」が出たが、MCP・API から直接では再現しなかった（原因未特定）

## 未保存の印（「*」）が勝手に付く件（2026-10-06）

- 主な原因は VRChat SDK。VRC Avatar Descriptor の Inspector は、初めて描いたときに「Humanoid に変わった」と
  判断して `EditorUtility.SetDirty` を呼ぶ（VRCAvatarDescriptorEditor3.cs:92、`_wasHuman` の初期値が false）。
  シーン上の物への SetDirty でシーンに印が付く。本物の Unity でも同じく「*」が付くので、そのままにした
- こちらの見直し（変更回数の合計）は、パッケージの中のシーン（NDMF のプレビュー用
  `Packages/nadena.dev.ndmf/Runtime/___NDMF Preview___.unity`）や名前の無いシーンにも印を付けていた。
  止める前の保存がパッケージのファイルを書き換えかねなかった（書き換わってはいなかった）。
  Assets の下のシーンだけを見るようにした
- 印が付いたら、呼び出し元をログに残す（EditorSceneManager.sceneDirtied）。こちらの見直しが付けたときは、
  変更回数が増えた物を名指しする

## SDK の検査・情報だけ更新（2026-10-06）

- SDK の Validations 欄の中身は VRCSdkControlPanel の非公開の表（GUIErrors / GUIWarnings / GUIInfos / GUILinks）に
  入る。OnGUIAvatarCheck を呼んだ直後に反射で読める。リンクは「文面\nURL」の1行で積まれている
- パフォーマンスの内訳は、SDK の「詳細を出す」（EditorPrefs `VRC.SDKBase_showAvatarPerformanceDetails`）が
  切れていると一部しか表に積まれない。設定は触らず、AvatarPerformance.CalculatePerformanceStats と
  SDKPerformanceDisplay.GetSDKPerformanceInfoText を自分で呼んで全項目を出した
- 検査は GUI モードで Unity を起動するので約84秒、情報だけ更新は batchmode で約35秒
- ★ロック待ちを抜けて常駐を起動している途中の呼び出しがあると、起動し直す処理とすれ違って同じプロジェクトに
  Unity が2つ立ち、検査が10分固まった。常駐を使っている呼び出しを数えて、終わってから止めるようにした
- 起動し直す方式の Unity でスクリプトがコンパイルエラーのとき: batchmode（一覧・情報だけ更新・下調べ）は
  "Scripts have compiler errors." を出して24秒で自分で終わる。GUI モード（検査・Auto Fix・アップロード本体）は
  その行を出さずに止まり（Safe Mode の確認で止まっていると思われる）、時間切れ（検査で10分）まで待っていた。
  最後のコンパイル（bee_backend … ScriptAssemblies 〜 script compilation time）がエラーで終わり、90秒たっても
  "[Unibridge" の行が出なければ打ち切るようにした（壊れたスクリプトを置いて実測: 109秒で止まり場所が出た）
- ログの追いかけ（tailUnityLog）は "[Unibridge" の行しか渡さないので、見張りには絞る前の全行を別に渡す
- 試していないこと: 本物の項目での Auto Fix（Plum の Constraint を置き換えてしまうため）、VRChat 側を実際に
  書き換える情報だけ更新（同じ値を送る「何も変わらない」更新でログイン・持ち主の確認・比較までを確かめた）。
  その後、本人の了承を得て batch-flow test のサムネイルを情報だけ更新で差し替えた（画像だけ送られた）

## Play Mode と Av3Emulator（試し、2026-10-06）

- batch-flow に Av3Emulator 3.4.13（VRChat Curated の lyuma.av3emulator）を入れ、Tools/Avatars 3.0 Emulator/Enable で
  「Avatars 3.0 Emulator Control」をシーンに置いた（保存済み。消していない）
- 試し専用のメニュー（EditorApplication.isPlaying = true / false）を一時的に置いて、常駐の Unity（batchmode）で確かめた:
  - Play に入れる。Enter Play Mode Options は切れている（読み込み直しが起きる）が、常駐との通信は切れなかった
  - Play 中もフレームは毎秒45〜60で進む。Av3Emulator は Plum を見つけて ShadowClone / MirrorReflection を作り、
    アニメーターを動かす（Scene の絵が T ポーズから立ちポーズになった）
  - Play 中も Hierarchy の読み出し（1秒）や Inspector の窓の撮影・クリックが通る
  - 右の Inspector（Unity の本物）に Av3Emulator の Expression メニュー（Gesture Manager Av3 Menu）が出て、
    Costume → Dress を押すと衣装が切り替わり、Scene の撮影と Hierarchy に映った
  - 抜けると編集モードに戻り、Play 中の変化は消える
- 足りないもの: Play / Pause / Stop の入口（Unity 組み込みの Edit/Play はメニュー一覧に出ない）、/api/unity/status に
  playMode が載っていない（常駐の /status には有る）、Play 中であることの常設の表示、Play 中の編集の扱い、
  Expression メニューのボタンの「= 1」は押したときに入れる値で今の状態ではない（どれが入っているかが見えない）
- 試し専用のスクリプト（Assets/Editor/UnibridgeSpikePlay.cs）は消した
- 注意: `pkill -f` やプロセス名の grep で止めると、同じ文字列を含む自分のシェルまで止まる（2回踏んだ）。pid で止める

## Play・Pause・Step と Gesture Manager（2026-10-06）

- 常駐への要求の途中で Play に入ると、読み込み直しで通信が切れる。送る前の確認（ping）だけ猶予を付けても足りず、
  送ってあった要求の失敗（画面が窓を取りに行っていた）で常駐を殺していた。失敗のあとも、生きていれば猶予を
  置いて戻るのを待つ
- Play に入る・抜けると Unity の窓は作り直される（pid は同じ）。窓の見張りの鍵を「pid と Play の状態」にした
- Play 中の apply-edit は、シーンを開き直さず（OpenScene は Play 中に使えない）、保存もしない。
  Av3Emulator のアニメーションが毎フレーム書く値（衣装の表示など）は手で変えても上書きされる（Unity でも同じ）
- Gesture Manager 3.9.9 を入れると、Av3Emulator の Inspector の操作欄が Gesture Manager の円形メニューに替わる。
  円形メニューは UI Toolkit の部品（角丸の背景・回転した扇形）で、batch の仮の窓では描けない（文字・ボタン・
  画像しか組み立て直していない）。GUI モードで「Show as image」にすると Unity が描いた絵がそのまま出て、
  クリックも効いた（Expressions → Costume → MaidApron で衣装が切り替わった）
- UI Toolkit の部品が受け取ったクリックは used（IMGUI の SendEvent の戻り）に数えられない
- 円形メニューは切り替わりをアニメーションするので、押した直後の撮影は切り替わる前。0.7秒後にもう一度撮る
- 未対応: Inspector の窓が縦に長いと、円形メニューの下の方が枠からはみ出す（ホイールで送れない）。
  GUI モードでも「Show as controls」が既定なので、円形メニューを使うには「Show as image」に切り替える必要がある
- その後（本人の選択 A）: batch の仮の窓でも、panel の描き直し（Repaint(Event)）を RenderTexture に向けると
  Unity が UI Toolkit の部分をそのまま描く（ツールが頂点を組む GmgCircleElement も）。IMGUI の部分は画面なしでは
  描かれず透明のまま。これを撮った絵として下に敷き、上に IMGUI の部品を並べる。UI Toolkit の文字・画像は絵に
  入るので並べない。絵の上の部品の無い場所を押すと、その点を送る（円形メニューは IMGUI が押した点を見る）
- Panel に Render() は無い（2022.3）。Repaint(Event) だけ。描き先を透明で塗ってから描く
- 対象を差す（SetEditorWindowTarget）は、前の対象に固定したまま選択を変えていたので窓が追従しなかった
  （Plum のあと Costume_Dress を選んでも Plum のまま）。外してから選び、固定し直す
- Play を抜けると id が変わるので、Hierarchy の選択は id で見つからなければ名前の並びで引き継ぐ

- 縦に長い仮の窓: 中のスクロール域にはホイールが届かないので、窓を中身の高さまで伸ばし（meta.contentHeight）、
  1つの窓のタブはパネルごとブラウザで送る（スマホの一本指のスクロールもそのまま）。★中身が入りきったら 0 を
  返していたので「伸ばす → 0 → 戻す → 伸ばす」を繰り返し、窓の大きさの変更が数百回届いた。常に同じ式で返す。
  ぴったりの高さだと Unity が縦のスクロールバーを出すので 8px 足す。スクロールバーの有無で幅が変わらないよう
  パネルに scrollbar-gutter: stable
- Play に入る読み込み直しの最中に窓を取りに行くと socket hang up。Inspector は「中身が変わった」でやり直す

## Scene・Inspector・Project を Unity に寄せた（2026-10-06）

- Scene の撮影は枠の大きさで頼む（撮影ジョブに width/height。省略時は 1280x720 でアップロードのサムネイルはこれ）
- 選択は「シーンの物」か「アセット」の最後に選んだ方。Inspector の窓は SetEditorWindowTarget に -assetPath で
  アセット（Prefab Asset など）を出せる。Hierarchy の選択は消さない（未保存の編集が黙って消えないように）
- AssetPreview（batch）: プレハブ・マテリアルは数回頼み直すとできる。シーン・スクリプトは IsLoadingAssetPreview が
  true のまま作り終わらないので、3回待ったら GetMiniThumbnail（種類のアイコン）。画像はテクスチャ自体を縮める。
  プレビューのテクスチャは読めないことがあるので Blit して読み出す。置き場は screenshotDir/asset-previews/<プロジェクト>/<guid>.png
