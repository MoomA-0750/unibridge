# Plan — プロジェクトに入っているエディタ拡張を unibridge から使う

対象リポジトリ: unibridge / ブランチ `feat/editor-tool-integration`
着手前の事実は `context.md`（**6章がレビューで判明した欠け。ここが設計の前提**）。実測は `findings.md`。

---

## 0. 方針（ユーザーが決めた前提）

> 独自実装するものは特定のツールだけに対応するものではなく**グローバルに効く部分**にして、
> 無理なら**全く別の形態**を考える（例えば個別ツールに対応させる実装を
> **拡張機能的に**入れられるようにするとか）

**「MAに対応する」「NDMFに対応する」という項目は作らない。**
作るのは Unity が全ての拡張に対して共通で持っている口のリモート化と、
そこで届かないものを**データとして**足す置き場。

| 層 | 中身 | ツール個別のコード |
|---|---|---|
| **L0** | ツール固有データの置き場 + 方針を守る機械的な歯止め + 常駐の地固め | — |
| **L1** | コンポーネント追加・削除／**配列要素の追加・削除**／**シーン内参照の編集** | 0行 |
| **L2** | メニュー項目の列挙と実行 | 0行 |
| **L3** | EditorWindow の配信（別判断） | 0行 |
| **L4** | 既存プリミティブの**レシピ**（L0のデータ置き場の一形態） | コアには入らない |

---

## 1. 初版から変えた点と、その理由

初版（`git show 46d4fca`）から3つ構造を変えた。**根拠はすべて `context.md` 6章**。

### 変更1: L1 の範囲を広げた（D15・D16 を新設）

初版は「コンポーネントを足せば、あとは既存の汎用Inspectorが担当する。新規実装0行」
としていたが、**これは成立しない**（`context.md` 6章A）:

- 配列・リストの要素を追加できない → **MA Object Toggle の中身が1件も入らない**
- `AvatarObjectReference.Get()` は `targetObject` を優先する →
  設定済みの参照は文字列を書き換えても**黙って無視される**

どちらも `SerializedProperty` の標準機能で、**完全に汎用**（ツール名を1文字も書かない）。
**この2つが無いとL1はMAに対して実用にならない**ので、L1の一部に格上げする。

### 変更2: L0 を先頭に置いた

「コアにツール名を書かない」は**規則だけでは保たない**。圧力は4方向から、
どれも「1行足せば今日の問題が消える」形で来る（危険なメニューの除外、内部コンポーネントの除外、
表示順、ツールごとの後処理）。
→ **ツール固有の知識を置いてよい場所を1つに決め、それ以外に書けなくする**（D17・D18）。

あわせて、L1とL2の**両方が前提にする常駐の地固め**をここでやる（D19〜D22）。
どれも数行〜10行で、後から足すと状態ファイルの互換や過去の実測の扱いが問題になる。

### 変更3: L4 を「C#のリフレクション実行器」から「既存プリミティブのレシピ」に変えた

**Unity側でマニフェストを読む手段が無い**（`context.md` 6章D-2）。
`JsonUtility` は可変形状を扱えずネスト10段で無言で落ちる。`Newtonsoft` は `using` できない。

→ **マニフェストは backend（TypeScript、zodがある）で解釈し、Unityへは
固定shapeの命令列を渡す。Unity側の新規コードは0行。**
中身は「プロパティ編集・配列要素追加・コンポーネント追加・メニュー実行」の**並び**にする。

これで `context.md` 6章A-3（MAの `InitSettings` が走らない）も解ける。
`InitSettings()` が設定するのは全部シリアライズフィールドなので、**既存の `apply-edit` で書ける**。
L4は新規機構ではなく**L0のデータ置き場の一形態**なので、後回しではなく最初から在る。

---

## 2. L0: 置き場と歯止めと地固め

### D17. ツール固有の知識は `~/.unibridge/tool-data/` にだけ置く

除外リスト・表示順・注意書き・L4のレシピを1箇所に集約する。
Unity と backend は**そのパスだけを知る**。
**frontend に表示上のツール名が出るのは許す**（翻訳・アイコン・並び順は表示の都合）。
ここを曖昧にすると「じゃあコアにも書いていいか」が毎回蒸し返される。

### D18. 方針を grep で守れる形にする

`unity-editor/*.cs` と `packages/backend/src/` に既知ツール名の文字列リテラルが
無いことを検査するスクリプトを1本足し、既存の `tsc --noEmit` / `eslint .` と並べて回す。
検査対象の語（`Modular Avatar` `NDM Framework` `FaceEmo` `nadena.dev` `jp.suzuryg` `anatawa12` …）は
D17のデータファイルから読む。**3か月後の自分が守れる形にしておく。**

### D19. accept をクライアントごとに分ける

`DaemonAcceptLoop` が `HandleDaemonClient` を直列に呼んでいるため、
`/run` の処理中は**次の接続をacceptしない**。結果として `ensureDaemon` の `ping(3000)` が落ち、
**書き込み中のUnityがSIGKILLされる**（`context.md` 6章B-4）。
あわせて `/status` に「今どのmethodを何秒実行中か」を返させる
（L2を入れるなら、5分間まったくの無表示は許容できない）。

### D20. リトライを冪等なものだけに限る／上限の前後関係を直す

ジョブに `idempotent` を持たせ、falseは `runViaDaemon` のリトライ経路から外す。
**backendの上限をUnity側より長くする**（今は逆で、backendが先に諦めるので
「Unityはまだ作業中なのに殺して再実行」になる）。

### D21. `readToolsStamp` を全スクリプトの内容ハッシュにする

`UnibridgeTools.cs` の mtime とサイズしか見ていないので、
**ファイルを分割した瞬間に「新しいファイルだけ直しても常駐が古いまま動く」が生まれる**
（`context.md` 6章D-1）。約10行。**分割の前提条件。**

### D22. 今のうちに足しておく小さいもの

- `PersistedState` に `mode: "batch" | "gui"` を足す（常に `"batch"` を入れるだけ）。
  L3で足すと、既存の状態ファイルに `mode` が無い互換を考えることになる
- **`Selection` はリクエスト内で `try/finally` により設定・復元し、跨いで持ち越さない**を規約にする。
  持ち越すとL3で「ブラウザの選択とUnityの `Selection` の同期」という今は無い問題が生まれる。
  逆順（先に持ち越し、後から絞る）は不可能
- メソッド表に **Play Mode を抜ける手段**を足す（`context.md` 6章B-6）
- ファイル分割は行数ではなく**コンパイル失敗の爆風半径**で切る。
  `UnibridgeTools.cs`（デーモン本体。ここが落ちたら全滅なので依存を増やさない）/
  `UnibridgeCatalog.cs`（`TypeCache` 依存）/ `UnibridgeMenus.cs`（`Selection` を触る唯一の場所）/
  将来 `UnibridgeCapture.cs`（未文書API依存）。
  **ディスパッチは `ResolveDaemonMethod` の明示的なswitchのまま**にする
  （属性ベースの自動登録にすると「登録されなかったことに気づけない」失敗が増える）

