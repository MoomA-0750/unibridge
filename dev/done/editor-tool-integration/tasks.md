# Tasks — プロジェクトに入っているエディタ拡張を unibridge から使う

決定事項は `plan.md`。着手前の事実は `context.md`（**6章がレビューで判明した欠け**）。

## 0. 準備

- [x] ブランチを分ける（`feat/editor-tool-integration`）
- [x] インストール済みパッケージの入口（`[MenuItem]` / `[AddComponentMenu]`）を全部拾って分類する
- [x] 方針を「グローバルに効くものだけ。個別対応は拡張機能の口へ」に確定
- [x] 独立した3体のサブエージェントにプランをレビューさせ、指摘を `context.md` 6章に反映
- [x] 検証対象を `Assets` の外へコピーして控える（実プロジェクトの控えは非公開の検証資料。git HEADも記録）
- [x] Vault `Human/Projects/Unibridge.md` のマージ衝突マーカーを直す（`context.md` 4章）
- [x] 実測用プローブを書く（`probe/UnibridgeProbe.cs`。S1〜S14）

## 1. 事前の実測（ここで前提が崩れたら設計をやり直す）

**最優先。この2つの答えが出るまでL2の実装に入らない:**

- [x] **NDMF Manual bake を実行した直後に `DumpHierarchy` を1回叩き、bake結果が残るか消えるか**
      → **消える。`findings.md` F3**。bake自体は batchmode で1.7秒で通り `Plum(Clone)` が
      ルートに出るが、`scene.isDirty` は `False` のままで、次のリクエストの
      `TryLoadScene` の無条件 `OpenScene` が**ログも警告も無しに消す**。
      ディスクの `Assets/ZZZ_GeneratedAssets` だけが孤児として残る
- [x] メニュー実行中に別接続から `/ping` が返るか（D19）
      → **ソースだけで確定。`findings.md` F1**。受け口は1スレッドで `HandleDaemonClient` を
      ループ内直呼び、しかも `ReceiveTimeout` 無し。黙った接続1本で常駐が永久に固まり、
      backendの3秒pingが外れて**動作中のUnityをSIGKILLする**

### L1 のための実測
- [x] `TypeCache.GetTypesDerivedFrom<Component>()` が batchmode で MA の件数を返すか
      → **返す。MA 42件、全体449件（abstract/generic除く）0ms**（F12）
- [~] `[AddComponentMenu("")]` の属性値が空文字として取れるか → **取れる。41件**（F12）。
      「メニューに出ない」ことの裏取りはまだ
- [x] Editorアセンブリ定義のComponentをシーンに付けて保存し、再オープンで何が起きるか
      → **未実測のままクローズ**（2026-08-25）。作業が残っているのではなく、
        測る状況を用意していないというだけ。必要になったら測る
- [x] `GameObject.AddComponent` / `ObjectFactory.AddComponent` / `Undo.AddComponent` の
      どれが `Reset()` を呼ぶか → **3つとも同じで、MAの初期化は走らない。F7**。
      `deleteAttachedAnimator` / `matchAvatarWriteDefaults` が `false` のまま載る
- [x] `[RequireComponent]` に守られたコンポーネントへの `DestroyImmediate` の戻り
      → **例外も戻り値も無く、エラーログを出して残る。F8**。
      ついでに **`RequireComponent` を2つ以上持つ型が24件**あり、単数形の
      `GetCustomAttribute<T>()` は `AmbiguousMatchException` を投げる
- [x] Prefabインスタンス由来のコンポーネントを `DestroyImmediate` すると
      → **removed-override になる（0→1）。`RevertRemovedComponent` で戻せる。F9**
- [x] Prefab**アセット**への追加/削除が、開いているシーンのインスタンス側の
      `GetComponents` 順に与える影響 → **即座にずれる。F9**。`componentIndex` は当てにならない
- [x] `Type.GetType("FullName, AssemblyName")` / MonoScript GUID
      → **FullNameは449/449、GUIDは209/449。D3'は逆にする。F6**。
      単純名の衝突も3組7件あり（`AvatarActivator` がMA/AAO/NDMFで同名）

### L2 のための実測
- [x] メニューのパスを静的に読み出せるか → **不可。`findings.md` F2**。
      インストール済み133個のうち**45%が非リテラル**（MAは68%）。使いたい
      `Tools/NDM Framework/Manual bake avatar` がまさに const 参照。実行時列挙が唯一の手段
- [x] `TypeCache.GetMethodsWithAttribute<MenuItem>()` の内訳
      → **421属性 / `UnityEditor.CoreModule` が146。フィルタ必須。F12**
- [x] `MenuItem.validate == true` を判別できるか → **publicフィールド。82件。F12**
- [x] メニューパス照合は大文字小文字を区別するか → **区別する。F5**。
      その結果 **MAのトップレベルbakeの validate が実際に孤立している**
      （`Manual bake avatar` と `Manual Bake Avatar`）
- [x] `Menu.GetEnabled` を対で測る → **選択なし=False / アバター選択=True**。正しく効く
- [x] `Menu.GetChecked` が正しい状態を返すか → **一発実行では1手ずれる。F11**。
      NDMFが `delayCall` 経由で `SetChecked` しており、エディタのループが回らないと反映されない。
      → **L2で測り直したら常駐ではずれなかった（F19-3）。** 効いていたのは
      batchmodeかどうかではなく、`EditorApplication.update` が回っているか
- [x] `ExecuteMenuItem` の戻り値 → **成功を意味しない。F4**。`CONTEXT/` は対象が無くても
      `True`、bakeは例外3件出ても `True`。`CONTEXT/` 89件はL2から丸ごと除外する
- [x] `DisplayDialog` が batchmode で返るのか固まるのか
      → **即座に返り、すべて否定側（False / 1）。安全側に倒れる。F13**。
      恐れていた「無人で自動承認」は起きない。裏返しに「黙って何もせず成功扱い」になる
- [x] `ShowModal` / `ShowModalUtility` と、**GUIモード**でのモーダル（L3の判断材料）
      → **`ShowModal`/`ShowModalUtility` はブロックするが `EditorApplication.update` は
      回り続けるので、先に仕掛けた保険から `Close()` して脱出できる**（F22-9）。
      **`DisplayDialog` はGUIモードだと update ごと止まり、Unityの中からは復旧できない。**
      batchmode（F13の「即座に否定側」）と**真逆**
