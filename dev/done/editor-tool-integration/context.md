# Context — プロジェクトに入っているエディタ拡張を unibridge から使う

対象リポジトリ: unibridge / 作業機: M1 Mac（`~/Documents/git-cloned/sample-avatar-testproj`）
一次情報源: Vault `Human/Projects/Unibridge.md`

**この文書は着手前に分かっていることだけを書く。** やって初めて分かったことは `findings.md`。

---

## 0. なぜやるか（ユーザーの言葉）

> 現時点の用途がVRCのアバターをいじるというものなので、ボーンリネーム系のツール、
> av3 emulatorなどの動作確認系、faceemoなどの表情管理系、ndmf及びmodularavatarなどが、
> 普通に改変するというのを達成するためにはどうしても欲しい

いまの unibridge は「Unityが素で持っている機能」だけをリモート化している
（Hierarchy / Inspector / Prefab配置 / 削除 / プレビュー / アップロード）。
**実際のアバター改変で人が触っている時間の大半は、素のUnityではなく他社のエディタ拡張の上にある。**
そこが空白のままだと「ブラウザから改変できる」は成立しない。

---

## 1. 検証プロジェクトに実際に入っているもの（実測）

`sample-avatar-testproj/Packages/vpm-manifest.json` の locked より:

| パッケージ | 版 | 性質 |
|---|---|---|
| `nadena.dev.ndmf` | 1.14.4 | 非破壊ビルドの基盤。**公開API + メニュー** |
| `nadena.dev.modular-avatar` | 1.18.1 | **コンポーネント駆動** + メニュー |
| `com.anatawa12.avatar-optimizer` | 1.9.15 | コンポーネント駆動（NDMF依存） |
| `io.github.azukimochi.light-limit-changer` | 1.14.4 | コンポーネント駆動（MA/NDMF依存） |
| `jp.suzuryg.face-emo` | 1.7.0 | **独自EditorWindow** |
| `dev.hai-vr.animation-viewer` | 2.1.1 | 独自EditorWindow |
| `jp.lilxyzw.liltoon` | 2.3.4 | シェーダ + マテリアル用カスタムInspector |
| `io.github.azukimochi.bone-renamer` | 2.0.0 | **フォルダが空**（既知の壊れ。下記4章） |
| `jp.lilxyzw.avatar-utils` | 2.1.2 | 他パッケージの下請け |

**av3emulator（`lyuma`）は入っていない。** ユーザーが名前を挙げているので、
入れるところから始まる。同種の `dev.hai-vr.animation-viewer` は入っている。

---

## 2. エディタ拡張は「入口の種類」で4つに割れる（実測して分類した）

インストール済みパッケージから `[MenuItem]` と `[AddComponentMenu]` を全部拾って分類した。
**この分類がそのまま実装の段取りになる**（plan.md 2章）。

### 種類A: コンポーネントを足して、そのフィールドを設定する

MA と AAO と Light Limit Changer は**これだけ**でできている。
MAが `[AddComponentMenu]` を付けている実体は **40件**:

```
Modular Avatar/MA Merge Armature, MA Bone Proxy, MA Menu Installer, MA Menu Item,
MA Merge Animator, MA Object Toggle, MA Shape Changer, MA Outfit Root, MA Parameters,
MA Blendshape Sync, MA Mesh Settings, MA Scale Adjuster, MA World Fixed Object, …
Modular Avatar/Vertex Filters/MA Vertex Filter - By Axis, … （計40）
```

**カスタムInspectorは「便利な見た目」であって、データの実体ではない。**
実体は普通の `SerializedProperty` なので、**unibridge の既存の汎用Inspectorがそのまま使える**。

さらに都合がいいことに、MAは**シーン内オブジェクトへの参照を文字列で持っている**:

```csharp
// nadena.dev.modular-avatar/Runtime/AvatarObjectReference.cs
public class AvatarObjectReference {
    public static string AVATAR_ROOT = "$$$AVATAR_ROOT$$$";
    public string referencePath;   // ← アバタールートからの相対パス。ただの string
}
```