---

## 3. L1: コンポーネントと、値を入れるための2つの汎用機能

### D1. カタログは**平坦なリスト＋検索**にする。ツリーは作らない

`[AddComponentMenu("")]` は「Add Componentから隠せ」の慣用句で実測17件、
FaceEmoは属性が0件、VRChat SDKの2件はどちらも空文字（`context.md` 6章C-1）。
属性のパスで木を組むと、**Unity本体のフォールバック規則（属性が無ければ `Scripts/型名`、
空文字は隠す）を再実装することになる**。平坦なリストなら再現がほぼ不要。

### D23. 列挙の条件と、落としたものの説明可能性

- 条件: `[AddComponentMenu]` があり、**かつパスが空でない**
- 除外: abstract / generic / `ContainsGenericParameters` / `[Obsolete]` /
  **Editorアセンブリ由来のComponent**（AAOに実在。シーンに付けるとビルドで参照が解決できない）
- **落とした件数と理由を型ごとに保持し、カタログの隅に出せるようにする。**
  「なぜMA Merge Armatureが出ないのか」を後から調べられないと、
  パッケージ更新で静かに消えたときに気づけない

### D2. `structural-edit` の `op` を増やす。opは2つ、Unity側メソッドは4つ

新ジョブ種別は作らない。**まずシーンのみ**（Prefab版は後回し）。
`worker.ts` の巨大なif/else連鎖はこれ以上伸ばさず、
`op → { sceneMethod, prefabMethod, argsOf(data) }` の表に置き換える。

### D3''. 型IDは `"FullName, AssemblyName"` を第一、MonoScriptのGUIDを補助にする

**2026-08-20の実測で D3' を反転した**（`findings.md` F6）。

| 方式 | Component 449件のうち解決できた数 |
|---|---|
| `Type.GetType("FullName, AssemblyName")` | **449 / 449** |
| MonoScript の GUID | **209 / 449** |

GUIDが引けないのは `UnityEngine.CoreModule`(27) や `Physics2DModule`(28) など
**MonoScriptアセットを持たないビルトイン**。「GUIDを第一」だと半分が表現できない。
`AssemblyQualifiedName` の `Version=` 問題は、**バージョンを含まない
`"FullName, AssemblyName"` 形式を使えば起きない**（449/449で解決することを実測済み）。

→ `{kind:"qualified", name:"Ns.Type, Asm"}` を主、`{kind:"script", guid}` を副に持ち、
**両方あれば突き合わせる**。GUIDは名前空間リネームに強いので、補助として持つ価値はある
（`FindAssets("t:MonoScript")` は4105件13ms、全件 `GetClass()` しても34msで無視できる）。

**単純名での解決は禁止。** 単純名が衝突しているComponentが3組7件あり、
`AvatarActivator` は **MA / AvatarOptimizer / NDMF の3つで同名**。
現行 `UnibridgeTools.cs:1219` の `ResolveTypeByName` は先勝ちなので、
アセンブリの読み込み順しだいで別ツールの型を掴む。FullNameの衝突は0組。

### D4'. `newComponentIndex` は `Array.IndexOf(実体)` で取る

末尾決め打ちにしない。`[RequireComponent]` で複数生えるケースがあり
（MA Blendshape Sync を足すと SkinnedMeshRenderer も付く）、
`AddComponent` が null を返した場合（abstract / `[DisallowMultipleComponent]` 違反）
末尾は**無関係な既存コンポーネント**を指す。nullは明示的に失敗にする。

### D24. 【重要】`componentIndex` を指すリクエストには**期待する型を同送して照合する**

`componentIndex` は**シーンを触っていなくてもずれる**（missing scriptの増減、
Prefabアセット側の変更、既存の `RevertRemovedComponent`、`[RequireComponent]` の自動追加）。
**実測で確認済み**（`findings.md` F9）: Prefabアセット側にコンポーネントを足して並べ替えると、
開いているシーンのインスタンスの並びが**即座に追随する**
（`Transform, BoxCollider, Light` → `Transform, SphereCollider, BoxCollider, Light`）。
`ApplyGameObjectEdit` は範囲チェックしかしないので、範囲内なら
**別コンポーネントに黙って書き込んで保存する**（`context.md` 6章C-3）。

**削除機能を入れると、この経路が既存の `apply-edit` にも開通する。**
不一致は `stale_view` として拒否する。`api-errors.ts` に既に同じ発想のコードがあるので1つ足すだけ。
`jobs/types.ts:186-190` に「Unity側は一覧の添字ではなくこのidで現物と突き合わせてから戻す」と、
このリポジトリが同じ教訓を学習した記録がある。

### D5'. 削除は Unity の判定に任せ、**文言ではなくコードを返す**

`[RequireComponent]` の依存グラフを自前で組まない。`DestroyImmediate` が失敗すると
Unity自身が理由を出すので、それを**コードとパラメータ**に直して返す
（`{"code":"required_by","params":{"by":"VRCPhysBone"}}`）。
backendは日本語を持たない方針（`api-errors.ts` 冒頭）を崩さない。
`Transform` / `RectTransform` は候補に出さない。
**削除後に `GetComponent` で消えたことを確認する。**
実測（`findings.md` F8）で確定: `DestroyImmediate` は**例外も戻り値も返さず、
エラーログを出して対象を残す**。

```
[Error] Can't remove AudioSource because VRCSpatialAudioSource (Script), … depends on it
[Error] Can't destroy Transform component of '…'. … not allowed.
```

**実装の罠**: `RequireComponent` を2つ以上持つ型が**24件**あり、単数形の
`GetCustomAttribute<RequireComponent>()` は `AmbiguousMatchException` を投げる。
必ず `GetCustomAttributes<T>()`（複数形）を使う。

### D25. Prefabインスタンス由来のコンポーネントの削除は removed-override になる

GameObject側では既に `removalKind`（`plain` / `added-override-removed` / `removed-override`）を
作り込んでおり、戻す側（`RevertRemovedComponent`）も存在する。
**コンポーネントで同じ嘘を再発させない**。既存のrevert経路に接続する。

### D15.【新設】配列・リスト要素の追加・削除

`SerializedProperty.InsertArrayElementAtIndex` / `DeleteArrayElementAtIndex` / `arraySize`。
**完全に汎用**で、MA Object Toggle / Shape Changer / Parameters だけでなく、
リストを持つあらゆる拡張のコンポーネントに効く。
**これが無いとL1はMAに対して実用にならない**（`context.md` 6章A-1）。

### D16.【新設】シーン内オブジェクトへの参照の編集

バックログの「(b)」。既存Inspectorは `IsAssetReferenceType` で
**Component と GameObject を編集対象外にしている**（`:1251-1257`）。
`ModularAvatarOutfitRoot.armatureRoot` のような素の `Transform` フィールドは
これが無いと設定できず、`AvatarObjectReference` も `targetObject` 側を触れないと
**設定済みの参照を直せない**（`context.md` 6章A-2）。
識別方式はシーン=`GlobalObjectId` / Prefab=ヒエラルキーパスの既存2本立てをそのまま使う。
あわせて **参照を外す（`(None)` にする）** も入れる。