- [x] Prefabモードで `Selection` を立てられるか → **立つ。`Menu.GetEnabled` も効く。F10**

## 2. L0: 置き場・歯止め・地固め

**実装済みは全て実機のUnityで動かして確認した（`findings.md` F14）。**

- [x] **`unity_license_unbound` エラーコードを足す**（F0）。エディタのログに加えて
      ライセンスクライアントのログから `MachineBinding: ... != ...` の内訳も拾い、
      「Unity Hubを一度開けば直る」まで言い切る。`CodedError` なので再試行もしない
- [x] `~/.unibridge/tool-data/` を作る（D17）。配布元は リポジトリの `tool-data/`。
      **既にあるファイルは上書きしない**（ユーザーが直したものを更新で消さない）
- [x] 既知ツール名の文字列リテラル検査スクリプト（D18。`pnpm check:tool-names`）。
      **検査語は `tool-data/known-tools.json` から読む**（スクリプト自身がツール名を
      持たない）。コメント行は見ない（F14-6）。わざと違反を書いて検出を確認済み
- [x] `DaemonAcceptLoop`: クライアントごとにacceptを分ける ＋ ソケットに2秒の
      タイムアウト（D19、F1）。**黙った接続を開いたまま ping が3msで返ることを確認**（F14-2）
- [x] `/status`: 実行中のmethod・経過ms・キュー深度・Play Mode を返す（D19）。
      **メインスレッドを経由しない。**1秒の処理中に3msで返ることを確認（F14-3）
- [x] ジョブに `idempotent` を足し、falseはリトライ経路から外す（D20）。
      読み取り専用の7メソッドにだけ `true` を付けた
- [x] backendの上限をUnity側より長くする（D20）。5分 → **11分**（Unity側は10分）
- [x] `readToolsStamp` を `EDITOR_SCRIPTS` 全部の内容ハッシュにする（D21。F14-5）
- [x] `PersistedState` に `mode: "batch" | "gui"` を足す（D22）。
      引き継ぎ時にモードが違えば使わない。`mode` の無い旧い状態ファイルは `"batch"` 扱い
- [x] メソッド表に Play Mode を抜ける手段を足す（D22。`ExitPlayMode`）。
      `/status` の `playMode` で入ってしまったことに気づける
- [x] `Selection` は `try/finally` で設定・復元、跨いで持ち越さないを規約化（D22）
      → L2で `SelectionScope`（`IDisposable`）として入れた。`UnibridgeMenus.cs`
- [x] `UnibridgeCatalog.cs` へ分割（D21は済んだので着手可能）
      → L1で `UnibridgeCatalog.cs` / `UnibridgeComponents.cs` を新設した。
      既存コードの移動はしていない（新しいコードを本体に足さない、という形で達成）。
      `UnibridgeMenus.cs` はL2で作る
- [x] CIに `pnpm check` を載せる → **6章で決着**（2026-08-25）。
      `.github/workflows/check.yml` と `.githooks/pre-commit` の両方に載せた

## 3. L1: コンポーネントと、値を入れるための2つの汎用機能

**Unity単体（F15/F16）と backend 経由の通し（F17）の両方で実機確認済み。**

### Unity側
- [x] `ListComponentTypes` → **平坦なリスト**（D1）。除外の理由も型ごとに残す（D23）
      → **388件 / 除外142件**。ただし**D23の列挙条件はそのままでは使えなかった**（F15-1）。
      「`[AddComponentMenu]` があり空でない」だと103件になり、`BoxCollider` や
      `PipelineManager` が落ちる。「中身の無いメニューパスだけ除外」に変えた
- [x] `AddComponentToGameObject` / `RemoveComponentFromGameObject`（**まずシーンのみ**）
- [x] 型IDは **`"FullName, AssemblyName"` 優先、MonoScript GUID を補助**に（D3'を反転。F6）
- [x] `newComponentIndex` は `Array.IndexOf(実体)`。nullは明示的に失敗（D4'）
- [x] **`componentIndex` を指すリクエストの型照合**（D24。`ApplyGameObjectEdit` にも入れた）
- [x] 削除: Unityの判定に任せ、**コードとパラメータ**を返す。消えたことを確認する（D5'）
      → `required_by` / `not-removable` / `refused` の3コード。F15-5で4パターン確認
- [x] removed-override の扱いを既存のrevert経路に接続（D25）→ F15-6で往復を確認
- [x] **配列要素の追加・削除**（D15）
- [x] **シーン内オブジェクト参照の編集 + `(None)` にする**（D16）
- [x] **配列要素の中の構造体を展開する**（D15/D16だけでは足りなかった。F16-1）
- [x] ディスパッチ表（`ResolveDaemonMethod`）に登録
- [x] 検証用プロジェクトの `Assets/Editor/` へコピー
- [x] `UnibridgeCatalog.cs` / `UnibridgeComponents.cs` へ分割（L0で保留していたもの。
      新しいコードを本体に足さずに済んだ）

### backend
- [x] `structural-edit` に `op: "add-component" | "remove-component"`
- [x] `worker.ts` の if/else 連鎖を `op → {scene, prefab}` の表に置き換える（D2）
- [x] `routes/jobs.ts` の zod スキーマ
- [x] `GET /api/component-types` と `component-types` ジョブ
- [x] `api-errors.ts` に `stale_view` 系と `component_required_by` を足す
- [x] 履歴に載せる（D6）→ F17の12番で型IDつきで載ることを確認

### frontend
- [x] 型とAPI（**新規の型は `packages/shared` に置いた**。既存937行の移行はしない）
- [x] Inspectorに「Add Component」（**平坦なリスト＋検索**。除外件数も出す）
- [x] 各コンポーネント欄に「取り外す」（消せない理由を訳して出す。2段階）
- [x] 配列欄の「+」「−」（**溜めずにその場で保存する**。添字がずれるため）
- [x] シーン内参照欄のHierarchyツリーからの選択と `(None)`
- [x] 追加後: Inspectorを取り直し → `newComponentIndex` を開く → `requestRecapture()`
- [x] **ブラウザでの画面確認**（F18）。CDP付きの別プロファイルのChromeを立てて
      puppeteer-coreで通しで操作した。**画面で初めて分かった不具合が4つ**あり、
      うち3つを直した（Unityが日本語を組み立てていた／件数が入れ子を数えていた／
      `arraySize` を伸ばすと末尾が複製されるのにコメントが嘘だった）