**ただしこれは「文字列だから今の Inspector で編集できる」という意味にはならない**
（2026-08-20のレビューで判明。6章A参照）。`Get()` は `targetObject` が非nullなら
そちらを優先するので、**一度設定済みの参照は `referencePath` を書き換えても黙って無視される。**

**コンポーネントを追加する手段が無い。**
`UnibridgeTools.cs` に `AddComponent` は存在しない（`grep` 済み。
`AddComponent<Camera>` がプレビュー用に2箇所あるだけ）。
構造的な変更として実装済みなのは `AddPrefabInstance` / `DeleteGameObject` の系統だけ。

### 種類B: 引数なしで一発実行できて、公開APIがある

```csharp
// nadena.dev.ndmf/Editor/AvatarProcessor.cs:108
public static GameObject ManualProcessAvatar(GameObject obj, INDMFPlatformProvider platform = null)
public static bool CanProcessObject(GameObject obj)     // :43 付近、メニューのvalidateが使っている

// nadena.dev.modular-avatar/Editor/SetupOutfit.cs:137
[PublicAPI] public static void SetupOutfitUI(GameObject outfitRoot)
```

**NDMFの Manual bake は「動作確認系」の本命になりうる。** MA/AAO/LLCの処理を実際に走らせた
結果のアバターがシーンに生成されるので、**それを unibridge の既存のプレビューで撮れば
「ちゃんとマージされたか」が画面で見える**。Play Modeを一切必要としない。

`SetupOutfitUI` は失敗時だけ `ESOErrorWindow.Show` を出す。
**その `Show` の中身は `ShowModal()` で、しかも `InitStyles()` が `EditorStyles` を触る**
（6章B参照）。「EditorWindowを出す」ではなく「batchmodeで落ちるか、GUIモードで固まる」が正しい。
なお「MAは `DisplayDialog` を使っていない」は**誤り**で、`LegacyAvatarOptimizerWarning.cs:38` に1件ある。

### 種類C: メニュー項目としてしか入口が無い

`[MenuItem]` は `TypeCache.GetMethodsWithAttribute<MenuItem>()` で全部列挙できる。
実際に取れたもの（抜粋）:

```
Tools/NDM Framework/Manual bake avatar          GameObject/NDM Framework/Manual bake avatar
Tools/NDM Framework/Show NDMF Console           GameObject/Modular Avatar/Setup Outfit
Tools/Modular Avatar/Manual bake avatar         FaceEmo/New Menu, FaceEmo/Restore Menu
```

`EditorApplication.ExecuteMenuItem(path)` で叩ける。**ただし何が起きるか事前に分からない**
（黙って終わるものと、ウィンドウを開いて人の入力を待つものが同じ顔で並んでいる）。

### 種類D: 独自EditorWindowが本体

**FaceEmo と av3emulator と animation-viewer はここ。**
`FaceEmo/New Menu` は巨大な独自ウィンドウを開き、そこが操作の全てになっている。
av3emulator に至っては **Play Mode に入ること**が前提。

**この種類は、他の3つと違って「データを読んで別のUIで見せ直す」ことが原理的にできない。**
ウィンドウの中身は IMGUI/UIElements の描画コードであって、構造化データではないため。

---

## 3. いまの unibridge 側の制約（コードで確認済み）

### 常駐Unityは `-batchmode`

`packages/backend/src/unity/process.ts:365` — `...(gui ? [] : ["-batchmode"])`。
常駐（`daemon.ts`）は必ず batchmode 側。

### GUIモードは**すでにある**が、常駐では使えない

同 `process.ts:61-74` のコメント（Phase 3のアップロード実装時に書かれたもの）:

> VRChat SDKのアバターのバリデーションがSDKパネルのOnGUI前提で書かれており、
> batchmodeではアセットバンドルを作り終えてからNREになる。**また他社のエディタ拡張が
> batchmodeで使えない EditorStyles を静的初期化子で触っていると、その拡張の
> NDMFパスが道連れで全滅してビルドが中断する**（dev/done/phase3-vrchat-upload/ の罠1・4）

**これは今回の話の核心を先取りしている。** 「他社のエディタ拡張は batchmode で落ちることがある」を
このプロジェクトはすでに1度踏んでいて、その逃げ道として GUIモード（Linuxでは Xvfb、
macOSはそのまま）を持っている。ただし GUIモードは**毎回起動し直す一発実行**で、
常駐（0.5秒の往復）とは別世界。同 `:168` — 「GUIモードは常駐（batchmode）では代替できないので、必ず起動し直す」。

Macの冷起動は実測245.9秒、温まった起動でも25秒（Vault「25秒の正体」）。
**つまり「GUIモードでしか動かない」に倒した瞬間、操作あたり数十秒のUIになる。**

### 型を直接参照してはいけない

`UnibridgeTools.cs:117` のコメント（Phase 0からの方針）:

> VRCSDKの型に直接依存すると、SDK未導入プロジェクトでのコンパイルが壊れるため

`Assets/Editor/UnibridgeTools.cs` は asmdef を持たない素のスクリプトなので、
`using nadena.dev.ndmf;` と書いた瞬間**そのパッケージが入っていないプロジェクトで
unibridge 全体がコンパイルできなくなる**。MA/NDMF に触るコードは
**リフレクション経由に限る**（この制約は交渉の余地がない）。

### 既存の型解決はそのまま使える

`ResolveTypeByName`（`:1219`）が全アセンブリを走査して
`UnityEngine.Object` 派生の型名→Typeの表を作っている。
**MAのコンポーネント型もここに既に入っている**（MAのRuntimeアセンブリも `AppDomain` に居るため）。
コンポーネント追加のための型解決を新規に作る必要はない。

### 構造的な変更の作法が確立済み

`dev/done/structural-edit/plan.md` の決定がそのまま効く:
- **1ジョブ1操作**（値編集のバッチに混ぜない）
- 追加されたものの id は**操作の結果として返す**（`structural-edit.json` → `GET /api/structural-edit/result`）
- worker はジョブ実行前に結果JSONを**必ず消す**
- 書き込む操作は `beginHistoryEntry` / `finishHistoryEntry` で直前のファイルを控える

---

## 4. 既知の周辺の壊れ

- **`io.github.azukimochi.bone-renamer` のフォルダが空**（`find` で0ファイル）。
  Vault 「土台と第2段の1つ目が完了（2026-08-12）」に
  「問題 1件（bone-renamerのフォルダが空。元からある別の話）」として既出。
  **ユーザーが名指しした「ボーンリネーム系」がまさにこれなので、今回は先に入れ直すところから。**
- Vault `Human/Projects/Unibridge.md` に**マージ衝突マーカーが残っている**
  （`<<<<<<< HEAD` / `>>>>>>> b357b3e0` が「そのほか実装候補として溜まっているもの」節の中）。
  今回の作業とは無関係だが、一次情報源が壊れているので直しておくべき。

---

## 5. バックログに既にあって、今回の前提になるもの

Vault「そのほか実装候補として溜まっているもの（優先度順）」より:

- **(b) シーン内オブジェクトへの参照の編集**（ボーン・アンカーの差し替え）— スコープ外にされたもの。
  **MAの一部（`ModularAvatarOutfitRoot.armatureRoot` は素の `Transform`）はこれが無いと設定できない。**
  ただし2章のとおり**MAの中核は `AvatarObjectReference`＝文字列**なので、
  「MAを使うには先にこれが要る」わけではない。**依存ではなく、後から効く欠け。**
- **参照を外す操作（`(None)` にする）** — 同上。
- **コマンドパレット** — メニュー項目の実行（種類C）と入口が同じになる。合流させる価値がある。