### D6. 書き込みなので既存の履歴に載せる

`beginHistoryEntry` / `finishHistoryEntry`。付け外しで試すものなので、巻き戻しは必須。

---

## 4. L2: メニュー項目の列挙と実行

**L2は「opを1つ足す」ではなく別種の実行モデル。**
D26は解けた（`findings.md` F3）。ただし **`TryLoadScene` の修正が前提条件**。

### D7. `TypeCache` で全部拾う。内蔵の表を持たない

`TypeCache.GetMethodsWithAttribute<MenuItem>()` + `Menu.GetEnabled` + `ExecuteMenuItem`。
ただし列挙時に落とすものがある（D27）。

### D8'. 入口は2種類ある。**引数の形で分岐する**

- `Selection.activeGameObject` を見るもの（NDMF bake）→ `Selection` を立てて `ExecuteMenuItem`
- **`MenuCommand` しか見ないもの（MA Setup Outfit）** → `ExecuteMenuItem` では context が渡らない。
  **シグネチャが `(MenuCommand)` のメソッドは `MethodInfo` を直接 Invoke する**

型名ではなく**引数の形**で分岐するので汎用性は保たれる。
**副次効果**: contextが入れば Setup Outfit は失敗経路に入らないので、
`ESOErrorWindow.InitStyles()` が batchmode で `EditorStyles` を触る罠も回避できる。

### D26'.【解決】実測で答えが出た。`TryLoadScene` を直すのが先

**2026-08-20に実測（`findings.md` F3）。疑いは事実だった。しかも想定より悪い。**

```
ExecuteMenuItem("Tools/NDM Framework/Manual bake avatar") = True / 1670ms
bake後のルート: … | Plum | Plum(Clone)      ← 生成物はシーンに出る
bake後の scene.isDirty = False               ← ★汚れたことになっていない
Assets直下に増えたもの: ZZZ_GeneratedAssets  ← ディスク側は残る
→ OpenScene(同じパス, Single) → Plum(Clone) は消えた（ログ0件）
```

良い知らせ: **bake は batchmode の常駐で普通に動く。**1.7秒。GUIもPlay Modeも要らない。

悪い知らせ: **`isDirty` が `False` なので「未保存の変更があるか」で判断できない。**
「dirtyなシーンの差分を取る」という元の案は**成立しない**。

→ 決定を3つに分ける:

1. **`TryLoadScene`（`UnibridgeTools.cs:78-118`）に
   「すでに同じパスが開いていれば `OpenScene` を呼ばない」を入れる。これが前提条件。**
   判定は `isDirty` ではなく**開いているシーンのパス一致だけ**で行う
2. メニュー実行は**実行・観測・後始末を1リクエストの中で完結させる。**
   「実行するリクエスト」と「結果を見るリクエスト」を分けない
3. 結果には **`addedSceneRoots[]`（増えたルートのGlobalObjectId）** と
   **`createdAssets[]`（`Assets`直下の差分）** を載せる。
   `isDirty` は使わない。ディスク側の生成物（`ZZZ_GeneratedAssets`）は
   シーンから参照が消えると**孤児として溜まる**ので、これも見せる

### D27'. 列挙から落とすもの（実測で件数が確定）

実行時列挙は **419メソッド / 421属性、0ms**（`findings.md` F12）。落とすもの:

- **validate関数**（`[MenuItem(path, true)]`）**82件**。
  `MenuItem.validate` は**publicフィールド**なので素直に読める（D27の懸念は解消）
- `CONTEXT/…` **89件**。`MenuCommand` 必須で `ExecuteMenuItem` から対象を渡せない。
  しかも**対象が無くても `True` を返す**（F4）ので、残すと嘘の成功を報告することになる
- `internal:` 始まり **14件**
- **宣言元アセンブリが `UnityEditor.*` のもの**。`UnityEditor.CoreModule` だけで**146件**

**MAのトップレベルbakeは validate が実際に孤立している**（`findings.md` F5）:
`Tools/Modular Avatar/Manual bake avatar`（本体）に対して
validate は `Tools/Modular Avatar/Manual **B**ake **A**vatar` にあり、
**Unityのパス照合は大文字小文字を区別する**ので効いていない。
→ 一覧には「validateの対があるか」を持たせ、**対が無い項目は区別して見せる**。
`Menu.GetEnabled` が `True` でも安全に実行できるとは限らない
- `Assets/…`（Projectウィンドウの選択が前提）
- ホットキー接尾辞（`%` `#` `&` `_`）と `...` を剥がす。`MenuItem` は `AllowMultiple`
- **宣言元アセンブリがUnityEditor/UnityEngine系のもの**
  （`File/Exit` や `Assets/Reimport All` を一覧に出さない。ツール名は書かずに実現できる）

### D28'. `ExecuteMenuItem` の戻り値は**成功を意味しない**。ログを併記する

実測（`findings.md` F4）:

| 呼び方 | 戻り値 | 実際 |
|---|---|---|
| 存在しないパス | `False` | エラーログあり |
| 選択なしで NDMF bake | `False` | **validateは尊重される**（静かに拒否） |
| `CONTEXT/…` を対象なしで | **`True`** | **何も起きていないのに true** |
| bake（成功パス） | `True` | **`NullReferenceException` が3件出ていても `True`** |

戻り値で分かるのは「メニュー項目を叩けたか」だけ。
→ **実行中の `Application.logMessageReceived` を捕まえ、
`[Exception]` / `[Error]` を結果に添える。** これをしないと失敗を成功として報告する。

### D9'. `Menu.GetEnabled` は `Selection` を立てた**後**に呼ぶ

validate関数は `Selection` を読む（NDMFの `ValidateManualBakeGameObject` がまさにそれ）。

### D29'. トグル型は `Menu.GetChecked` で描く。ただし **batchmodeでは1手ずれる**

NDMF の `Apply on Play` / `Apply on Build` / `Enable Previews` は状態を持つチェック項目。
ボタンとして出すと、**押して外した次のアップロードが
非破壊改変なしでVRChatに上がる**（気づくのはゲーム内）。

**実測で分かった制約**（`findings.md` F11）:

```
初期値=False → トグル実行 → GetChecked=False（追随しない）
             → もう一度  → GetChecked=True （前回の結果が今ごろ出る）
```

NDMFは `Config.OnChange` → `EditorApplication.delayCall` → `Menu.SetChecked` と繋いでおり、
**batchmodeでは delayCall が自動で回らない**。
`EditorApplication.Internal_CallDelayFunctions()`（非公開）を呼ぶと正しくなることは確認済み。

→ 非公開APIに寄りかからず、**トグルは「実行はできるが表示中の状態は保証しない」**として扱い、
現在値が取れない旨をUIに出す。状態が取れない項目とはUI上で明確に分ける。