### 検証（実アバターで）
- [x] MA Merge Armature を足して設定できる
- [x] **MA Object Toggle を足して、リストに要素を1件入れて、参照を設定できる**
      （＝「服のON/OFFトグルを作る」がL1で到達できた。F16-2 / F17）
- [x] 付けたMAを取り外せる（履歴にも載る）
- [x] `Reset()` が走らなかった場合の埋め合わせをL4のレシピで書けるか（6章A-3）
      → **Reset()は呼べるが、MAは意図的に既定値を入れない**（F15-4）。
      スタックトレースを見て「Inspectorから足されたときだけ初期化する」と
      決めているため、通すには偽装が要る＝方針違反。L1で編集できるように
      なったのでユーザーが直せるが、L4のレシピの出番はここ

## 4. L2: メニュー項目（D26は解けた → F3）

- [x] **`TryLoadScene` に「同じパスが既に開いていれば開き直さない」を入れた（F3）**
      `isDirty` は当てにならないので**パス一致だけ**で判定する。呼び出し9箇所すべてに効く
      （以前は歯止めが `RenderPreviewFrame` の1箇所にしか無かった）。
      副産物として2回目以降が **729ms → 6ms** になった（F14-1）
**Unity単体（F19）・backend経由・ブラウザ（F20）の3層すべてで実機確認済み。**

### Unity側（`UnibridgeMenus.cs`）
- [x] メニュー実行は**実行〜観測〜後始末を1リクエストで完結**させる（F3）
- [x] 結果に**増えたシーンのルート名**と**`Assets`直下の差分**を同梱する（F3）
      → ルートの突き合わせは**名前ではなくInstanceID**で行う（bakeの生成物は
      元と1文字違いなので、名前で見ると取り違える）
- [x] 実行中のログを捕まえて結果に添える（F4）
      → **メッセージだけでは足りなかった**（F19-6）。8件全部が同じ
      `NullReferenceException` の文言で、スタックトレースを見て初めて
      別パッケージの静的初期化が原因だと分かった。トレースまで載せる
- [x] `ListMenuItems`: 除外は **validate(82) / CONTEXT(63) / internal(14) /
      Assets(53) / Unity本体アセンブリ(104)** で計316件、残り105件（F19-1）。
      件数がD27'と違うのは判定の順番のため
- [x] **validateの対が無い項目を区別して見せる**（F5）→ `hasValidate`
- [x] `RunMenuItem`: **引数の形で `ExecuteMenuItem` と `MethodInfo` 直呼びを分岐**（D8'）
      → 直呼びで `ESOErrorWindow.InitStyles()` の罠を実際に踏んだ（F19-4）。
      **contextを渡しても、ツールが画面を出そうとする経路はbatchmodeで落ちる**
- [x] `ExecuteMenuItem` の戻り値を結果に載せる（D28）。**成功とは別の欄**にする
- [x] `Menu.GetChecked` によるトグル表示（D29）
      → **F11の「1手ずれる」は常駐では起きなかった**（F19-3）。効いていたのは
      batchmodeかどうかではなくエディタのループが回っているか。判定を変えた
- [x] ドメインリロード中断の記録（D30。`SessionState` の実行中フラグ）
- [x] `Selection` を try/finally で立てて戻す規約（D22。L0で保留していたもの）
- [x] ホットキー接尾辞（`%` `#` `&` `_`）を剥がす。**`...` は剥がさない**（実行パスの一部）
- [x] **パスを作り損ねたことに気づく自己検査**（F19-1）。
      「validateの対が無いのに `GetEnabled=false`」＝Unityがそのパスを知らない

### backend
- [x] ジョブ2つ（`menu-items` / `menu-run`）。**`menu-run` に `idempotent` を付けない**（D20）
- [x] `GET /api/menus/{items,run-result,outcomes}`
- [x] `stale_view` を `menu-run` にも通す（`runUnityJobMappingStaleView` を再利用）
- [x] `{path, mode} → outcome` の記録（D10'）→ `menus/outcomes.ts`。
      **履歴には載せない**（F20-1。保存しないので `changed:false` が並ぶうえ、
      戻せない生成物を「戻せる」棚に置くことになる）
- [x] `UnibridgeMenus.cs` を `EDITOR_SCRIPTS` に登録
- [x] `error.stale_view` の文言を Inspector 専用から広げる（F20-3）

### frontend
- [x] 共有パッケージに型（`MenuItemCatalog` / `MenuRunResult` / `MenuOutcomeRecord`）
- [x] `Menus` パネル（**平坦なリスト＋絞り込み**。コンポーネントの一覧と同じ形）
- [x] 一覧を作った時の選択と今の選択がずれていたら警告する（**この一覧は選択依存**）
- [x] 実行は2段階。**「Unityは確かめていません」は構えた時だけ出す**（F20-4）
- [x] 結果: 増えたルート・増えたAssets・保存していない旨・エラー（トレースは畳む）
- [x] 実行で増えたルートがあればHierarchyを取り直す
- [x] `awaitJobDone` を `lib/jobs.ts` へ出した（コンテキストの外から使うため）
- [x] **ブラウザでの画面確認**（F20-4/F20-5）。画面でしか出ない不具合が2つ

### 生成物を見る導線（F21。Unity単体・backend・ブラウザの3層で確認済み）
- [x] メニュー実行で増えたルートから**プレビューを寄せられる**ようにした
      → `-focusId <GlobalObjectId>` を受けて、その配下のRendererだけで
      バウンディングボックスを組む。**ツール名もbakeという概念も知らない**
- [x] 生成物のidが次のリクエストで引けるか実測（F21-1）→ **引ける**。
      ただし保存されていないオブジェクトのidはInstanceID由来で、
      常駐を立て直すと別のidになる（同じ操作で `…-1918271957-0` → `…-14332474-0`）