---

## 6. レビューで判明した、着手前に分かる欠け（2026-08-20）

独立した3体のサブエージェントに、要件とプランだけをフラットに渡してレビューさせた
（切り口: 正しさ / シンプルさ / 保守性）。**以下はすべて実コードの行番号で裏が取れているもの。**
「やってみないと分からない」ではなく**着手前に分かっていた欠け**なので、この章に置く。

### A. L1 だけでは Modular Avatar は実用にならない（前提が崩れた3件）

1. **配列・リストの要素を追加できない。**
   `UnibridgeTools.cs` に `InsertArrayElementAtIndex` / `DeleteArrayElementAtIndex` は無く、
   `arraySize` は**表示にしか使っていない**（`:1029`）。
   そして `ModularAvatarObjectToggle` の本体は `List<ToggledObject>`
   （`Runtime/ReactiveObjects/ModularAvatarObjectToggle.cs:29`）。
   → **「服のON/OFFトグルを作る」はL1では到達できない。**コンポーネントは足せるが中身が入らない
2. **`AvatarObjectReference.Get()` は `targetObject` を優先する**
   （`Runtime/AvatarObjectReference.cs:97`、`:69` のSerializedProperty版も同じ）。
   → カスタムエディタで設定済みの参照は、`referencePath` を書き換えても**黙って無視される**
3. **MAの `Reset()` は「Add Componentウィンドウから呼ばれたか」でゲートされている。**
   `RuntimeUtil.IsResetFromInspector()`（`Runtime/RuntimeUtil.cs:169,186`）が
   `UnityEditor.AddComponent.AddComponentWindow` をスタックから探す。batchmodeには存在しない。
   → プログラムから足した MA Menu Item は `InitSettings()` が走らず、
   **デスクトップで足したものとは別物になる**。`InitSettings()` は `internal`

### B. L2 は「opを1つ足す」ではなく別種の実行モデル

1. **`EditorApplication.ExecuteMenuItem` は `MenuCommand.context` を渡さない。**
   MA Setup Outfit は `SetupOutfitMenu(MenuCommand cmd)` の `cmd.context` **しか**見ない
   （`Editor/SetupOutfit.cs:123-128`）。MA内で同型が3件。
   一方 NDMF の bake は `Selection.activeGameObject` を見る（`Editor/UI/Menus.cs:43,49`）。
   **入口が2種類あり、`Selection` を立てるだけでは半分しか動かない**
2. **メニュー実行の結果はディスクに残らない。**
   NDMF `ManualProcessAvatar` はクローンを作るが保存しない（人間がCtrl+Sする前提）。
   MA Setup Outfit も `Undo.AddComponent` するだけ。
   一方 `TryLoadScene` は**毎リクエスト無条件に** `OpenScene(Single)` を呼ぶ（`:110`）。
   → **次にHierarchyを取り直した瞬間、実行結果が警告なく捨てられる。**
   batchmodeには「保存しますか」が無い。`RenderPreviewFrame`（`:392-397`）だけが
   既にこの罠を回避していて、コメントも残っている
3. **タイムアウトすると同じジョブがもう一度実行される。**
   `runViaDaemon`（`unity/daemon.ts:747-757`）は通信失敗時に1回黙って再試行する。
   backendの上限は5分（`config.ts:136`）、Unity側は10分（`:3209`）で**backendが先に諦める**。
   既存opは実測0.32〜0.5秒なので顕在化していないだけ。bakeは分単位になりうる
4. **accept ループが直列。** `DaemonAcceptLoop` は `HandleDaemonClient` を
   ループ内で直接呼ぶ（`:3348`）。`/ping` 自体はキューを通さず即答する作りだが（`:3410`）、
   `/run` の処理中は**次の接続をacceptしない**。
   → `ensureDaemon` の `ping(3000)` が落ち、**書き込み中のUnityがSIGKILLされる**
