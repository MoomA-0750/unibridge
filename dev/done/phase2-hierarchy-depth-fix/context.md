# Hierarchyダンプの深さ制限バグ修正

## 背景

Phase 3「複数OS完全対応」タスク2（linux-host実機検証）で、実アバター
`sample-avatar-testproj` を使った検証中に発見した**既存バグ**。
多OS対応とは無関係で、Phase 2タスク1（Hierarchy表示）から存在していた。

詳細な発見時の記録は `dev/done/phase3-multi-os-gco-verify/findings.md` の8節。

## 症状

`GET /api/hierarchy` の結果で、**深さ10（0起点）のノードだけが
`components`・`position`・`rotation`・`scale`・`children` をすべて失い、
`active`・`id`・`name` の3フィールドしか持たない**。それより深いノードは
1件も出力されない。エラーも例外も出ないため、UI上は「そこで階層が終わっている」
ようにしか見えない。

実測（`sample-avatar-testproj` の `Assets/Scene/base.unity`）:

```
 depth   full  truncated
     0      5          0
   ...    ...        ...
     9     38          0
    10      0         36     ← 全滅
total dumped=248  full=212  truncated=36
```

切り捨てが起きるのは深さ10ちょうどのみ。実例:

```
/Plum/Armature/Hips/Spine/Chest/Neck/Head/Ear_Root/Ear_L/Ear_L.001/Ear_L.002
```

## 原因

`UnibridgeTools.BuildNode` が `GameObjectNode` に
`public GameObjectNode[] children` を持たせた**再帰的な木構造**を作り、
それを `JsonUtility.ToJson(dump, true)` でシリアライズしている。

**Unityの`JsonUtility`にはネスト深さ10段までという制限**があり、
それを超えた分は例外もエラーも出さずに静かに落とされる。

Phase 2タスク1の findings には「`JsonUtility.ToJson`が再帰的な木構造を
問題なくシリアライズできることを実機で確認」とあるが、当時の検証は
浅い階層しか見ていなかった（素のテストシーンは深さ3程度）。

## 影響範囲

- `DumpHierarchy`（シーン）と `DumpPrefabHierarchy`（Prefab）の**両方**が
  同じ `BuildNode` を使っているため、どちらも同じバグを持つ
- VRChatアバターでは髪・耳・スカート・**指ボーン**が深さ11を超えるのはごく普通
  （`Hips/Spine/Chest/Shoulder/Arm/Forearm/Hand/Index1/Index2...`）
- Hierarchyツリーで末端ボーンが表示されない
- 深さ11以深のGameObjectはInspector表示（タスク2）・プロパティ編集（タスク3）・
  Prefab対応（タスク4）の対象にもできない

Inspector側の構造（`GameObjectDetail` → `ComponentDetail[]` → `PropertyEntry[]`）は
ネスト3段で制限に掛からないため**影響なし**。`PropertyEditRequest`も同様。

## 方針

**C#側では木構造をやめてフラットな配列にし、木の再構築はbackend（TypeScript）で行う。**

- `GameObjectNode` から `children` を削除し、代わりに `parentIndex`（intのルートは-1）を持たせる
- `HierarchyDump.roots`（ネストした木）を `nodes`（フラットな配列）に変える
- これでJSONのネストは「dump → nodes配列 → node → components/position配列」の
  4段程度に収まり、階層がいくら深くなっても制限に掛からない
- backendの `routes/hierarchy.ts` でフラット配列から `roots`+`children` の木を再構築して返す
  → **APIのレスポンス形状は変えない**ので frontend（`HierarchyPanel.tsx`・`lib/types.ts`）は
    一切変更不要。変更の影響範囲を最小化する

### 検討して採らなかった案

- **C#で手書きのJSON生成に切り替える**: 制限は回避できるが、文字列エスケープ・
  数値フォーマットを自前で持つことになり、日本語を含むGameObject名での破損リスクを
  新たに抱える。`JsonUtility`のエスケープ実装を捨てる理由が無い
- **深さ10ごとに分割してダンプ**: 実装が複雑なうえ、Unity起動を複数回必要とし
  （1回25秒〜）体験が悪化する

### DFS順の保証

フラット化はDFSで行い、**親が必ず自分より前に現れる**（`parentIndex < 自分のindex`）
ようにする。これによりbackend側の木の再構築が前から1パスで済む。