- [x] 引けなかったときに**黙ってシーン全体に落とさない**（F21-4）。
      `[UnibridgePreview] focus {...}` を返し、backendが `X-Preview-Focus` で渡す
- [x] frontend: 「これを見る」（増えたルート1行につき1つ）＋
      「〜に寄せています」の表示。**視点を捨てた時点で消える**ので嘘にならない
- [x] **撮影ジョブ側に寄せる仕組みは作らない**。視点が寄せた結果そのもの
- [x] ブラウザでの通し確認（F21-9）。画面でしか出ない不具合が1つ

### 途中で見つけて直したもの
- [x] **★撮影がシーンの `Camera.main` を動かし、次の保存でシーンファイルに
      書き込まれていた**（F21-6）。L2で入れた「同じシーンなら開き直さない」の
      副作用。撮影も専用カメラを通す形にして、シーンを触る経路を無くした
- [x] 「保存していません」の文言（F21-7）。消える話しかしておらず
      「放っておけば無かったことになる」と読めた

## 5. L3 / L4

### L3の判断材料（`findings.md` F22。**判断そのものは未着手**）

- [x] L3の判断材料を揃える（`plan.md` 5章の未検証5点）→ **5点すべて実測した。
      plan.mdの懸念4つは消えたか解けた**。5章の表を実測結果で書き直した
- [x] `EditorWindow` の棚卸し（225件 / ツール由来32件）と IMGUI/UIToolkit の判別（F22-1）
      → **`.uxml` を数えていたのが誤り**。MAの28件はInspector（42件）のもので、
      ウィンドウのものではなかった。ツールのウィンドウは**32件中21件がIMGUI**
- [x] `GetWindow(type)` で開けるか（F22-4）→ **32/32 開く**。詰まるのは初期化
- [x] `SendEvent` が IMGUI / UIToolkit の両方に届くか（F22-5）
      → **両方届く。しかも `SendEvent` が返った時点で処理済み**（フレームを跨がない）
- [x] 撮影経路（F22-6 / F22-7 / F22-8）
      → **`ReadScreenPixel` はOSのキャプチャ経路で、失敗すると `NSException` で
      Unityごと abort する（`try/catch` 不可）。** 代わりに `HostView.GrabPixels` なら
      OSを通らずに撮れる（NDMF Console を実際に撮った）。ただし internal ＝バージョン負債。
      **ドック中のウィンドウを撮るとGPUワーカーで SIGSEGV**するので1枚ずつ浮かせる
- [x] Retinaの点とピクセル（F22-7）→ RenderTextureはピクセル、矩形はポイント
- [x] GUI常駐とアップロードの排他（F22-10）→ 既知の事実で足りる。新規実測はしない
- [x] リスクを詰める追加実測（F23）→ **ドックに載っていると1枚でも撮れない**。
      ツールが自分で開いたウィンドウは必ずドックに載る。**先に浮かせた実体を作っておけば
      ツール側の `GetWindow` がそれを初期化する**ので両立できる（NDMF Consoleで確認）
- [x] **FaceEmo の `New Menu` がウィンドウを出さない件**（F23-4）→ **決着（F24〜F26）**。
      `New Menu` は**ウィンドウを開くコードを持っていない**（シーンにGameObjectを作るだけ＝
      `writes: "scene"`）。本当の入口は **CustomEditor のボタン**で、しかも
      `Target Avatar` 未設定だとボタン自体が出ず「Please specify the target avatar.」になる
- [x] **インスペクタ経路の実測**（F26）→ **撮れて、押せた**。浮かせた `InspectorWindow` を
      `GrabPixels` で撮り、`SendEvent` で FaceEmo の折りたたみを開くところまで確認。
      **使った型は `InspectorWindow` と `IMGUIContainer` だけ＝ツール名に依らない**。
      `SendEvent` が `False` を返すのは経路ではなく**座標**のことがある（F26-2）
- [x] `Target Avatar` を差す導線（F26-5）。◉ → `ObjectSelector` を撮って選ぶ、で足りた。
      **読み通りに通った**（F32-2 / F32-3）
- [x] **L3をやるかどうかの判断** → **やった**。5.5がその記録
- [x] **L4: `schemaVersion` / 3分類のエラー報告 / `writes` 申告**（`plan.md` 5章）→ **F35**

## 5.6 L4の実装（レシピ）

**動いた**（F35）。**Unity側のコードは1行も増えていない**（`unity-editor/` は無変更）。

- [x] `~/.unibridge/tool-data/adapters/*.json`。**ファイル名がそのままid**
      （JSONに`id`を持たせない。食い違うバグの種類を増やさない）
- [x] `ensureToolData()` を1階層だけ潜れるようにした（**上書きしない保証はファイル単位のまま**）
- [x] zodのスキーマ。`schemaVersion` / `writes` は必須
- [x] ステップ3種（`add-component` / `set-property` / `run-menu-item`）。
      **すべて既存プリミティブへの写像**で、新しい操作を作らない
- [x] ★`set-property` が指せるのは**同じレシピの中の `add-component` だけ**（F35-3）。
      「型で既存のを指す」は同じ型が2つある時に決められず、
      先頭を選ぶと「別のコンポーネントに書き込む」を静かに踏む
- [x] `GET /api/tool-adapters` の**4分類**（F35-4）。要求の3分類に対し、
      「読めなかった理由」を`parse-error`（行・列付き）と`invalid`に割った
- [x] ★カタログが無いことを「型が無い」と言わない（F35-2。`unverified`）
- [x] `writes` の**下限**をステップから決め、下回る申告は`invalid`。上回るのは許す
- [x] D26の突き合わせ: `adapter-outcomes.json`（`{id, mode}`キー、`ever*`は下ろさない）
- [x] 実行は新ジョブ `tool-adapter-run`。**`idempotent` は付けない**（D20）
- [x] ★**1ジョブの中で順に叩く。子ジョブを積まない**（concurrency=1でデッドロックする。
      前例: アップロードも1ジョブでプラットフォーム数だけ回している）
- [x] 履歴: ★**シーンを書き換えるステップを持つレシピだけ控える**（F35-1）。
      メニュー実行を履歴から外した判断と同じ線に乗せる