5. **ドメインリロードを起こすメニューは、既存コードが意図的に常駐から外したものと同じ問題。**
   `ResolveDaemonMethod` のコメント（`:3564-3570`）が `ImportFbx`/`ImportPackage` を
   除外した理由をそのまま書いている
6. **Play Mode に入ると全機能が死ぬ。** `TryLoadScene` の `OpenScene` は Play Mode 中に使えず、
   ほぼ全メソッドが先頭でこれを呼ぶ。**メソッド表に Play Mode を抜ける手段が無い**
7. **トグル型メニューがボタンとして並ぶ。** NDMF の `Apply on Build` 等は `Menu.SetChecked` の
   チェック項目（`Editor/UI/Menus.cs:64-74`）。押して外すと、
   **次のアップロードが非破壊改変なしでVRChatに上がる**
8. **validate関数も `TypeCache` に混ざる。** 検証プロジェクトで `[MenuItem(` が133件、
   うちvalidateが30件。しかもMAは validate と実行で**パスの大文字小文字が違う**
   （`Manual Bake Avatar` と `Manual bake avatar`）

### C. カタログ・識別子の穴

1. **`[AddComponentMenu("")]` は「Add Componentから隠せ」の慣用句**で、実測17件。
   空文字をパスとして木にすると、**内部管理用コンポーネントが一覧の先頭に並ぶ**
   （`ApplyOnPlayGlobalActivator`、AAOの `Activator` 等。手で付けると壊れる類）。
   FaceEmoは `AddComponentMenu` が**0件**、VRChat SDKの2件はどちらも `("")`。
   → 属性のパスで木を組むなら、Unity本体のフォールバック規則の再実装が要る
2. **`Type.AssemblyQualifiedName` は `Version=` を含む。** VRChat SDKは
   プリコンパイルDLLを配っているので、パッケージ更新でIDが壊れる
3. **`componentIndex` はシーンを触っていなくてもずれる。**
   missing scriptの増減（`.Where(c => c != null)` のフィルタ、`:1654,2009`）、
   Prefabアセット側の変更、既存の `RevertRemovedComponent`（元の位置に戻る）、
   `[RequireComponent]` の自動追加。
   **`ApplyGameObjectEdit` は範囲チェックしかしない**（`:2012,2107`）ので、
   範囲内なら別コンポーネントに黙って書き込む。
   なお `jobs/types.ts:186-190` には「Unity側は一覧の添字ではなくこのidで
   現物と突き合わせてから戻す」と、このリポジトリが既に学習した記録がある

### D. 保守の穴

1. **`readToolsStamp`（`unity/daemon.ts:104-112`）は `UnibridgeTools.cs` の
   mtimeとサイズしか見ない。** 同ファイルに「バッチモードのUnityはスクリプトの変更を
   検知しないため、置き直しても常駐は古いコードのまま動き続ける（実測確認済みの罠）」とある。
   → **ファイルを分割すると「新しいファイルだけ直しても常駐が古いまま」が生まれる**
2. **Unity側で JSON を読む手段が無い。** `JsonUtility` は辞書も可変形状も扱えず、
   ネスト10段で無言で落ちる（`routes/hierarchy.ts:17-23` に実測記録）。
   `Newtonsoft.Json` は `Packages/manifest.json` に無い間接依存なので `using` できない
3. **`ProjectSettings.asset` のグローバルdefineは `VRC_SDK_VRCSDK3` と
   `UNITY_POST_PROCESSING_STACK_V2` の2つだけ。** MAの `MA_VRCSDK3_AVATARS` は
   asmdefの `versionDefines` 由来で、asmdefを持たない `Assembly-CSharp-Editor` からは見えない。
   → `UnibridgeUpload.cs` の `#if VRC_SDK_VRCSDK3` 方式は **NDMF/MAには転用できない**
4. **`frontend/lib/types.ts` は backend の型の手写しで937行。** 冒頭に
   「Phase 1の間は」と書かれたまま Phase 1 はとうに終わっている
