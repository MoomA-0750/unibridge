# Plan — プロジェクトに入っているエディタ拡張を unibridge から使う

対象リポジトリ: unibridge / ブランチ `feat/editor-tool-integration`
着手前の事実は `context.md`。実測は `findings.md`。

---

## 0. このセッションの結論（先に書く）

**「エディタ拡張に対応する」を1つの機能として作らない。**
context.md 2章の**4つの種類ごとに、別々の到達点を置く**。

| 種類 | 代表 | 到達点 | 追加コード |
|---|---|---|---|
| **A. コンポーネント駆動** | MA / AAO / Light Limit Changer | **完全に使える** | 汎用の追加・削除だけ（**ツール個別のコードは0行**） |
| **B. 公開APIのある一発実行** | NDMF Manual bake / MA Setup Outfit | **使える** | ツール1つにつき**表に1行**（リフレクション） |
| **C. メニュー項目だけ** | その他の拡張全般 | **叩ける（自己責任）** | 汎用の列挙・実行 |
| **D. 独自EditorWindowが本体** | FaceEmo / av3emulator | **ブラウザには出せない**（4章で別途） | — |

**この分け方が要点。** ユーザーが挙げた4つのうち **MA/NDMFはAとBだけで丸ごと入る**。
そしてAは**MAのためのコードを1行も書かない**（40個のMAコンポーネントは、
汎用のコンポーネント追加＋既存のInspectorの副産物として全部使えるようになる）。

**最初の縦切りは種類A**。理由は3つ:
1. ユーザーが挙げた4つのうち**改変の土台**（MA/NDMF）がここで通る
2. 既存の `structural-edit` の作法をそのまま伸ばすだけで、新しい概念を作らない
3. Bの検証（NDMF bake）は**Aで組んだアバターが無いと意味のある確認ができない**

---

## 1. 種類A: コンポーネントの追加・削除（本命）

### D1. 「Unityの Add Component」をそのまま移植する。ツール個別のUIは作らない

MAのために「MA用パネル」を作るのは**間違い**。理由:
MAが `[AddComponentMenu("Modular Avatar/MA Merge Armature")]` を付けている以上、
**Unity自身がすでに階層メニューという形でカタログを公開している**。
`TypeCache.GetTypesDerivedFrom<Component>()` で列挙して `AddComponentMenu` の
パスで木にすれば、**MAもAAOもLLCも、まだ知らない拡張も、同じ1つの実装で並ぶ。**

```
Add Component ▾
  Modular Avatar/
    MA Merge Armature          nadena.dev.modular-avatar
    MA Bone Proxy              nadena.dev.modular-avatar
    Vertex Filters/ …
  Avatar Optimizer/ …
  Mesh/ Physics/ …（素のUnity）
```

追加した後の編集は**既存のInspectorがそのまま担当する**（新規実装なし）。

### D2. 新規メソッドは `AddComponent` / `RemoveComponent` の4つ

`structural-edit` ジョブの `op` を増やす（新ジョブ種別は作らない）。
シーンとPrefabで別メソッドという既存の形をそのまま踏襲する:

| op | Unity側メソッド | 引数 |
|---|---|---|
| `add-component` | `AddComponentToGameObject` | `-scenePath` `-targetId`(GlobalObjectId) `-componentType` |
| `add-component` | `AddComponentToPrefab` | `-prefabPath` `-targetPath` `-componentType` |
| `remove-component` | `RemoveComponentFromGameObject` | `-scenePath` `-targetId` `-componentIndex` |
| `remove-component` | `RemoveComponentFromPrefab` | `-prefabPath` `-targetPath` `-componentIndex` |

カタログは読み取り専用なので別建て: `ListComponentTypes` → `component-types.json`
→ `GET /api/component-types`（`routes/inspector.ts` と同じ設計）。

### D3. 型は**アセンブリ修飾名**で指定する。`ResolveTypeByName` は使わない

既存の `ResolveTypeByName` は**型名の単純名で引く先勝ちの表**（`context.md` 3章）。
`ModularAvatarMenuItem` のような一意な名前なら通るが、**`Settings` や `Parameters` の
ような名前は拡張間で衝突する**。追加は「別のコンポーネントが付く」という
取り返しのつきにくい失敗になるので、カタログが返した
`Type.AssemblyQualifiedName` をそのまま投げ返してもらう。