- [x] 入口で断る（`POST /api/jobs`）。**キューにもUnityにも触る前に**（F35-4）
- [x] frontend `ToolAdaptersPanel`。**読めなかったレシピも並べる**（一番大事な仕事）
- [x] 配布する既定レシピを1本（`tool-data/adapters/`）。
      **`check:tool-names` の走査対象外＝ツール名を書いてよい唯一の場所**
- [x] 実測: 4分類（`dev/l4-load.mts`）/ ルートと入口（`dev/l4-routes.mts`）
- [x] 実測: **本物のUnityで通した**（`dev/l4-e2e.mts`。3ステップ1.0秒、
      F15-4の穴がコード0行で塞がった）
- [x] 実測: **レシピ全体を履歴1件で戻せた**（`dev/l4-revert.mts`。F35-6）
- [x] 実測: **途中で落ちたレシピ**（`dev/l4-partial.mts`。F35-7'）。
      わざと壊す仕掛けは要らなかった——**ローダはプロパティ名の実在を見ない**ので、
      存在しない名前を書けば `ok` のまま実行されてUnityの中で落ちる。
      2種類（3ステップ目で落ちる／1ステップ目で落ちる）を通し、
      部分適用が現物で残っていることと、履歴1件で戻せることを確かめた
- [x] **この実測で見つけて直した2件**:
      F35-9 総数を「試したステップの数」で数えていた（3ステップのレシピが
      1つ目で落ちると「0/1ステップ」と出る）／
      F35-10 失敗時の逃げ道が**前回の結果**を出しうる（`jobId` で照合するようにした）
- [x] **ブラウザでの画面確認**（F38）。別プロファイルのChrome CanaryにCDPで繋いで
      通しで押した（ハーネスは `packages/backend/dev/browser/`）。
      **画面でしか出ない不具合が10件**あり、**全部直して同じ経路で確かめ直した**。
      重いのは3つ——★行がパネルを横に突き破って**「実行」が画面の外に出る**（配布
      レシピ1本だけでも起きる。F38-1）／★読めなかった理由が**1文字ずつ縦に**折れる
      （F38-2）／★失敗すると**同じことを2回、1回目は生のスタックトレース**で出す（F38-3）。
      本物の `~/.unibridge/tool-data` は触らず `UNIBRIDGE_TOOL_DATA_DIR` で
      一時ディレクトリを見せ、わざと壊した5本を並べた
- [x] ★**独立レビューを受け直した**（F36）。ただし**3体中1体しか返っていない**
      （残り2体はまたセッション上限）。返ったのは**画面とAPIの契約**を見た1体で、
      16件のうち12件を直した。**ローダと実行時はまだ独立レビューを受けていない**
- [x] ★**ローダ（`adapters.ts`）と実行時（`adapter-run.ts`）の独立レビュー**
      → **両方返ってきた**（F40 / F41。それぞれ22件・19件）。1ファイルずつ、
      「そのファイルが守ると宣言していること」だけを渡して投げた。
      挙がったものを**先に再現してから**直し、ローダ11件・実行時9件を直した。
      重いのは、★★日本語のファイル名が実行できない（一覧には出るのに
      「見つかりません」）／★★カタログの形が違うとレシピ一覧が丸ごと500で消える／
      ★★Play Modeに入っても止まらず「すべて適用しました」と出る／
      ★★メニューが消したものを1件も拾っていない／
      ★★同じ型2枚＋メニュー実行でD24が素通りする。
      **自分がF38で書いた `locateJsonError` にも2件**（正規表現が本文の数字を
      拾って「確信を持った嘘」を出す／抜粋の窓は誤りを跨ぐので端はどちらも1行ずれる）
- [x] ★**F41で直したぶんのUnity実測** → **通した**（F43）。ライセンスは
      **取り直す必要が無かった**——プライベートWi-Fiアドレスを本当に「オフ」に
      したら、元からある紐付けがそのまま通った（F42。`networksetup -getmacaddress`
      と `system_profiler` の2つで確定できる）。
      `l4-e2e`（3/3）・`l4-partial`（2/3で停止→巻き戻し）とも**回帰なし**。
      ★**メニューを跨いだ添字を断つ門**は `dev/l4-menu-index.mts` を新設して実測——
      3ステップ目は `tool_adapter_index_untrusted` で**Unityに届く前に**止まった
- [x] F41の門のうち**残り3つは実測できていない**（Unity側にその状況を作れない）:
      Play Modeで止まる／消えたアセットを拾う／メニューが落ちた時に観測を拾う。
      Play Modeの経路は `av3emulator` を入れれば作れる（context.md 2章の種類D）
      → **2026-08-25に決着**（F44。6章の「F43-4に残していた3つ」を参照）。
        `av3emulator` は入れず、使い捨てのプローブ（`probe/UnibridgeProbeL4.cs`、
        メニュー項目6つ）で作った。前2つは実測して緑、
        3つ目は**ほぼ到達しない経路**と分かったので測らないことにした（F44-6）
- [x] SSEが一瞬切れると**まだ走っているジョブを失敗として出す**（`lib/jobs.ts`）→ **直した**（F39）。
      接続が切れても諦めず、`GET /api/jobs/:id` で状態を見に行って決着させる。
      諦めるのは20秒読めなかった時だけで、そのときも「失敗」とは言わない。
      同じ書き方の写しが**6箇所**あったので全部 `watchJob` に寄せた
      （L1・L2・L3・履歴・アップロード・プレビューにも同時に効く）。
      ★**CDPで進捗ストリームだけを遮断して実測**（`dev/browser/30`・`31`）——
      Hierarchy更新は40.7秒エラー無し、レシピは3.5秒で**戻り値まで受け取れた**
- [x] 訳の経路（`failureCode` → `tCode`）→ **画面で通した。通っていなかった**（F38-4）。
      Unityの例外がそのまま上がる経路（＝いちばん普通の失敗）は `failureCode` が
      空のままで、日本語の画面に英語の一行が出ていた。コードを付けて訳すようにし、
      スタックトレースは1行に畳んだ

## 5.5 L3の実装（`plan.md` 7章。**2026-08-22に3件の独立レビューを受けて全面改稿**）

> 初版の重い誤り2つ: 「`ping` で無応答を検知できる」（**できない。両方向に嘘をつく**）と
> 「`DAEMON_MODE` を切り替えればGUIになる」（**記録用の定数で切替点ではない**）。

