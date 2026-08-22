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

## 7. L3 実装計画（F22〜F26の実測に基づく）

L3の主役は**インスペクタ**になった（F26）。ツールのウィンドウはその次に来る。
どちらも「浮かせる → 撮る → 点で押す」という**同じ1本の仕組み**で扱える。

### 7.1 前提: 常駐をGUIモードにする

`unity/daemon.ts` の `DAEMON_MODE` は**すでに定数1つに切り出されている**（D22）ので、
そこを設定で切り替えられるようにする。**既定は `batch` のまま**変えない。

GUIにすると壊れ方が変わるので、対で必ず要るもの:

- **無応答からの復帰**（F22-9）。GUIモードの `DisplayDialog` は
  `EditorApplication.update` ごと止まるので、**Unityの中からは絶対に助からない**。
  `ping` が既にあるので、GUI常駐のときだけ「N秒無応答 → `forceKill` → 起動し直し →
  画面に理由を出す」を足す。**Unity側に保険を書こうとしないこと**（F22-9で実測済み）
- **アップロードとの排他**（F22-10）。アップロードは `requiresGui` で別プロセスを立てる。
  GUI常駐が居るとプロジェクトロックで衝突するので、アップロード前に常駐を止める。
  **止めた時点で開いていたウィンドウは全部消える**ので、これは画面に出す
- 「自分のせいでない死に方」もある（F26-6でBurstのコンパイラが落ちた）。
  上の復帰導線はそこも拾う

### 7.2 Unity側: `UnibridgeWindows.cs`（新規）

**反射をこの1ファイルに閉じ込める。** `m_Parent` / `GrabPixels` / `RepaintImmediately` は
どれも internal なので、Unityを上げたときに**黙って壊れず「読めなかった」と返す**ようにする。

| コマンド | すること | 実測の裏付け |
|---|---|---|
| `OpenEditorWindow` | 型名（または「インスペクタ」）を**浮かせて**開く。`ScriptableObject.CreateInstance` + `ShowUtility`。**`GetWindow` は使わない**（既存のドック済みを拾う） | F26-4 |
| `ListEditorWindows` | 開いているウィンドウ一覧。**`m_Parent` が `HostView` か `DockArea` かを必ず返す** | F23-1 |
| `CaptureEditorWindow` | `RepaintImmediately()` → `GrabPixels` → PNG。**上下反転を戻して**書き出す | F22-11 / F26-4 |
| `SendEditorWindowInput` | `MouseDown` / `MouseUp` / `MouseMove` / `ScrollWheel` / `KeyDown` を点座標で送る | F22-5 / F26-3 |

**絶対に守ること（どれも実測で踏んだ）:**

- `CaptureEditorWindow` は、対象が `DockArea` の下に居たら**撮らずに断る**。
  撮ると `try/catch` 不能なSIGSEGVでエディタごと死ぬ（F23-1。タブ1枚でも落ちる）
- `ReadScreenPixel` は使わない（OSのキャプチャ経路。失敗すると abort。F22-6）
- ツールが自分で開いたウィンドウはドックに載る（F23-2）。**先に浮かせた実体を作っておく**と
  ツール側がそれを初期化する（F23-3 / F24-4）

### 7.3 backend: `routes/editor-windows.ts`（新規）

- `POST /api/editor-windows` 開く / `GET` 一覧 / `GET .../capture` 撮る / `POST .../input` 押す
- **キャプチャはジョブキューに載せない。** BullMQ(concurrency 1)は「1操作＝1ジョブ」の
  粒度で作ってあり、対話的に何度も撮る用途には重い。`/run` を直接叩く軽い経路にする
- GUI常駐でないときは、**開こうとした時点で**理由を出して断る（撮ってから気付かない）

### 7.4 frontend

- ウィンドウを画像で出し、クリック位置を**点**に直して送る:
  **画像ピクセル ÷ `pixelsPerPoint` = 点**（今回 840x1520px の (16,960) → 点 (8,480)）
- 押しても何も起きないことは**普通に起きる**（F26-2: 折りたたみはラベルが効かず矢印だけ）。
  「効かなかった」を失敗として出さず、そのまま撮り直して見せる

### 7.5 段取り（それぞれ単体で確かめられる粒度）

```
L3-a  GUI常駐に切り替えられるようにする＋無応答からの復帰（7.1）
 ↓    ← ここで「GUIで常駐して、pingが返り続ける」だけを確認する
L3-b  撮る（OpenEditorWindow / ListEditorWindows / CaptureEditorWindow）
 ↓    ← ブラウザにインスペクタが出るところまで
L3-c  押す（SendEditorWindowInput）
 ↓    ← FaceEmoの折りたたみがブラウザから開くところまで（F26の再現）
L3-d  ObjectField の ◉ → ObjectSelector（F26-5。唯一の未実測）
```

L3-a を先に済ませるのは、**GUI常駐が安定しないと以降の実測が全部信用できない**ため。