### D10''. 危険性は**振る舞いの実測**で記録する。`mode` をキーに含める（実測で前提が変わった）

**batchmodeのモーダルは、固まらず、しかも安全側に倒れる**（`findings.md` F13）:

```
DisplayDialog(OK/Cancel) -> False (0ms)
DisplayDialogComplex     -> 1     (0ms)   ← Unityの慣習では ok=0 / cancel=1 / alt=2
DisplayDialog(OKのみ)    -> False (0ms)
```

つまり**破壊的操作の確認は無人で「いいえ」と答えられる**。
着手前に恐れていた「無人でOKが押される」は起きない。

ただし裏返しとして、**確認を求めるツールは黙って何もせず終わる**。
`ExecuteMenuItem` は `True` を返すので（D28'）、
**「成功したのに何も起きていない」が起きる**。`createdAssets[]` の差分と
ログの併記でしか気づけない。

**GUIモードでは本物のモーダルが出て誰も押せないので永久に止まる**（こちらは未実測）。
L2で「安全」と記録した項目が、L3導入後に無反応の原因になる。
→ 記録は `{path, mode} → outcome`。今1つフィールドを足しておけば済む。

### D30. ドメインリロードで中断されたことを記録する

実行前に `SessionState` へ実行IDを書き、`ReviveDaemonAfterDomainReload` が復帰時に
「前回の実行はリロードで中断された」と結果に残す。
これがあると「戻ってこなかった」をD20のリトライと区別できる。

### D11. コマンドパレット（バックログ）の供給源になる形で作る

ただし**形を先に決めない**。供給先がまだ無いので、いまはジョブ1本のAPIでよい。

---

## 5. L3 / L4

### L3（別判断のまま。**判断材料は F22 で揃えた**）

`context.md` 2章の種類D。`TypeCache.GetTypesDerivedFrom<EditorWindow>()` で列挙し、
`window.position` の矩形を配信、入力は `EditorWindow.SendEvent(Event)`。

**2026-08-22に5つの未検証点を全部測った（`findings.md` F22）。結論だけ書き直す:**

| 当初の懸念 | 実測（F22） |
|---|---|
| `GetWindow(type)` だけでは開けないものがある | **外れ。ツール由来32件すべて開いた。**詰まるのは初期化（FaceEmoの5件が引数付き `Initialize`） |
| 主要ツールはUIToolkitで、IMGUIの `Event` が届かない | **二重に外れ。**ツールのウィンドウ32件中**21件がIMGUI**（`.uxml` 28件はMAのInspector 42件のもので、ウィンドウのものではなかった）。しかも `SendEvent` は**UIToolkitにも届く** |
| 同期1回のプロトコルでは複数フレームを跨げない | **入力は跨がない。**`SendEvent` が返った時点で処理済み。跨ぐのは描画だけで `RepaintImmediately()` で畳める |
| Retina の点とピクセルの対応 | **解けた。**RenderTextureはピクセル、矩形はポイント |
| GUI常駐とVRChatアップロードは排他 | **そのとおり。**変わらない |

**キャプチャの手段は差し替えが要る。** 当初書いていた
`InternalEditorUtility.ReadScreenPixel` は**OSのキャプチャ経路（`CGImage` →
`NSBitmapImageRep`）そのもの**で、しかも失敗時に `NSException` で
**Unityごと abort する**（`try/catch` 不可）。代わりに `EditorWindow.m_Parent`
（`HostView`）の **`GrabPixels(RenderTexture, Rect)`** を使えば、
OSを通らずに実物のウィンドウが撮れる（NDMF Console を実際に撮って確認済み）。
**「TCC権限が不要」という利点は、`ReadScreenPixel` では偽だが `GrabPixels` なら本当。**

L3を選ぶ場合に**必ず守ること**（どれも実測で踏んだ）:

- **ウィンドウは1枚ずつ浮かせて持つ**（`GetWindow(t, utility: true, …)`）。
  ドックに積むと、見えていないタブを撮った瞬間に**GPUワーカーでSIGSEGV**
- **`Repaint()` ではなく `RepaintImmediately()`**。前者は予約するだけで、背景色1色が返る
- **撮った絵は上下が反転している**（RenderTextureの原点が左下）
- **`m_Parent` も `GrabPixels` も internal。** 反射を1箇所に閉じ込め、
  バージョンが変わったときに黙って壊れず「読めなかった」と言えるようにする
- **GUIモードの `DisplayDialog` は復旧不能**（`EditorApplication.update` ごと止まる。
  batchmodeとは真逆）。`ShowModal` / `ShowModalUtility` は update が回るので
  保険から `Close()` して脱出できる

#### L3の中身が変わった: **主役は「ツールのウィンドウ」ではなく「インスペクタ」**（F24〜F26）

L3の動機だったFaceEmoを追ったら、前提が1つずれていた。

- `FaceEmo/New Menu` は**ウィンドウを開かない**。シーンにGameObjectを作るだけ（`writes: "scene"`）
- 本当の入口は **CustomEditor のボタン**。しかも `Target Avatar` 未設定だと
  ボタン自体が描かれず「Please specify the target avatar.」になる（F23-4の正体）

つまり**メニュー→ウィンドウ**という想定の外に入口があった。
そして**インスペクタ自体がEditorWindow**なので、L3の仕組みがそのまま使える:

```csharp
var t = typeof(EditorWindow).Assembly.GetType("UnityEditor.InspectorWindow");
var w = ScriptableObject.CreateInstance(t) as EditorWindow;   // ★GetWindow は使わない
w.ShowUtility();                                              //   （既存のドック済みを拾う）
w.position = new Rect(80, 80, 420, 760);
Selection.activeGameObject = target;
// RepaintImmediately() → GrabPixels() で撮る → SendEvent(MouseDown/MouseUp) で押す
```

**実測で、FaceEmoの独自インスペクタを撮って、折りたたみを開くところまで通した**（F26-3）。
使った型は `InspectorWindow` と `IMGUIContainer` だけで、**ツール名は1つも出てこない**。

これはL3の価値を上げる:

- **独自インスペクタを持つツール全部**が同じ導線に乗る（種類Aの多くを含む）
- ツールごとの対応表が要らないので、制約（「グローバルに効く部分にする」）を守れる
- 座標変換は単純: 画像ピクセル ÷ `pixelsPerPoint` = ウィンドウ点（上下反転を1回戻すだけ）

追加で守ること:

- **`SendEvent` の `False` は「経路が違う」ではなく「そこに押せるものが無い」でもある**。
  `EditorGUILayout.Foldout` は既定でラベルが効かず矢印しか効かない。
  経路を疑う前に**同じ行を左から掃く**（F26-2で1時間分の回り道をした）
- 残る未実測は `ObjectField` の ◉ →`ObjectSelector` を撮って選ぶ導線（F26-5）

### L4: 既存プリミティブのレシピ

D17のデータ置き場に、既存プリミティブの**呼び出しの並び**を置く。
backend（zod）が読んで検証し、固定shapeの命令列に正規化してUnityへ渡す。**Unity側は0行。**