### L3-a GUI常駐（これが安定しないと以降の実測が信用できない）
- [x] `launch()` の引数をモードで分岐（`-batchmode` を外す / `graphicsApiArg(gui)` /
      xvfbに `-s "-screen 0 1920x1080x24"` / `-burst-disable-compilation`）。
      **`DAEMON_MODE` は記録用。切替点ではない**
- [x] `ensureDaemon` のメモリ上の再利用判定に `mode` を足す（今は projectPath/toolsStamp/ping のみ）
- [x] `getDaemonStatus()` に `mode` を出す（無いと「今はbatchなので使えない」を画面に書けない）
- [x] モードの粒度は**常駐単位**。切り替えは明示操作で1回だけ再起動する
- [x] **★`PumpDaemonQueue` にメインスレッドの鼓動（`lastTickMs`）を足し、`/status` に出す。**
      backendの死活判定はpingではなくこれを見る。ドメインリロード中は猶予を伸ばす
- [x] **ドメインリロード中の猶予**（`pingWithReloadGrace`）。GUIではUnityが自分で再コンパイルし、
      その間 ping が落ちる。猶予無しだとリロードのたびに殺すことになる
- [x] 凍結監視（`scheduleFreezeWatch`）。**応答が無いときは何もしない**（リロードかもしれない）。
      応答したうえで `lastTickAgoMs` が閾値を超えた場合だけ落として起動し直す
- [x] 起動時にモーダル脱出フックを常設（**後付けでは効かない**）。
      ★載せ先は `EditorApplication.update` では**なく** UIElements のスケジューラ（F28-1/2）
- [x] `/escape-modal`（受信スレッドが答える。詰まっているメインスレッドを待たない）
- [x] ポンプの再入ガード（入れ子ループから2本目が走るのを止める。F28-3）
- [x] 凍結判定を busy/idle で分ける（**単一閾値は正常な長い処理を殺す**。F28-4）
- [x] 凍結監視の重なり防止／固まっている常駐に `/shutdown` を投げて15秒待たない
- [x] 窓が消える9経路の告知を `stopUnityDaemon` に一箇所で持たせる（GUIのときだけ）
- [x] アイドルの扱い: GUIは別枠（`guiIdleMs` 既定60分）。**撮影で延命する導線はL3-bで足す**
- [x] 未保存のシーン変更を抱えたまま落ちるときの告知（`/status` の `dirtyScenes`。F28-5）
- [x] 受け入れ条件（**「pingが返り続ける」では不十分**）:
  - [x] **わざと `DisplayDialog` を踏ませ**、自動復帰する（F28-7。固まってから73秒で復帰）
    - [x] ただし**FaceEmo固有の経路**（MA/VRCSDKを欠いた環境の `CanLaunch()`）は未実測
          → **未実測のままクローズ**（2026-08-25）。そういうプロジェクトを
            別に用意しないと測れない。必要になったら測る
  - [x] **わざとドメインリロードさせても殺されない**（F28-7。落ちていたのは4〜6秒）
  - [x] GUI常駐でプレビューが今までどおり撮れる（F28-7。640x360/50ms）
    - [x] **Linux（linux-host）でのGUI常駐は未実測**。macOSは GUI/batch とも `-force-metal` なので
          `vulkan → glcore` の切り替わりを踏んでいない
          → **未実測のままクローズ**（2026-08-25）。実機がLinuxでないと測れない
- [x] ★GUIに切り替えると**ツールが勝手にプロジェクトを書き換える**ことを伝える導線（F28-8）
      → **F33**。文章だけでは弱いので、**GUIで起こす直前の `git status` を控えて
      「増えた差分」を出す**ようにした（`unity/gui-writes.ts` / `GET /api/unity/gui-writes`）。
      控えは**Unityを起こす前**に取る（起動後だと起動時の書き換えが控えに入って消える。
      実測で40ms前に取れていた）。常駐が落ちても控えは捨てない（落ちた後こそ見たい）
  - [x] 5つの状態（`watching` / `not_gui` / `not_git` / `other_project` / `error`）を
        Unity抜きで実測。**見張っているふりをしない**
  - [x] 上部バーに `GUI` バッジ、L3のパネルに注意書き＋「増えた差分を見る」
  - [~] ★**餌（`legacyClampBlendShapeWeights: 0`）は再現しなかった**（F33-4）。
        GUIで起こしただけでも、`VRCSdkControlPanel` を開いても書き換わらない。
        起きるのは**検証が実際に走った時**。押して走らせるところまでは測っていない

### L3-a2 `Selection` をどう持つか決める（★D22と正面衝突）→ **解決。案1を採用**
- [x] `InspectorWindow.isLocked` を実測（F29）。反射で読み書きでき、`Selection` を空にしても、
      **別リクエストから見ても、別のものを選んでも**対象を保持する
- [x] **D22は変えない。** `Selection` は今までどおり立てて戻し、L3の対象は施錠が持つ
- [x] 施錠したまま `SendEvent` が通り、押しても `Selection` は汚れないことも確認

### L3-b 撮る

**動いた**（F31。2026-08-24にライセンス再発行後に実測）。

- [x] `unity-editor/UnibridgeWindows.cs` を新規作成（**反射をこの1ファイルに閉じ込める**）
- [x] **`EDITOR_SCRIPTS` に足す**（`projects/editor-scripts.ts`）。
      partial classなので**1本欠けると全操作が死ぬ**
- [x] `ListEditorWindowTypes`（宣言元アセンブリと `builtin` を返す。**型名をfrontendに持たせないため**）
- [x] `OpenEditorWindow`（`CreateInstance` + `ShowUtility`。返り値に `GetInstanceID()`。
      **重複排除が無い**ことはUIにも書いた）
- [x] `ListEditorWindows`（`parentKind` を必ず返す。`none` / `unknown` も区別する）
- [x] `CaptureEditorWindow`（**親が `HostView` と確認できた場合のみ撮る**＝肯定形）
- [x] `CloseEditorWindow`（既に閉じている場合も失敗にしない）
- [x] 返り値に `pixelsPerPoint` と `position` を含める（frontendに定数2を焼き込まない）
- [x] **世代ID＋ウィンドウID＋絵のハッシュ**を返す。
      世代は `static readonly` なので**ドメインリロードでも変わる**（要求より厳しい側）
