# Plan — プロジェクトに入っているエディタ拡張を unibridge から使う

対象リポジトリ: unibridge / ブランチ `feat/editor-tool-integration`
着手前の事実は `context.md`。実測は `findings.md`。

---

## 0. 方針（ユーザーが決めた前提）

> 独自実装するものは特定のツールだけに対応するものではなく**グローバルに効く部分**にして、
> 無理なら**全く別の形態**を考える（例えば個別ツールに対応させる実装を**拡張機能的に**入れられるようにする）

**この制約は設計を厳しくするのではなく、単純にする。**
「MAに対応する」「NDMFに対応する」という項目は**一切作らない**。
作るのは**Unityが全ての拡張に対して共通で持っている口**を3つ、リモート化するだけ。

| 層 | Unityが持っている共通の口 | ツール個別のコード |
|---|---|---|
| **L1. コンポーネント** | `[AddComponentMenu]` / `TypeCache.GetTypesDerivedFrom<Component>()` | **0行** |
| **L2. メニュー項目** | `[MenuItem]` / `TypeCache.GetMethodsWithAttribute<MenuItem>()` / `ExecuteMenuItem` | **0行** |
| **L3. EditorWindow** | `TypeCache.GetTypesDerivedFrom<EditorWindow>()` + 画面の配信 | **0行** |
| L4. 逃げ道 | 上で届かないものを**データ（マニフェスト）**で足す | コアには入らない |

**初版の `plan.md` にあった `KnownTools` の表（NDMF・MAを名指しでリフレクション呼び出しする）は撤回した。**
理由は方針違反であるだけでなく、**そもそも不要**だったから — 3章のとおり、
NDMFのbakeもMAのSetup Outfitも**メニュー項目として登録されている**ので、L2で自動的に入る。

---

## 1. L1: コンポーネントの追加・削除（ツール個別のコード0行）

### D1. 「Unityの Add Component」をそのまま移植する

MA が `[AddComponentMenu("Modular Avatar/MA Merge Armature")]` を付けている以上、
**Unity自身がすでに階層メニューという形でカタログを公開している**。
`TypeCache.GetTypesDerivedFrom<Component>()` で列挙して `AddComponentMenu` のパスで木にすれば、
**MAもAAOもLLCも、まだ知らない拡張も、同じ1つの実装で並ぶ。**

追加した後の編集は**既存の汎用Inspectorがそのまま担当する**（新規実装なし）。
カスタムInspectorは「便利な見た目」であってデータの実体ではなく、
実体は普通の `SerializedProperty` なので、既に読み書きできる。

### D2. 新規メソッドは追加・削除の4つ。`structural-edit` の `op` を増やす

新ジョブ種別は作らない。シーンとPrefabで別メソッドという既存の形を踏襲する:

| op | Unity側メソッド | 引数 |
|---|---|---|
| `add-component` | `AddComponentToGameObject` | `-scenePath` `-targetId`(GlobalObjectId) `-componentType` |
| `add-component` | `AddComponentToPrefab` | `-prefabPath` `-targetPath` `-componentType` |
| `remove-component` | `RemoveComponentFromGameObject` | `-scenePath` `-targetId` `-componentIndex` |
| `remove-component` | `RemoveComponentFromPrefab` | `-prefabPath` `-targetPath` `-componentIndex` |

カタログは読み取り専用なので別建て: `ListComponentTypes` → `component-types.json`
→ `GET /api/component-types`（`routes/inspector.ts` と同じ設計）。

### D3. 型は**アセンブリ修飾名**で指定する。`ResolveTypeByName` は使わない

既存の `ResolveTypeByName` は**単純名で引く先勝ちの表**（`context.md` 3章）。
`Settings` や `Parameters` のような名前は拡張間で衝突する。
追加は「別のコンポーネントが付く」という取り返しのつきにくい失敗になるので、
カタログが返した `Type.AssemblyQualifiedName` をそのまま投げ返してもらう。

### D4. 追加結果は `componentIndex` を返す

既存の Inspector は「`GetComponents<Component>()`（null除外後）のインデックス」で
コンポーネントを指している（`jobs/types.ts` の `PropertyEdit.componentIndex`）ので、
**追加直後にその欄をブラウザで開く**にはこの値が要る。
`AddPrefabInstance` が `newId` を返したのと同じ理由（`dev/done/structural-edit/plan.md` D2）。

### D5. 削除は「まず消せるかを確かめてから消す」