- `schemaVersion` を必須にし、未知バージョンは「読めなかった理由」として画面に出す
- `GET /api/tool-adapters` は「読めた／型が解決できなかった（理由付き）／JSONが壊れている（行番号付き）」の
  **3分類を必ず返す**。「解決できないものは出さない」だけだと、書いた本人が唯一のデバッガなのに
  失敗が黙って消える
- `writes: "none" | "scene" | "assets"` の申告を必須にし、`none` 以外はD26の実測を通す

---

## 6. 段取り

```
L0  置き場・歯止め・地固め（D17〜D22）
 ↓
L1  コンポーネント追加削除 + 配列要素 + シーン内参照（シーンのみ）
 ↓  ← ここで一度、実際に服を着せてみる
L2  メニュー実行（`TryLoadScene` の修正が前提。D26'）
 ↓
L3  EditorWindow配信（別判断）
```

L4はL0のデータ置き場の一形態として最初から在る。
Prefab版のコンポーネント操作は、シーン版が実用になってから。

---

## 7. 絶対に守ること

1. **ツール名を条件に書かない。** `if (toolName == "ndmf")` の類がコアに1つでも入ったら方針違反。
   ツールの都合は**ツール自身のvalidate関数・属性・D17のデータファイル**に判定させる。
   **D18のgrep検査で機械的に守る**
2. **他社パッケージの型を `using` しない。** 1行でも直接参照した瞬間、
   そのパッケージが無いプロジェクトで unibridge 全体が壊れる
3. **1ジョブ1操作。** `apply-edit` のバッチに構造変更を混ぜない
4. **worker はジョブ実行前に結果JSONを消す**（既に踏んでいる罠）
5. **書き込む操作は履歴に載せる。** L2は「何が変わったか」を実測してから載せる（D26）
6. **押せるのに必ず落ちるボタンを作らない。** ただし
   **落としたものは件数と理由を残す**（黙って消えると更新時に気づけない）
7. **表示が嘘をつく経路を作らない。** 特に
   「成功したと表示するが実際は捨てられている」（D26）と
   「別のコンポーネントに書き込む」（D24）
8. **Unity側に日本語のUI文言を書かない。** コードとパラメータを返し、frontendが訳す。
   ただし**メニューパスとコンポーネント名は翻訳しない**（他社ツールが決めた識別子）
9. **検証は本物のプロジェクトを壊さずに行う。** `Assets` の外にコピーを控えてから着手する

---

## 7. L3 実装計画

> **2026-08-22に全面的に書き直した。** 初版は3つの独立レビューで重い穴が見つかった。
> 特に「`ping` で無応答を検知して復帰する」と「`DAEMON_MODE` を切り替えればGUIになる」は
> **どちらも成り立たない**（7.1）。初版は `dev/active/editor-tool-integration` のgit履歴
> （コミット `975d416`）に残っている。

L3の主役は**インスペクタ**になった（F26）。ツールのウィンドウはその次に来る。
どちらも「浮かせる → 撮る → 点で押す」という**同じ1本の仕組み**で扱える。

**Unity側（7.3 / 7.5）は実測に裏打ちされている。難所はUnityの外**——
常駐をGUIにしたときの運用（7.1）と、キューを外す判断（7.4）に集中している。

### 7.0 実測済みと未実測の線引き（ここを曖昧にしない）

**7章の設計のうち実測に裏打ちされているもの**:

| こと | F番号 |
|---|---|
| 浮いたウィンドウは `GrabPixels` で撮れる。ドックに載ると1枚でも落ちる | F22-7 / F23-1 |
| `MouseDown` / `MouseUp` は IMGUI・UIToolkit・インスペクタのどれにも届く | F22-5 / F26-3 |
| `ReadScreenPixel` は使えない（OSのキャプチャ経路。失敗すると abort） | F22-6 |
| `Repaint()` ではなく `RepaintImmediately()` が要る | F22-7 |
| ツールが自分で開いた窓はドックに載る。先に浮かせておけば両立する | F23-2 / F23-3 |
| GUIモードの `DisplayDialog` は `EditorApplication.update` ごと止まる | F22-9 |

**まだ測っていないもの（実装中に測る。「唯一の未実測」ではない）**:

- **`MouseMove` / `MouseDrag` / `ScrollWheel` / `KeyDown` / `KeyUp` / `Event.character`**。
  findings に1件も出てこない。測ったのは `MouseDown` / `MouseUp` だけ。
  **インスペクタは縦に長いので、スクロールできないと下半分に触れない**
- **ブラウザ経由の通し**。F22〜F26 はすべてUnity内のプローブ直叩き。
  L2では画面で通して初めて出た不具合が3件ある（F20-4 / F21-9）。
  L3は画像・座標変換・上下反転・pppと層をまたぐ変換が多く、同じことが起きる公算が高い
- **`pixelsPerPoint` が 2 以外の環境**。実測はRetina（ppp=2）のみ
- **Play Mode**。F22〜F26 はすべて edit mode。av3emulatorはPlay Mode前提
- **`SceneView` 派生（`PreviewWindow` / `FitPreviewWindow`）を撮ること**（F22-3）
- **`CreateInstance` で作った実体を、ツール側の `GetWindow` が拾うか**（F23-3は `GetWindow` で測った）
- **中身が入った `MainWindow` を撮って押せるか**。F25-4で撮れたのは空（色数=1）の状態

### 7.1 前提: 常駐をGUIモードにする

#### 7.1.1 `DAEMON_MODE` は切替点ではない（初版の誤り）

`DAEMON_MODE`（`daemon.ts:81`）は**状態の記録にしか使われていない**:

```
:556  mode: DAEMON_MODE,                                  ← stateに入れるだけ
:668  adoptPersisted(projectPath, toolsStamp, DAEMON_MODE) ← 引き継ぎ判定に使うだけ
```

実際の起動引数は `launch()` にベタ書きで、GUI化には3か所の分岐が要る
（`process.ts` の `requiresGui` 経路が既に持っている形に揃える）:

| 直すもの | 今 | GUIでは | 理由 |
|---|---|---|---|
| `daemon.ts:476` | `"-batchmode"` 固定 | 外す | |
| `daemon.ts:490` | `graphicsApiArg(false)` | `graphicsApiArg(gui)` | LinuxでXvfbはDRI3非対応。vulkanでは**起動自体が失敗する** |
| `daemon.ts:504` | `xvfb-run -a` | `-s "-screen 0 1920x1080x24"` を足す | 既定 1280x1024x8 は**色深度が足りずエディタが立ち上がらない**（`process.ts:396` に実測コメント） |
| （追加） | — | `-burst-disable-compilation` | F26-6でBurstの子ドメインが落ちてエディタごと死んだ。**判明している回避策は先に入れる** |

**`ensureDaemon` のメモリ上の再利用判定に `mode` が無い**（`daemon.ts:644-665` は
projectPath・toolsStamp・ping しか見ない）。足さないと、切り替えても既存のbatch常駐を使い続ける。