- [x] backend: BullMQには載せないが**`runUnityJob` は通す**
- [x] `requiresGui` のジョブ実行中はキャプチャ／入力を断るゲート（`isSpawnedUnityRunning`）
- [x] 新しい失敗の `ApiErrorCode` + i18n（ja/en）
- [x] frontend: `EditorWindowsPanel`（一覧・開く・撮る・閉じる）
- [x] アイドルのリース → **別途不要だった**。`runViaDaemon` が毎回
      `scheduleIdleShutdown()` を呼ぶので、撮るたびにGUIの60分が延びる
- [x] 実測: batchモードの門が**Unityを起こさずに**断る（13ms）
- [x] 実測: コンパイルが通る（型223件 / 本体以外76件）
- [x] ★実測: **ドックに載った窓への肯定形の門が本当に止まる**。
      断ったあともエディタは生きていた（F31-1）
- [x] 実測: **上下反転を戻せている**（撮れた絵の文字が読める向き。F31-2）
- [x] 実測: `GetInstanceID()` はリクエストを跨いで安定。閉じた後は「もう開いていません」
- [x] 実測: `position` はやはりリクエスト間で動く（毎回返す設計が正しかった）
- [x] 確認: ブラウザにFaceEmoの窓が出る（**ただし中身は "not initialized"**。F31-4）
- [ ] ~~真っ白対策の2回撮り~~ → **効く場面が狭いと分かった**（F31-3）。
      同じリクエストの中ではエディタが1フレームも進まないので、空なら何回撮っても空。
      無害なので残すが、これを頼りにしない

> （**この2つは L3-d / L3-e で解けた**。F32。ここから下の注記は経緯として残す）
>
> ★**L3-bだけでは「ツールの絵が出る」までは行かない**（F31-4）。
> 型から開いた窓は初期化されていない。`OpenEditorWindow` の本当の役割は
> 「ツールの代わりに開くこと」ではなく、**「ツールが後で拾う実体を、
> ドックではなく浮いた状態で先に置いておくこと」**。中身が出るのは
> ツール自身の入口（L3-d / L3-e）を通した後。
>
> ★**ツールが自分で開いた窓はドックに載る＝撮れない**（F31-5）。
> 先に浮かせておくことは体裁の話ではなく、撮れるかどうかの分かれ目。

### L3-a2の実装（L3-dの前提。これが無いとインスペクタは空のまま）

**動いた**（F32-1）。

- [x] `SetEditorWindowTarget`（`isLocked` を反射で立てる。窓が実際に見ているものを返す）
- [x] **`Selection` を立てた直後に施錠すると空を固定する**。`RepaintImmediately()` を
      1回挟んでから施錠する（F29のプローブは偶然これを挟んでいた）
- [x] キュー外（アセットを1バイトも書かない。撮る側と同じ扱い）
- [x] 実測: `inspectedName` が対象を指し、`selectionAfter` が空＝**D22を破っていない**

### L3-c 押す

**動いた**（F32。`redis-server --daemonize yes` で**本番と同じキュー経路**で測った）。

- [x] `SendEditorWindowInput`（世代IDを**必須**で受け取る）
- [x] **キュー内に置く＝履歴に載せる**（書き込む操作）。`idempotent` は付けない（D20）
- [x] `GET` ではなく `POST`（`RepaintImmediately` と `Selection` 変更の副作用がある）
- [x] 送れる種類は**白名簿**（`Repaint` や `ExecuteCommand` を外から送らせない）
- [x] 押した結果**あらたに開いた窓を差分で返す**（◉→選択窓。型名は判断に使わない）
- [x] 「効かなかった」を失敗として出さない（F26-2）
- [x] **入力種別**: 白名簿の7種すべて実測した（F32-8 / **F34**）。
      - `MouseDown`/`MouseUp`/`KeyDown`/`KeyUp`+`keyCode` … 効く（F32-8）
      - `ScrollWheel` … 効く。**可逆で対称、向きも画面の名札と合っていた**（F34-1）。
        1単位≒18点と分かったので、画面は定数`3`をやめて**見えている高さの8割**を送る
      - `MouseDrag` … 効く。転がし棒を掴んで引ける（F34-3）
      - `Event.character` … 効く。**`keyCode`だけでは打てない**ことも確かめた（F34-4）
      - `MouseMove` … ★**受け取られない**（F34-2）。IMGUIの窓は見ていない。
        しかも空振りの警告が毎回出るので、当てにしない
- [x] ドック配下への**入力**は**撮影と同じ肯定形の門で断る**ことにした。
      可否そのものは測っていない——**撮れない窓はユーザーが見る手段が無い**ので、
      押させる意味が無いと判断した（F32-8）
- [x] 確認: ブラウザからFaceEmoのUIが反応する（F26の再現。さらに先まで行った）

> ★**`used`（`SendEvent` の戻り）を成否の判定に使わない**（F32-4）。
> `Return` を送った時は `used=0` のまま窓が閉じて値も差さった。
> 判定材料は**絵のハッシュと窓の増減**のほう。

### L3-d `ObjectField` の ◉ → `ObjectSelector`

**動いた**（F32-2 / F32-3）。

- [x] `ObjectSelector` は `HostView` で開く＝**撮れる**（F26-5の読みが当たった）
- [x] 撮って選ぶ: 行をクリック→反転表示、`Return` で確定して閉じる
- [x] 確認: `Target Avatar` に `Plum` が差さり、
      `Please specify the target avatar.` が **`Launch FaceEmo`** に変わった

### L3-e ★L3の動機そのもの

**動いた**（F32-5 / F32-6）。

- [x] **先に** `MainWindow` を浮かせて作っておく → Launchを押す →
      `opened: []` のまま窓の幅が変わった＝**ツールがこちらの実体を拾った**（F24-4）
- [x] 撮る: `Expression Patterns` / `Expressions` / `Apply to Avatar` まで
      完全に描かれた 2136x1400px（F31-4の空の `MainWindow` とは別物）
