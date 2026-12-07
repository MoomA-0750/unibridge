# アバター改変の流れの通しテスト（2026-12-07〜）

本人の依頼: 改変のときに普通に行うマウス・キーボードの一連の操作を、人が使うのと同じように実際にやり、ドラッグできない・分かりにくい・状態の変化が出ない・レイアウトが崩れる、を洗い出して直す。

## やり方

- 画面は手元の dev（`http://localhost:3107`、作業中のコード）→ トンネルで tofu の backend（`ssh -L 3001:127.0.0.1:3001 tofu`）→ tofu の Unity。反映せずに直しを確かめられる。
- 入力は Playwright の `mouse`／`keyboard` だけ（部品の関数・API を直に呼んで操作の代わりにしない。結果の確認に読むのはよい）。
- プロジェクトは試験用だけ: 改変は `salt-avatar-eval`（評価用の写し）、Files・配置は `ub-world-test`。アップロード・パッケージの追加や削除・git の操作はしない。
- 控え: tofu の `C:\Users\MoomA\ub-app\verify-backup-20261207\`（salt-avatar-eval の Assets・ProjectSettings）。
- 各段の前後を撮り、`screen-auditor` に画像のパスだけを渡して点検する。

## 台本

### A. 改変（salt-avatar-eval）
1. アセットの取り込み: Files の「アップロード」で画像を足し、Assets の下に置く
2. ファイルの検索・選択・Ctrl／Shift の複数選択・右クリックメニュー・名前変更（日本語変換中の Enter）・複製・削除・ツリー展開・Space のプレビュー
3. Files から Prefab を Hierarchy／Scene へ D&D
4. Hierarchy: 検索・選択・複数選択・並べ替え・親子付け・親から外す・右クリックメニュー・名前変更・複製・コピー貼り付け・削除（F2・Delete・Ctrl+C/V/D・矢印キー）
5. Inspector: コンポーネントの追加と削除・数値の入力と式・ラベルのドラッグ・チェック・選択欄・オブジェクトの欄への D&D
6. マテリアル・テクスチャの差し替え（D&D と選ぶ窓）
7. Scene: 回す・ずらす・寄る・クリックで選ぶ・囲んで選ぶ・F で寄せる・移動／回転／拡大の道具（W E R）・ギズモのドラッグ・値の変更で絵が変わる（項目 2）・「フレームに合わせる」のあとのドラッグ（項目 8）
8. 表情・メニュー: FaceEmo を開く（既存・新規。項目 9）・Hierarchy から Target Avatar へ D&D（項目 10）・表情の追加・VRC の Expression Menu／Parameters の値の編集・Animator の編集
9. Undo／Redo（Ctrl+Z／Ctrl+Y）と History パネル、シーンの保存（Ctrl+S）

### B. 画面の使い勝手（ub-world-test）
1. タブの移動・ほかの枠へ分ける・閉じる・＋で足す・ペインの境目のドラッグ・レイアウトを戻す
2. 窓の大きさ 1500×950・1024×700・800×600・390×844、拡大率 125%・150%
3. 日本語と英語で同じ所を撮り比べる（切れ・折り返し・訳の抜け）
4. メニュー・ポップアップが画面の端で切れないこと、Escape と外押しで閉じること

## 結果（重い順）

重さ: S＝データを失う・嘘の表示、A＝操作できない、B＝状態が分からない・分かりにくい、C＝見た目の崩れ。
再現手順・原因の当たりの詳細は `-A.md`（改変。以下 A#）・`-B.md`（画面。以下 B#）。証拠の画像は手元の `~/.local/state/unibridge-test-20261207/`。

直した: 操作の失敗の理由が読み直しで消える（Animator・Files）、理由の分かる失敗の見出しが「予期しないエラー」（12-07）。

| 順 | 重さ | 元 | 起きること | 状態 |
|---|---|---|---|---|
| 1 | S | A1 | Files のリストで展開したフォルダの中身が古いまま | 直した（実入力で日英確認・E2E openFoldersReload） |
| 2 | A/S | A2 | PNG を 1 枚アップロードすると Unity が起動し直す（知らせなし・未保存を保存せず止める恐れ。`files.ts:387`、SPEC は意図として記載） | 直した（コードと型検査のみ。backend の変更なので反映後に実機で確かめる） |
| 3 | A | B2 | Inspector の文字列欄で変換確定の Enter が保存を走らせる（`InspectorPanel.tsx:769`。コード読みのみ） | 直した（変換中の Enter を CDP の変換で再現・E2E inspectorImeEnter。直す前は落ちる） |
| 4 | A | B1 | 800×600 で Scene の「表示」メニューが画面外に出て下の 4 つが押せない | 直した（800×600 でホイールで下まで送って押せる・E2E sceneViewMenuFits） |
| 5 | A | A4 | Prefab を Scene へ D&D しても何も起きない | 直した（Hierarchy の空き地と同じく一番上に置く・E2E dropPrefabOnScene。落とした点の位置には置かない） |
| 6 | A | B3 | 125% 相当で Inspector の右側が切れる（1 回の観察） | 直した（Unity の Inspector の最小幅 275 点より細いとき 8 割まで縮める・E2E inspectorFitsNarrow） |
| 7 | B | A3 | サムネイルが壊れ、Space のプレビューが空（画像の URL に project が無く 404） | 直した（画像の URL にプロジェクトを付ける・E2E thumbnailsLoad） |
| 8 | B | A6・A8・B5 | 矢印キー: Hierarchy は枠だけ動き Delete は元の選択が対象／Files とポップアップは効かない | 直した（Hierarchy は選択も移る・Files は矢印で移る・ポップアップは↑↓。E2E hierarchyArrows・filesArrows・menusByKeys） |
| 9 | B | A7 | Files で名前変更・複製・削除のあとキー操作が効かない（フォーカスが body） | 直した（複製・名前変更・削除のあと焦点が残るのを実際の操作で確認） |
| 10 | B | A5・B4 | ☰ の子メニューが押すと閉じる／☰・ビルド対象が Escape で閉じない | 直した（E2E menusByKeys 日英） |
| 11 | B | A11 | Unity の起動し直しのあと Inspector に内部 ID 入りの HTTP 400 が残る | 直した（起き直し直後の「見つかりません」は自分で合わせ直す・ID を出さない。実際の起こし直しと E2E inspectorRetargets 日英） |
| 12 | B | A9・A12・A13 | Create Empty が「＋」と右クリックに無い／左の木に右クリックメニューが無い／検索を消すと選んだ物が画面外 | 直した（Create Empty を「＋」と右クリックに・左の木の右クリック・検索を消しても選んだ行が見える。実操作と E2E createEmptySearchTree 日英） |
| 13 | B | A10 | アップロードは 1 ファイルずつ・OS からの D&D は無反応 | 直した（複数選択・OS からの D&D・同じ名前は置き換えを聞く・フォルダは断る。E2E uploadFiles 日英。送る要求は差し替えたので、実際の送信は表の 2 と一緒に反映後に確かめる） |
| 14 | B | B6・B7 | 分割して閉じると Hierarchy の幅が戻らない／150% で名前が 0〜1 字 | 直した（分割・閉じるで隣だけ変わる・左は 220px・細いと字下げを詰める。E2E paneWidths） |
| 15 | B | B8・B9 | Package Manager が真っ白（7 秒時点）／同じ型の Unity の窓が 2 枚ずつ | 窓の二重は直した（E2E oneToolWindow。直す前は 3 回開く）。Package Manager は再現せず（起動中は「読み込み中…」、起動後は中身が出る） |
| 16 | C | B10・B11 | Scene の道具の帯が映像に重なる／390px で「フレーム」が 2 段目に落ちる | 直した（道具の帯を濃くし、細い幅では詰めて 1 段。説明の帯は指の端末では短い文が出るので変えていない・E2E layoutsFit） |
| 17 | C | A14・B12・点検 | Files の「フォルダ」選択欄がつぶれる・「︙」の見た目・左の余白 | 直した（選択欄は縮めず折り返す・「⋮」はほかと同じ大きさ・パネルの左右に余白・E2E layoutsFit） |
| 18 | C | 点検・B16 | Inspector の鍵が次の行に落ちる／数値が欄で切れる／float の誤差の表示 | 直した（鍵は右上に固定・数の欄は有効 7 桁で表示し、丸めた値のまま確定しても書き換えない・E2E layoutsFit と numeric-input.check） |
| 19 | C | 点検 | Animator の Parameters の名前が切れて区別できない・Hierarchy の余白と切れ | Animator の名前は折り返して全部出す（E2E layoutsFit）。Hierarchy の左の余白は Unity と同じ目・ピックの列なので変えていない |
| 20 | C | B13・B15・B17・A15・B14 | Claude の入力例が固定の品名／Git の余白 0／無いボタンを押せと案内／削除確認の文が違う／Profiler の重なり | 入力例を持ち物に依らない文に・Git の余白・「更新」の案内は押せる「読み込む」に・削除の確認は History から戻せる文だけに。Profiler の重なりは Unity の窓の写しそのままなので直していない |

## 12-08 の追加の通し（改変 5・6）

通った: 数値の入力・式（`1+0.5`・`*2`）・ラベルのドラッグ・チェック・Undo/Redo・マテリアルを Files から欄へ D&D。

| 重さ | 起きること | 状態 |
|---|---|---|
| A | Add Component を押すと別タブの小窓で、打った字がどこにも入らない・題が型の名前 | 直した（画面の側の一覧の小窓・E2E addComponentPopup） |
| B | 足した部品が Inspector に出ない（撮り直さない）・一覧の用意で「まだ作られていません」の失敗 | 直した |
| A | コンポーネントを外せない（⋮ が描かれず、右クリックも何も出ない） | 直した（画面のメニュー「取り外す」・E2E componentMenu） |
| B | ファイルを欄へ運ぶと Inspector 全体が光り、どの欄に入るか分からない | 直した（E2E dragFieldHighlight） |
| A | ◉ の選ぶ窓: 打っても検索欄に入らず、Esc で閉じない | 直した（E2E objectPicker） |
| C | 選ぶ窓の絵がどのマテリアルも同じで、名前が「Salt_Hair_…」に切れて区別しにくい | 直していない（絵は Unity の写し。名前は指を置くと出る） |

## 未実施（次にやる）

- A の 5〜9（Inspector・マテリアル・Scene・表情とメニュー・Undo/Redo と保存）と、本人の指摘 2・8・9・10 の確認
- B の英語の全パネル・狭い窓の全パネル・Files の実操作・キーボードだけの操作・右クリックメニュー
- Scene の「ストリームを開始しています…」が残り続けた（見えない Chrome のせいか未切り分け）
- ub-world-test の CSimTest が途中から未保存になった原因（未特定。保存していない）

## 改変の 8（表情・メニュー。FaceEmo）

通った: アバターの行の笑顔ボタン → ダイアログに答える → タブ → 表情パターンの追加・日本語の名前（変換確定の Enter では確定しない）・表情の追加・条件の追加。

| 重さ | 起きること | 状態 |
|---|---|---|
| S | Inspector で選び直すと、差し直しが届くまで見出しは新しい物・下は前の物のまま押せる | 直した（薄くして押せない・E2E inspectorStaleWhileRetargeting） |
| A | 確認ダイアログの答えのボタンが下に隠れる・800×600 では片方が消える | 直した（縮めて収める） |
| A | 続けて出るダイアログが、本体の窓に覆われて見えない | 直した |
| A | 取り込みの 2 つめのダイアログが NullReferenceException | 直した（Unity 側。**反映後に実機で確かめる**） |
| A | 笑顔ボタンを押しても FaceEmo の窓が出ない | 直した（E2E faceEmoOpens） |
| B | 表情の追加・削除などのボタンが無地の四角（指しても説明が出ない） | 直した |
| C | Unity のダイアログ中などの 3 つの失敗の文が日本語の画面で英語 | 直した（i18n の検査に追加） |
| B | 成功した実行結果の吹き出しが Hierarchy を覆う（行のボタンから） | 直した |
| A | 表情の作成・編集のメニュー（サムネイルに指を置くと出る）が出ない | 直していない（Unity 側にマウスの位置を持たせる必要。反映後に） |
| C | 選んだ表情パターンの行（濃い青）の上の「Change Default Face」が黒い字で読みにくい | 直していない |

## 改変の 9（Undo/Redo・History・Ctrl+S）

通った: Ctrl+Z（Expression・Animator）・History から .controller を戻す／戻したのを戻す・Ctrl+S が未保存のアセット（Expression の .asset）も保存する。

| 重さ | 起きること | 状態 |
|---|---|---|
| S | 絵の欄に打ってすぐ Ctrl+S を押すと、保存が打った字を追い越し「保存しました」なのに未保存 | 直した（E2E ctrlSSavesTypedField） |
| S | Unity の窓を押すたびに履歴が増え、上限 200 件を使って戻せる控えを押し出す | 直した（別枠 50 件・history-retention.check。backend は反映後に効く） |
| A | History から戻しても Animator の図が古いまま | 直した（E2E historyRevertReloads） |
| B | 窓の操作の行が「Unityのウィンドウの操作: 」で中身が空・半分を占める。Undo の行が記録した時の言語 | 直した（E2E historyWindowInputs 日英） |
| B | Unity の Undo のあとが「unibridge以外からの変更あり」と出る | 直した（「履歴にない変更」） |
| C | 戻した知らせの長いパスで Hierarchy が横にスクロール | 直した |
| A | Animator の「遷移を作る」の案内が詳細の欄の裏に隠れる | 直した（E2E animatorEditing） |
| C | Prefab を開いている間の Ctrl+S は何も起きない（知らせも無い） | 直していない（Prefab の編集はその場で保存される。アセットの未保存だけが残る端の場合） |
| C | 履歴の行の名前は記録した時の言語のまま（英語の画面に日本語の「ステートを追加」などが混じる） | 直していない（名前は操作した画面が付けて保存する。Undo の行だけ表示の言語にした） |

## B の残り: Files の実操作（ub-world-test）

通った: 新規フォルダ・名前変更（変換確定の Enter では決めない）・Ctrl／Shift の複数選択・複数の削除・検索と Esc・Space のクイックルック。

| 重さ | 起きること | 状態 |
|---|---|---|
| S | ダウンロードと開いていないプロジェクトの削除は「ゴミ箱から戻せます」と出しながら、Windows では完全に消していた（`gio` が無いと消す作り） | 直した（Windows はごみ箱へ。移せなければ消さずに失敗。trash.check と tofu のログオン中のセッションで確認。**backend は反映後に効く**） |
| A | スクリプトの重複などでコンパイルエラーになると Unity が起きず、削除も Unity 経由なので画面から抜け出せない。理由は「予期しないエラー」と英語 | 直した（理由と直し方を表示の言語で出す・削除だけは Unity を通さずゴミ箱へ。compile-blocked-delete.check。**反映後に実機で確かめる**） |
| A | 画面の下の方で開いた右クリックのメニューは、「新規作成」を開くと下の項目が窓の外になり押せない | 直した（E2E filesCreateDuplicate） |
| B | 新規作成の直後に名前の欄が一瞬で閉じる（焦点を行へ戻す処理が奪う） | 直した（E2E filesCreateDuplicate） |
| B | Ctrl+D と「複製」がフォルダと複数選択で効かない | 直した（E2E filesCreateDuplicate） |
| S | Unity の起こし直しを伴う操作の間、Scene の配信を 0.1 秒ごとに開き直し、tofu に ffmpeg が 300 個超残ってメモリを使い切る | 直した（E2E busyStreamNoStorm。**backend の漏れの直しは反映後に効く**） |

## B の残り: 英語・狭い窓の全 32 パネル（ub-world-test）

訳の抜けは無し（英語の画面の日本語は、ログの行・利用者や Claude が付けた名前・レシピの中身だけ）。

| 重さ | 起きること | 状態 |
|---|---|---|
| B | タブの多い帯で「＋」から足したパネルのタブが「∨N」の裏に隠れる | 直した（E2E manyTabsActiveVisible） |
| B | 低い窓の Console は上の検索・絞り込みの帯が画面の外へ押し出される | 直した（E2E consoleToolbarStays） |
| C | Menus・Recipes・ウィンドウの一覧・Upload・Properties の文とボタンが左右の枠に接する | 直した（E2E manyTabsActiveVisible の中で Menus の余白） |
| C | Profiler の数値の重なり・Lighting などの下の切れ・Frame Debugger のエラー文 | 直していない（Unity の窓の写しそのまま） |
| C | 800×600 の Claude パネルは会話の欄が低く候補が切れる・Package Manager の写しの右端が切れる | 直していない（低い窓の端の場合。欄は送って読める） |