**モードの粒度は「常駐単位」。** リクエストごとに要求する形にすると
`adoptPersisted` のモード不一致（`daemon.ts:437-447`）が毎回 `forceKill`→再起動を引き、
**キャプチャと通常ジョブを交互にやるだけで20秒〜4分の再起動が挟まる**。
切り替えは明示操作で1回だけ再起動する。

`getDaemonStatus()`（`daemon.ts:769`）に `mode` を足す。
「今はbatchなのでL3は使えない」を画面に書けない。

#### 7.1.2 ★`ping` は**両方向に嘘をつく**（初版の最大の誤り）

初版は「`ping` が既にあるので N秒無応答 → `forceKill`」と書いた。**成り立たない。**

**嘘その1: 固まっていても `ok` を返す。**
`/ping`（`UnibridgeTools.cs:3956`）も `/status`（同 `:3964`）も**受信スレッドが直接答え、
メインスレッドを一切経由しない**。D19が意図してそう作った（「長い処理中」を
処理を待たずに答えるため）。F22-9で止まるのは `EditorApplication.update` であって
acceptスレッドではないので、**完全に固まった常駐は ping に永久に `ok:true` を返す。**

**嘘その2: 健全でも落ちる。**
GUI常駐はbatchと違い、Unity自身がスクリプト変更を検知して再コンパイルする。
リロード中は `beforeAssemblyReload` で `StopListening`（`UnibridgeTools.cs:3789`）が走り、
**その間 ping は ECONNREFUSED になる**。「N秒無応答→`forceKill`」だと、
大きなプロジェクトで数十秒かかる正常なリロードを毎回クラッシュ扱いで殺す。

> **落ちた ping は殺す理由にならない（リロード中かもしれない）。**
> **返る ping は生存の証明にならない（凍結中かもしれない）。**

**直し方: メインスレッドの鼓動を1つ足す。**

F22-9の「Unity側に保険を書くな」は**復帰**の話であって、**検知**にはUnity側に1行要る:

```csharp
// PumpDaemonQueue の中（いま daemonPlayModeFlag だけを書いている場所）
Interlocked.Exchange(ref daemonLastTickTicks, DateTime.UtcNow.Ticks);
```

これを `/status` に `lastTickAgoMs` として載せ、**backendの判定はpingではなくこの値を見る**。

> ★ただし**単一の閾値では駄目**（F28-4）。ポンプは `update` の中から処理本体を
> **同期で**呼ぶので、**正常な長い処理の最中も鼓動は止まる**。手が空いているとき
> （`busy:false`）は60秒で落としてよいが、実行中は Unity側10分・backend側11分の
> **どちらのタイムアウトよりも後ろ**（12分）で判定する。
F22-9が測ったのは「`ShowModal` 中に update が 41回/5891ms 回る」という
**まさにこのカウンタ相当の値**なので、実測にも素直に乗る。
ドメインリロード中（接続拒否）は猶予を伸ばす。

**リクエスト境界の外で固まる経路が実在する。**
F24-5の `CanLaunch()` は `OnGUI` から `DisplayDialog` を呼ぶので
`RepaintImmediately()` の最中＝リクエスト内で止まり、`RunOnMainThread` の
600秒待ち（`UnibridgeTools.cs:3679`）に落ちる。一方、ツールが `delayCall` から
出す形なら `daemonCurrentMethod` は `null` のままで `/status` の `busy` すら `false`。
**だから `busy` ではなく `lastTickMs` で判定する。**

**`ShowModal` からの脱出は別立てで要る**（F22-9の救済側）。
「**先に**仕掛けておく」が肝で、開いてから仕掛けることはできない。
常駐の起動時にフックを常設し、backendから `/escape-modal` で叩けるようにする。

> ★**載せ先は `EditorApplication.update` では駄目だった**（実装して測って判明。F28-1）。
> `MakeModal` の入れ子ループが回すのは `RetainedMode.UpdateSchedulers()`＝
> **UIElementsのスケジューラ**だけで、`Internal_CallUpdateFunctions`
> （＝`EditorApplication.update`）は回らない。しかも常駐は**その中から**
> リクエストを実行するので、update に載せたフックはモーダル中に1回も呼ばれない。
> F22-9が「41回回った」と測れたのは `-executeMethod` から呼んだからで、
> **production の呼ばれ方とは違っていた**。
> 実際の載せ先は、どれかの `EditorWindow.rootVisualElement` の
> `schedule.Execute(...).Every(200)`。反射は要らない（F28-2）。

#### 7.1.3 検証環境では踏めない（F24-5）

FaceEmoの起動路は `#if !USE_MODULAR_AVATAR` / `#if !VALID_VRCSDK3_AVATARS` で
`DisplayDialog` を呼ぶ。**テストプロジェクトは両方入っているので `#if` で消える。**
つまり**L3が通っても、それは環境が幸運だっただけ**。
MA/VRCSDKを欠いた検証用プロジェクトで**1回わざと踏ませて**復帰導線を確かめる。

#### 7.1.4 macOSでは本物のUnityがユーザーの画面に出る

LinuxはXvfbに隠れるが、**macOSにXvfbは無い**。GUI常駐は実画面に出てフォーカスを奪い、
7.3が浮かせる窓が画面上を動く。そして backend はその「人が触れる状態のエディタ」を
watchdogでSIGKILLしうる。`findLockHolder` の `ours` 判定（`daemon.ts:421`）は
引数で見るので機能は保つが、**取り違えるのは人間の側**。
ウィンドウタイトル等に「unibridgeが開いたUnity。手で閉じないこと」が分かる印を付ける。

### 7.2 ★GUI常駐は「消えやすい状態」を持つようになる

これが初版でいちばん軽く見ていた点。L1/L2は1リクエスト完結だったので、
常駐が落ちても次で開き直せば済んだ。**L3は窓・`Selection`・未保存のシーンを跨いで持つ。**

#### 7.2.1 窓が消える経路は9つ以上ある（初版は1つしか挙げていなかった）

| 経路 | 場所 |
|---|---|
| ファイル書き換え / 追加 | `routes/files.ts:141` / `:270`（**`void` の投げっぱなし**） |
| git checkout / pull | `routes/git.ts:200` / `:278` / `jobs/worker.ts:623`（同上） |
| VPM操作 | `routes/vpm.ts:88` |
| プロジェクト切替 / 停止 / 新規作成 | `routes/projects.ts:68` / `:111` / `projects/create.ts:201` |
| **アイドル10分** | `daemon.ts:284` + `config.ts:126` |
| toolsStamp変化 / ping失敗 | `daemon.ts:650-664` |
| アップロード（`requiresGui`） | `process.ts:189`（**既に実装済み**。新規作業ではない） |

**ブラウザのファイルマネージャで1本ファイルを置いただけで、
投げっぱなしの `void stopUnityDaemon` が対話セッションを黙って消す。**

告知は `stopUnityDaemon` 側に**一箇所で**持たせる（`reason` を既に受け取っている）。
GUIモードのときだけ「開いていた窓 N 枚が閉じた（理由）」を必ず出す。