`DestroyImmediate(component)` は `[RequireComponent]` の依存があると失敗する。
Unity側で依存を先に調べ、**消せない理由を文言として返す**。
`Transform` / `RectTransform` は最初から候補に出さない。

### D6. 書き込みなので既存の履歴に必ず乗せる

`beginHistoryEntry` / `finishHistoryEntry` を通す。
コンポーネントの追加・削除は**巻き戻したくなる操作の筆頭**（MAは付け外しで試すもの）。

---

## 2. L2: メニュー項目の列挙と実行（ツール個別のコード0行）

### D7. `TypeCache` で全部拾い、`ExecuteMenuItem` で叩く。**表を持たない**

```csharp
TypeCache.GetMethodsWithAttribute<MenuItem>()   // 全拡張のメニュー項目
UnityEditor.Menu.GetEnabled(path)               // 各拡張のvalidate関数がそのまま効く
EditorApplication.ExecuteMenuItem(path)         // 実行
```

**これだけで、名指しのコードを1行も書かずに次が入る**（インストール済みから実測で確認）:

```
Tools/NDM Framework/Manual bake avatar      GameObject/NDM Framework/Manual bake avatar
Tools/Modular Avatar/Manual bake avatar     GameObject/Modular Avatar/Setup Outfit
FaceEmo/New Menu                            FaceEmo/Restore Menu
```

### D8. `GameObject/…` のメニューは `Selection` を先に立てる

`GameObject/` 配下のメニューは `MenuCommand.context`／`Selection.activeGameObject` を見る。
実行前に `Selection.activeGameObject` を**リクエストで指定されたGameObjectに設定する**のが
汎用の作法になる（NDMFのbakeもMAのSetup Outfitもこれで正しい対象に効く）。

### D9. validate関数を使って「押せない項目」を先に落とす

`Menu.GetEnabled(path)` は**各拡張が自分で書いたvalidate関数**を呼ぶ。
NDMFなら `CanProcessObject(Selection.activeGameObject)` がそのまま効く。
**ツールの都合をツール自身に判定させる**ので、unibridge側にツールの知識が要らない。

### D10. 危険性はツール名ではなく**振る舞いの実測**で分類する

「ウィンドウを開いて人の入力を待つ項目」は batchmode で返ってこない可能性がある。
これを**ツール名の一覧で除外するのは方針違反**なので、代わりに:

- メニュー実行だけ**短い専用の上限**を持たせる（常駐の既定は600秒。長すぎる）
- 上限に当たった項目は**「戻ってこなかった」という事実として記録し**、次からは警告付きで出す。
  判断材料は**そのプロジェクトで実際に起きたこと**であって、内蔵の知識ではない
- UIでは「動作は保証しない」区画に置く

### D11. コマンドパレット（バックログ）と入口を合流させる

Vault のバックログにある「コマンドパレット」＝「名前で検索して実行する」もの。
**メニュー項目の列挙はその中身そのもの**なので、最初から供給源になる形で作る。

---

## 3. L3: EditorWindow — 唯一の汎用解は「画面を持ってくる」

`context.md` 2章の種類D（FaceEmo / av3emulator / animation-viewer）。
**ウィンドウの中身は IMGUI/UIElements の描画コードであって、読み取れる構造ではない。**
だから「データを取り出してブラウザで組み直す」路線には**汎用解が存在しない**。

汎用解があるのは**逆方向**: 描かれた結果（ピクセル）を運び、入力を送り返す。

### D12. 「デスクトップ配信」ではなく「EditorWindow配信」にする

`TypeCache.GetTypesDerivedFrom<EditorWindow>()` で**全拡張のウィンドウを列挙**できる。
選ばれた1つを `EditorWindow.GetWindow(type)` で開き、`window.position`（スクリーン座標）の
矩形だけを配信し、その矩形に対する座標で入力を送り返す。

**これも完全に汎用**（ツール個別のコード0行）で、しかも:
- FaceEmo・animation-viewer・VRChat SDKパネル・**まだ存在しないツール**まで一度に入る
- **Game View も EditorWindow** なので、Play Mode と組み合わせれば **av3emulator もここに入る**

### D13. ただしL3は前提が2つ変わる（ここが最大の判断）

1. **常駐UnityをGUIモードにする必要がある。** いまの常駐は `-batchmode`
   （`process.ts:365`）。GUIモードは存在するが**一発実行専用**で、
   同 `:168` に「GUIモードは常駐（batchmode）では代替できないので、必ず起動し直す」とある。
   常駐そのものは `TcpListener` なので batchmode を要求していない。
   **「GUIモードの常駐」は作れるはずだが、未検証。**