### D4. 追加結果は `componentIndex` を返す

`structural-edit.json` に `newComponentIndex` を足す。
既存の Inspector は「`GetComponents<Component>()`（null除外後）のインデックス」で
コンポーネントを指している（`jobs/types.ts` の `PropertyEdit.componentIndex`）ので、
**追加直後にその欄をブラウザで開く**にはこの値が要る。
`AddPrefabInstance` が `newId` を返したのと同じ理由（`dev/done/structural-edit/plan.md` D2）。

### D5. 削除は「まず消せるかを確かめてから消す」

`GameObject.DestroyImmediate(component)` は、他のコンポーネントが
`[RequireComponent]` で依存していると**失敗して例外を投げる**。
そのまま流すと「押したのに何も起きない」になるので、
Unity側で依存を先に調べ、**消せない理由を文言として返す**。
`Transform` と `RectTransform` は最初から候補に出さない。

### D6. 書き込みなので既存の履歴に必ず乗せる

`beginHistoryEntry` / `finishHistoryEntry` を通す（`op` を足すだけで自動的に乗る作り）。
コンポーネントの追加・削除は**巻き戻したくなる操作の筆頭**（MAは付け外しで試すもの）。

---

## 2. 種類B: 公開APIの一発実行

### D7. ツールは**C#側の表**に持つ。1ツール1行

```csharp
// UnibridgeTools.cs — 名前は全部文字列。コンパイル時依存を作らない
private static readonly ToolAction[] KnownTools = {
  new ToolAction {
    id       = "ndmf-manual-bake",
    label    = "NDMF: Manual bake avatar",
    typeName = "nadena.dev.ndmf.AvatarProcessor, nadena.dev.ndmf.editor",
    method   = "ManualProcessAvatar",
    validate = "CanProcessObject",
    arg      = ToolArg.SelectedGameObject,
  },
  new ToolAction {
    id       = "ma-setup-outfit",
    label    = "Modular Avatar: Setup Outfit",
    typeName = "nadena.dev.modular_avatar.core.editor.SetupOutfit, nadena.dev.modular-avatar.editor",
    method   = "SetupOutfitUI",
    arg      = ToolArg.SelectedGameObject,
  },
};
```

**リフレクション以外の選択肢は無い**（context.md 3章「型を直接参照してはいけない」）。
`Type.GetType()` が null を返したら「そのツールは入っていない」として
**カタログに出さない**（押せるのに必ず落ちるボタンを作らない）。

asmdef の version define で分岐する案は採らない。素のスクリプトには asmdef が無く、
付けると `Assembly-CSharp-Editor` から見えなくなって既存の型解決が壊れる。

### D8. NDMF bake は「動作確認」の主役として扱う

bake は**シーンに処理済みのアバターを生成する**。unibridge には既にプレビュー撮影がある。
**bake → 生成物を選択 → プレビュー撮影** を1本の流れとして繋ぐと、
「MAのマージがちゃんと効いたか」がブラウザで**絵として**確認できる。
Play Modeも av3emulator も要らない経路がここで1本通る。

bake の生成物は使い捨てなので、**シーンを保存しない**（履歴に載せない）。
これは既存の書き込み操作と方針が逆になるので、`op` を分けて明示する。

---

## 3. 種類C: メニュー項目の列挙と実行

### D9. 列挙はするが、**実行は「押した人が結果を引き受ける」枠**として出す

`TypeCache.GetMethodsWithAttribute<MenuItem>()` で全項目を取り、
`EditorApplication.ExecuteMenuItem(path)` で叩く。

**危ないのは「ウィンドウを開いて人の入力を待つ」項目**。batchmode では
ウィンドウが出ないまま処理が返ってこない可能性がある。対策:
- 種類Bの表に載っているものは**そちらを優先**して出す（安全な道がある項目をCに落とさない）
- 常駐のリクエストには既に上限がある（`DaemonRequestTimeoutMs = 600000`）。
  メニュー実行だけは**短い専用の上限**を持たせる
- UIでは「動作は保証しない」と明示する区画に置く

### D10. コマンドパレット（バックログ）と入口を合流させる