**アイドル10分は対話用途に合っていない。** 「撮って、絵を見て、考えて、押す」は
普通に10分を超える。超えると窓も `Selection` も消え、次は温起動20秒（冷起動は実績271秒）。
しかも `scheduleIdleShutdown()` を呼ぶのは `runOnce`（`daemon.ts:832`）と
`ensureDaemon`（`:674`）だけなので、**7.4の直接経路が `runViaDaemon` を通らないなら
撮り続けていても10分後に死ぬ**。GUIモード時はidleを延ばすか、セッション中はリースで止める。

#### 7.2.2 ★世代IDを持たせる（表示が嘘をつく経路を塞ぐ）

常駐は上の9経路で勝手に落ちて上がり直す。**落ちて再作成された窓に、
古いスクショの座標でクリックが飛ぶ**と、ユーザーが見ていたのと違うUIを押す。
「絶対に守ること」7（表示が嘘をつく経路を作らない）に真正面から当たる。

- `CaptureEditorWindow` は **常駐の世代ID（起動ごとのnonce）＋ウィンドウID＋絵のハッシュ** を返す
- `SendEditorWindowInput` はそれを**必須で**受け取り、一致しなければ拒否して撮り直しを促す

7.6の「押しても何も起きないのは普通、そのまま撮り直して見せる」は
**絵が変わっていないと確認できて初めて**言えることで、世代IDが無いと両者を区別できない。

#### 7.2.3 未保存のシーン変更が黙って捨てられる

`/shutdown` → `EditorApplication.Exit(0)` も `forceKill` も、汚れたシーンを保存せず落とす。
L3の対話は押すたびにシーンが汚れる（`New Menu` は `writes: "scene"`）。
この領域は一度事故っている（F21-7 / コミット `f6bd72c`）。
常駐が落ちるとき「未保存の変更を抱えている」を画面に出す導線が要る。

#### 7.2.4 `Selection` をどう持つか（★D22との正面衝突。未解決）

F26-4の手順は `Selection.activeGameObject = target` だが、`UnibridgeMenus.cs:37` の
D22規約は真逆を要求する:

> **`Selection` は必ず try/finally で立てて戻す。リクエストを跨いで持ち越さない。**

しかも `plan.md` のD22本文（109-111行）が、**この衝突を予告していた**:

> 持ち越すとL3で「ブラウザの選択とUnityの `Selection` の同期」という今は無い問題が生まれる。
> **逆順（先に持ち越し、後から絞る）は不可能**

インスペクタ経路は「撮る→押す→撮り直す」を別リクエストで繰り返すので、
対象が跨いで残らないと成立しない。**取りうる案（どれも未実測）**:

1. **`InspectorWindow.isLocked` で対象を固定する**。`Selection` を汚さずに済むので
   D22と両立する。ただし internal 相当なので実測が要る ← **第一候補**
2. リクエストごとに `SelectionScope` で立てて戻す（D22を守るが、押した瞬間の
   ツール側の状態が毎回リセットされる可能性がある）
3. L3セッション中だけD22を緩める（**最後の手段**。L2のメニュー実行と互いを壊す）

> ★**決着（F29）: 案1で通った。** `isLocked` は `UnityEditor.InspectorWindow` に
> get/set とも生えており、施錠すると `Selection` が空でも、**別リクエストから見ても、
> 別のものを選んでも**対象を保持した（L2の `SelectionScope` に引きずられない）。
> **D22は変えない。** `Selection` は今までどおり try/finally で立てて戻し、
> L3の対象は施錠したインスペクタが持つ。案2・案3は要らない。

### 7.3 Unity側: `UnibridgeWindows.cs`（新規）

**反射をこの1ファイルに閉じ込める。** `m_Parent` / `GrabPixels` / `RepaintImmediately` は
どれも internal なので、Unityを上げたときに**黙って壊れず「読めなかった」と返す**。

> 名前は D22 が予告していた `UnibridgeCapture.cs` と揃えるか要検討（`plan.md:117` 付近）。
> 「コンパイル失敗の爆風半径で切る」という意図自体は一致している。

**`EDITOR_SCRIPTS`（`projects/editor-scripts.ts:26-32`）への追加を忘れないこと。**
配置されないだけでなく `readToolsStamp` にも入らない。しかも**同じ partial class なので
1本欠けると残りもコンパイルが通らず、新機能だけでなく全操作が死ぬ**（同ファイル `:34-42`）。

| コマンド | すること |
|---|---|
| `ListEditorWindowTypes` | 開ける型を列挙し、**宣言元アセンブリごと**返す（`UnibridgeMenus.cs` がMenuItemにやっているのと同じ形） |
| `OpenEditorWindow` | 型を**浮かせて**開く。返り値に安定したid（`GetInstanceID()`） |
| `ListEditorWindows` | 開いている窓の一覧。**`m_Parent` が `HostView` か `DockArea` かを必ず返す** |
| `CaptureEditorWindow` | `RepaintImmediately()` → `GrabPixels` → **上下反転を戻して** PNG |
| `SendEditorWindowInput` | 点座標でイベントを送る |
| `CloseEditorWindow` | 閉じる（**無いと開いたものが溜まる一方**） |
| `CloseModalWindow` | 起動時に常設したフックからモーダルを閉じる（7.1.2） |

**対象の指し方はid。型名では足りない。** `OpenEditorWindow` は `CreateInstance` を使うので
**`GetWindow` にあった重複排除が無く、同じ型を2回開けば2枚できる**。
FaceEmoだけでも同時に開きうる型が複数ある（F22-2）。

**絶対に守ること（どれも実測で踏んだ）:**

- `CaptureEditorWindow` は**親が `HostView` だと確認できた場合のみ撮る**（肯定形で書く）。
  「`DockArea` なら断る」という否定形だと、**反射が失敗して判定できないときに素通りする**。
  判定不能で撮りにいくと `try/catch` 不能のSIGSEGVでエディタごと死ぬ（F23-1）
- `ReadScreenPixel` は使わない（F22-6）
- 反射のガードは既存の形に合わせる: `MethodInfo` が null なら
  `Debug.LogError($"{Tag} … が見つかりません")` して失敗を返す（`UnibridgeUpload.cs:881-886` が見本）
- **入力をドック配下に送ってよいかは未実測**（F23-1は撮影の話しかしていない）。
  measure するまでは撮影と同じく断る

**結果の返し方は既存の2択に合わせる**（常駐の応答は `ok/exitCode/elapsedMs/logs` だけで、
`runViaDaemon` は本体を捨てる）:

- 一覧系（`ListEditorWindowTypes` / `ListEditorWindows`）→ 固定名JSON
  （`WriteMenuJson` → `routes/menus.ts:25-34` と同じ）
- キャプチャ → `-out` にファイル、メタはログ行から拾う（`routes/preview.ts:64-125` と同じ）

**「どの型を先に浮かせておくか」の対応表はコードに書かない**（F23-3の抜け道）。
`~/.unibridge/tool-data/`（D17/L4）側のデータで持つ。ここが制約の抜け道になりやすい。