- [x] 押す: `Show Tree View` を押して `Tree View` ペインが出た
- [x] ここまでで製品コードに出てくるUnityの型は
      `InspectorWindow` / `ObjectSelector` / `EditorWindow` / `IMGUIContainer` だけ。
      **ツールの型名もメソッド名も1つも無い**（`pnpm check:tool-names` も通る）

### GUI化がL1/L2に及ぼすもの（L3-aと同時に決める）
- [x] `menu-outcomes` は `mode` キーなので**batchの記録が使えなくなる**
      → **警告する側にした**（止めない）。このモードの記録が0件で他のモードの記録が
      在るときだけ、上に1行出す。行ごとに「未記録」を出すと100件全部に付いて読めなくなる。
      ★**警告バッジが消えるのは「安全になった」からではない**、が伝えたいこと
- [x] `menu-items.json` のモード不一致を検査する
      → `MenuItemCatalog` は前から `mode` を持っていたのに誰も突き合わせていなかった。
      **一覧を捨てずに不一致だけ出す**（作り直しはUnityを起こす作業なので、
      勝手に捨てると「開くたびに空」になる）

## 6. 仕上げ

- [x] `findings.md` に実測と踏んだ罠を書く（**作業の区切りごとに逐次**）
- [x] Vault `Human/Projects/Unibridge.md` に節を足す
- [x] `dev/active` → `dev/done` へ移し、参照を張り替える
- [x] `pnpm check` を**フックとCIの両方**に載せた（2026-08-25）
      - `.githooks/pre-commit` … コミット時点で止める。有効化は
        `git config core.hooksPath .githooks`（クローンごとに1回）
      - `.github/workflows/check.yml` … フックを有効にしていないクローンと、
        `--no-verify` で飛ばしたぶんを拾う。Unityは要らない（`check` はNodeだけ）
      - ★**CIは 2026-08-25 の push で実際に走って通った**（46秒）。
        書いた時点では「上げるまで走らない」保険だったが、いまは両方効いている
      - 所要3.8秒。フックに載せて痛くない速さだと測ってから決めた

### F43-4に残していた3つ（2026-08-25に決着）

- [x] **Play Modeで止まる** … 止まった（F44-3）。`dev/l4-playmode.mts`
      ★副産物: **batchmodeでPlay Modeに入ると常駐が応答しなくなる**（F44-4）。
      凍結監視が自分で殺して立て直した。止めずに進む選択肢はそもそも無かった
- [x] **消えたアセット・消えたルートを拾う** … 両方拾った（F44-1）。`dev/l4-observations.mts`
- [ ] **メニューが落ちた時に観測を拾う** … **測らないことにした**（F44-6）。
      到達条件が「結果を書いた後・完了を返す前に転送が切れる」ミリ秒の窓しかなく、
      狙って作れない。コードは外した側に倒れている（`readResult()` が null なら何もしない）

> **`av3emulator` は入れなかった**（F44-0）。「Play Modeに入った状態で使う」ツールで
> メニューから入る導線があるとは限らず、しかも検証プロジェクトのパッケージ構成は
> L1〜L4の実測全部の土台なので、測るためだけに増やすと以降の条件が変わる。
> `probe/UnibridgeProbeL4.cs` に最小の項目を6つ用意した

### 積み残し（次の版で）

- [x] `menu-run.json` に **`jobId` を入れる**（2026-08-25、F45）。
      ★**`tool-adapter-run.json` は最初から持っていた**——F44-2bの「両方に無い」は
      間違いで、身元を見ずに読んでいたのは**ハーネスだけ**だった。
      本当に無かったのは `menu-run.json` の側（Unityが書くのでジョブidを知らない）。
      **読んだ直後にbackendが焼き込む**形にして、Unity側のコードは増やしていない。
      画面（`MenusPanel`）も突き合わせてから出すようにした
- [x] `exceededDeclaration` が見ていたのは **`Assets/` の直下だけ**だった（F44-5）
      → **(b)「判定に混ぜず、観測として別に出す」で実装した**（2026-08-25、F48）。
        `Assets/` 配下は**再帰**に広げ（既存フォルダの中は完全に盲点だった）、
        `ProjectSettings/` と `Packages/` は `createdOutside`/`deletedOutside` へ。
        Unity側の警告・画面の表示・200件で切る上限も入れた。
        `dev/l4-observe-wide.mts` で実測、3点とも緑
      → ★**判定そのものは構造上いつも false だと分かった**（F48-3）。
        申告が下限を下回るとローダが弾くので、実行に到達したレシピは必ず
        「申告 ≧ 下限 ≧ 観測」になる。`exceededDeclaration` はD26の意図を
        果たしていない。意味を持たせるなら比べる相手を
        **「申告 vs 観測」から「下限 vs 観測」へ**変えることになる（過大申告を言う方向）

### `exceededDeclaration` は変えない（2026-08-25に決着）

- [x] ★`exceededDeclaration` の比べる相手を変えるか（F48-3）→ **変えない**。
      `writes` は「この実行で何が起きたか」ではなく
      **「起こりうる書き込み範囲」を安全側に申告するもの**なので、
      **下限と観測を比べて過大申告を警告する必要はない**
      （広く申告した人を責める形になり、「狭く申告する方が得」を招く）。
      **D26は、各観測結果を具体的に表示・保存できていれば目的を満たす**とする
      ——観測6種はすべて結果ファイルにも画面にも出ている。
      **常に false になることは既知の事実として記録**するに留め、
      **削除・再設計は将来の別課題**とする（コード側にも同趣旨を書いた）
- [x] レシピのスキーマを `.strict()` にする（2026-08-25、F46）。
      ★**「いま通っているレシピが無効になる」は数えたら外れていた**——
      レシピは1本しか無く、未知のキーを持っていなかった。
      未知キーの理由も訳文にした（`tool_adapter_issue_unknown_key`）。
      `dev/l5-strict-schema.mts` で確認（**Unityも Redisも要らない**）
- [x] **`packages/backend/dev/` の使い捨てハーネス18本は残す**（2026-08-24決定）。
      `findings.md` の記述はほぼすべてどれかの出力が根拠なので、消すと
      「なぜそう言えるのか」を再現する手段が無くなる。実行しなければコストも無い。
      何がどれかは `packages/backend/dev/README.md` に一覧を置いた