Vault のバックログにある「コマンドパレット」は、まさに
「名前で検索して実行する」もの。**メニュー項目の列挙はその中身そのもの**なので、
`ListMenuItems` は最初からコマンドパレットの供給源になる形で作る。

---

## 4. 種類D: FaceEmo / av3emulator — **ここは正直に線を引く**

**独自EditorWindowが本体のツールは、いまの unibridge の作り（Unityから構造化データを
取り出してブラウザで組み直す）では原理的に出せない。** ウィンドウの中身は
IMGUI/UIElements の描画コードであって、読み取れる構造ではないため。

取りうる道は3つあり、**どれを選ぶかで作業量が桁で変わる**（→ 5章でユーザーに確認）:

| 道 | 中身 | 規模 | 効き方 |
|---|---|---|---|
| **D-1. 画面ごと持ってくる** | GUIモードのUnityを立てて画面を配信し、ブラウザから操作を送り返す | **大**（別プロジェクト級） | **全ツールに一度に効く**。冷起動と応答性が犠牲 |
| **D-2. ツール個別のアダプタ** | FaceEmoのデータ実体（`Assets/Suzuryg/` のScriptableObject）を読み書きするUIを自前で作る | **中〜大 / ツール1つごと** | FaceEmoだけ。**ツールの更新で壊れる** |
| **D-3. 出せないと認める** | ブラウザからは種類A・B・Cまで。この2つはPCのUnityで触る | **小** | 期待値の管理だけ |

**現時点の推奨は D-3 + Bの拡充。** 理由:
- FaceEmo の目的（表情の管理）に対して、**NDMF bake + プレビュー**が部分的な代替になる
  （組んだ結果を絵で確認できる）
- av3emulator の目的（動作確認）も、**bake の結果を見る**ことでかなりの部分が代わる。
  「実際に動かして遊ぶ」まで求めるなら、それは D-1 の話であって拡張連携の話ではない
- D-1 は**単体で unibridge と同規模の企画**。やるなら独立した機能として立てる

**ただしこれはユーザーが決めること。** D-1 を選ぶなら、種類A/B/C とは別ブランチにする。

---

## 5. 着手時に決めること（ユーザーに確認する）

- **Q1. 種類D（FaceEmo / av3emulator）の扱い。** D-1 / D-2 / D-3 のどれか。
  → 推奨は **D-3**（今回は種類A・B・Cまでを完成させる）
- **Q2. 種類C（メニュー項目の総当たり実行）を今回入れるか。**
  → 危険と有用が同居する。**Aが通ってからでも遅くない**ので、後回しを推奨
- **Q3. 空になっている `bone-renamer` を入れ直すか。**
  ユーザーが名指しした「ボーンリネーム系」がこれ。中身が無いので現状は検証もできない。
  → `vrc-get` で入れ直す。ただし**種類の分類は入れてみるまで確定できない**
- **Q4. 「シーン内オブジェクトへの参照の編集」を今回に含めるか。**
  MAの中核は文字列参照なので**必須ではない**が、`ModularAvatarOutfitRoot.armatureRoot`
  のような素の `Transform` フィールドはこれが無いと設定できない。
  → **今回は含めず、Aが通った後に「MAで実際に詰まった箇所」を見てから決める**を推奨

---

## 6. 絶対に守ること

1. **MA/NDMF/その他の型を `using` しない。** リフレクションと文字列だけで触る。
   1行でも直接参照した瞬間、そのパッケージが無いプロジェクトで unibridge 全体が壊れる
   （context.md 3章。既に確立済みの方針）
2. **1ジョブ1操作。** `apply-edit` のバッチに構造変更を混ぜない
   （`dev/done/structural-edit/plan.md` D1）
3. **worker はジョブ実行前に結果JSONを消す。** 前回の結果が今回の結果に化けるのは
   このプロジェクトが既に踏んでいる罠
4. **書き込む操作は履歴に載せる**（bake の生成物は例外。D8）
5. **押せるのに必ず落ちるボタンを作らない。** 型が解決できないツールはカタログに出さない
6. **検証は本物のプロジェクトを壊さずに行う。** `Assets` の外にコピーを控えてから着手する
   （`dev/done/structural-edit/tasks.md` 0章と同じ）