### 7.4 backend: キューを外す話の切り分け（初版の誤り）

初版は「キャプチャはジョブキューに載せない」とだけ書いた。**2つの別の話を混ぜていた。**

- **BullMQに載せない**（Redis往復・ジョブのライフサイクルを避ける）→ 妥当
- **`runViaDaemon` を通さない** → **やってはいけない**

`runViaDaemon` は3つを担っている:

1. **Unityの二重起動の防止**。キューの外から `ensureDaemon` が走ると、
   アップロード用Unityが `Temp/UnityLockfile` を掴む前の窓で `findLockHolder`
   （`daemon.ts:404`）が `null` を返し、2つ目のUnityが起動する。これは
   `daemon.ts:474-487` のコメントが名指しで避けている `abort()`＝
   **macOSにクラッシュとして記録され、以降Unityを開くたびにダイアログが出る**事象そのもの
2. `chain` による直列化
3. `requireEditorScript`

preview（`routes/preview.ts:102`）が既にこの形（BullMQの外だが `runUnityJob` 経由）。
**同じ形にする。**

加えて、`requiresGui` のジョブ（アップロード）が走っている間は
キャプチャ／入力を明示的に断るプロセス内ゲートを置く（`process.ts:530` の
`runningProcess` が判定材料）。

**押す＝書き込む操作。履歴に載せる。**
`SendEditorWindowInput` はF25-2のLaunchボタンやbakeを押せる＝`writes: "assets"` 相当。
履歴は worker の中で `beginHistoryEntry`（`jobs/worker.ts:282`）が作るので、
**キューを通らない経路には控えが1件も残らない**。「絶対に守ること」5に反する。

- **撮る＝キュー外**（`runViaDaemon` 経由）／**押す＝キュー内**（履歴あり）に割る
- 入力ジョブに **`idempotent` を付けない**（D20。`worker.ts:485-487` と同じ理由。
  クリックの再送は二重押下になる）
- `GET .../capture` ではなく **POST**。`RepaintImmediately()` と `Selection` 変更を伴う
  副作用があり、GETだとブラウザ／プロキシの先読みで意図しないタイミングに走る

**新しい失敗に `ApiErrorCode` を足す。** 「GUI常駐でないので断る」「反射が解決できず
読めなかった」「世代が違うので拒否した」はどれも画面に出る文章。backendは日本語を持たない
規約なので、`ApiErrorCode` → `MESSAGES`（英語）→ `frontend/lib/i18n/ja.ts` / `en.ts` の
`error.<code>` まで足す。

### 7.5 GUI化がL1/L2に及ぼすもの

- **`menu-outcomes` は `mode` をキーに持つ**（`menus/outcomes.ts:33`。設計は正しい）ので、
  GUIに倒すと**batchで溜めた「安全」の記録が1件も使えなくなる**。
  → **一覧の上に1行出すようにした**（2026-08-24）。行ごとに「未記録」を出すと
  100件全部に付いて読めなくなるので、「このモードの記録は0件」かつ
  「他のモードの記録は在る」ときだけ1行。**バッジが出ていないのは
  『安全だから』ではなく『記録が無いから』**だと明示する。
  実行そのものを止めるのは見送った（GUIでしか押せない項目がある以上、
  L3セッション中に止めると目的そのものが果たせない）
- ~~**`menu-items.json` のモード不一致が検査されていない**~~ → **塞いだ**（2026-08-24）。
  `GET /api/menus/items` が `currentMode`（**今これから実行するとどちらになるか**）を
  足して返し、frontendが一覧の `mode` と突き合わせて画面に出す。捨てはしない。
  一覧を作り直すのはUnityを起こす作業なので、こちらで勝手に捨てると
  「開くたびに空」になる
- **プレビュー撮影がglcoreに変わる**（`graphics.ts:17-20`。GUI=glcore / batch=vulkan）。
  既存の `RenderPreviewFrame` / `CaptureScreenshot` はvulkanでの実測しかない。
  L3-aの確認項目に「GUI常駐でプレビューが今までどおり撮れるか」を入れる

### 7.6 frontend

- ウィンドウを画像で出し、クリック位置を**点**に直して送る:
  **画像ピクセル ÷ `pixelsPerPoint` = 点**
- **`pixelsPerPoint` は `CaptureEditorWindow` の返り値に必ず含める。**
  frontendに定数2を焼き込まない（実測はppp=2の環境しかない）。
  `position`（点の矩形）も併せて返す
- **型名の一覧をfrontendに持たせない。** `check-no-tool-names.mjs:85-95` のALLOW例外は
  i18nの2ファイルなので、そこに型名を並べると**検査を通ったまま制約を破れる**。
  型は `ListEditorWindowTypes` で取る
- 押しても何も起きないことは**普通に起きる**（F26-2: 折りたたみはラベルが効かず矢印だけ）。
  「効かなかった」を失敗として出さず、そのまま撮り直して見せる（ただし7.2.2の世代IDが前提）

### 7.7 段取り

```
L3-a  GUI常駐（7.1）＋消えやすさへの対処（7.2.1〜7.2.3）
 ↓    受け入れ条件は「pingが返り続ける」では**不十分**:
 ↓      1. わざと DisplayDialog を出して、N秒後に自動復帰し、理由が画面に出る
 ↓         （MA/VRCSDKを欠いた検証用プロジェクトで踏ませる。7.1.3）
 ↓      2. わざとスクリプトを触ってドメインリロードさせても殺されない（7.1.2）
 ↓      3. GUI常駐でプレビューが今までどおり撮れる（7.5）
 ↓
L3-a2 Selection をどう持つか決める（7.2.4）。**`isLocked` を実測する**
 ↓    ← ここが決まらないと以降の設計が固まらない
 ↓
L3-b  撮る（型の列挙／開く／一覧／撮る／閉じる）
 ↓    ← ブラウザにFaceEmoのインスペクタが出る
 ↓
L3-c  押す（MouseDown/Up）＋**未実測の入力種別を測る**（Move / Drag / Scroll / Key / character）
 ↓    ← ブラウザからFaceEmoの折りたたみが開く（F26の再現）
 ↓      **ScrollWheel は先に測る。** 撮れる範囲がウィンドウの position 分しかないので、
 ↓      スクロールできないとインスペクタの下半分に触れない
 ↓
L3-d  ObjectField の ◉ → ObjectSelector を撮って選ぶ（F26-5）
 ↓    ← Target Avatar が差さり、**Launchボタンが現れる**
 ↓
L3-e  ★ここがL3の動機: Launch を押して MainWindow を開き、撮って押す
      ← F25-4 で撮れたのは空の MainWindow。中身が入った状態は未実測
```

L3-a を先に置くのは、**GUI常駐が安定しないと以降の実測が全部信用できない**ため。
L3-e まで行って初めて「L3をやった」と言える（初版の段取りは a〜d で止まっていて、
**L3の動機に到達していなかった**）。