2. **Linux（Xvfb）が前提になる。** 仮想ディスプレイに描かせて掴む形。
   `process.ts` に Xvfb の配線は**すでにある**（`-screen 0 1920x1080x24`）。
   **macOSには Xvfb が無い**ので、いまの開発機（M1 Mac）では同じ形にできない。

**L3をやるなら、Unityを動かすホストはLinuxという前提が付く。**

---

## 4. L4: 拡張機能の口（L1〜L3で届かないものだけ）

**コアにツールの知識を入れない**という方針を守ったまま個別対応を可能にする置き場。
**コードではなくデータにする**のが要点。

```jsonc
// ~/.unibridge/tool-adapters/*.json — 落とすだけで増える。unibridge本体は再ビルド不要
{
  "id": "example-tool-action",
  "label": "…",
  "type": "Some.Namespace.SomeClass, Some.Assembly",  // Type.GetType で解決
  "method": "SomeStaticMethod",
  "args": [{ "kind": "selectedGameObject" }]
}
```

Unity側は**このマニフェストを解釈するリフレクションの実行器**を1つ持つだけで、
どのツールの話かを知らない。**解決できなかったものはカタログに出さない**
（押せるのに必ず落ちるボタンを作らない）。

**L4は最初から作らない。** L1・L2を実際に使ってみて、
「メニューにもコンポーネントにも出てこないが欲しい入口」が具体的に出てきてから作る。
先に作ると、使われない汎用機構がコアに増えるだけになる。

---

## 5. どこまで届くか（現時点の見積もり）

| ユーザーが挙げたもの | 届く層 | 状態 |
|---|---|---|
| **ndmf / modular avatar** | **L1 + L2** | **ほぼ完全**。40コンポーネント＋bake＋Setup Outfit |
| ボーンリネーム系 | 未確定 | パッケージが空で分類できない（`context.md` 4章） |
| **faceemo（表情管理）** | L1で**データは見える**／L3で**本来のUI** | 下記 |
| **av3 emulator（動作確認）** | **L3 + Play Mode のみ** | L1・L2では届かない |

**FaceEmoの補足（実測）**: データ実体は `FaceEmoProject : ScriptableObject`
（`SerializableMenu` / `AV3Setting` …）と `MenuRepositoryComponent : MonoBehaviour`。
**つまりL1の汎用Inspectorから生の入れ子データとして見え、書けもする。**
ただし「どの表情がどのジェスチャに割り当たっているか」は入れ子のSerializableクラスの構造に
埋まっているので、**触れはするが意味の分かる形ではない**。実用にはL3が要る。

**動作確認の代替**: NDMFのbake（L2）は**処理済みのアバターをシーンに生成する**。
既存のプレビュー撮影と繋げば「MAのマージが効いたか」が**絵で**確認できる。
Play Modeを必要としないので、**av3emulatorが欲しい理由のうち静的な確認の部分はL2で埋まる**。
「実際に動かして遊ぶ」まで求めるならL3。

---

## 6. 段取り

1. **L1**（コンポーネント追加・削除）— 土台。MA/NDMFがここで実用になる
2. **L2**（メニュー列挙・実行）— L1で組んだものをbakeして確認できるようになる
3. ここで一度**実際に改変してみる**。L1+L2で何が足りないかは、使うまで分からない
4. **L3**（EditorWindow配信）— 前提が変わる（D13）ので、独立した判断として立てる
5. **L4** — 3で具体的な欠けが出たときだけ

---

## 7. 絶対に守ること

1. **ツール名を条件に書かない。** `if (toolName == "ndmf")` の類がコアに1つでも入ったら方針違反。
   ツールの都合は**ツール自身のvalidate関数・属性・マニフェスト**に判定させる
2. **MA/NDMF/その他の型を `using` しない。** 1行でも直接参照した瞬間、
   そのパッケージが無いプロジェクトで unibridge 全体が壊れる（`context.md` 3章）
3. **1ジョブ1操作。** `apply-edit` のバッチに構造変更を混ぜない
4. **worker はジョブ実行前に結果JSONを消す**（既に踏んでいる罠）
5. **書き込む操作は履歴に載せる**
6. **押せるのに必ず落ちるボタンを作らない。** 解決できないものはカタログに出さない
7. **検証は本物のプロジェクトを壊さずに行う。** `Assets` の外にコピーを控えてから着手する
