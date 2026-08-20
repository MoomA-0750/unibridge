# Context — プロジェクトに入っているエディタ拡張を unibridge から使う

対象リポジトリ: unibridge / 作業機: M1 Mac（`~/Documents/git-cloned/plum-avatar-testproj`）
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

`plum-avatar-testproj/Packages/vpm-manifest.json` の locked より:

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

つまり `ModularAvatarMergeArmature.mergeTarget` のような**MAの中核の参照は
文字列プロパティとして今の Inspector で既に編集できる**（見た目が生パスになるだけ）。

**足りないのは1つだけ: コンポーネントを追加する手段が無い。**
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

`SetupOutfitUI` は名前に反して `EditorUtility.DisplayDialog` を**使っていない**（grep で0件）。
失敗時だけ `ESOErrorWindow.Show`（EditorWindow）を出す。
**先に `ValidateSetupOutfit` 相当を通しておけば、ウィンドウ生成の経路に入らない。**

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
