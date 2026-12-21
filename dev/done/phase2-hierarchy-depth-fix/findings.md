# Findings（Hierarchy深さ制限バグ修正の作業ログ）

## 2026-07-31

## 修正内容

### C#側: 木構造 → DFS順のフラット配列

`GameObjectNode` の `public GameObjectNode[] children` を削除し、
`public int parentIndex`（ルートは-1）に置き換えた。
`HierarchyDump.roots` は `nodes`（フラット配列）に変更。

`BuildNode`（木を返す再帰関数）を `FlattenNode`（Listに詰める再帰手続き）に書き換えた。
**自分を`Add`してから子を再帰処理する**ため、親のindexは必ず子より小さくなる。
これによりbackend側は前から1パスで木を再構築できる。

これでJSONのネストは `dump → nodes配列 → node → components/position配列` の4段程度に
固定され、**GameObjectの階層がいくら深くなってもJsonUtilityの10段制限に掛からない**。

`DumpHierarchy`（シーン）と `DumpPrefabHierarchy`（Prefab）の両方の呼び出し側を更新。
Prefabモードの「idはPrefabルートからの相対ヒエラルキーパス」という方式はそのまま維持している。

### backend側: フラット配列 → 木の再構築

`routes/hierarchy.ts` に `buildTree()` を追加し、**APIのレスポンス形状は
従来どおり `roots[]` + 各ノードの `children[]` に保った**。
その結果 **frontend（`HierarchyPanel.tsx`・`lib/types.ts`）は一行も変更していない**。

防御として次を入れた:

- **旧形式の後方互換**: `nodes`が無く`roots`がある古い`hierarchy.json`が
  `screenshotDir`に残っていても、そのまま素通しで返す。
  （`hierarchy.json`は再ダンプで作り直されるキャッシュなので、
  移行直後に「更新」を押していない状態でもエラーにならないようにした）
- **壊れた`parentIndex`への耐性**: 範囲外・自己参照・前方参照の場合は
  そのノードをルート扱いにフォールバックする。ノードを取りこぼさず、
  無限ループにもならない

## 検証結果（linux-host実機・実アバター `sample-avatar-testproj`）

### 修正前後の比較（`Assets/Scene/base.unity`）

| | 修正前 | 修正後 |
|---|---|---|
| 総GameObject数 | 248（うち36は名前だけ） | **281** |
| 最大深さ | 10で打ち切り | **13** |
| 情報が欠けたノード | 36件 | **0件** |

深さ別の内訳（修正後、`incomplete`は`components`/`position`等が欠けたノード数）:

```
 depth   full  incomplete
     0      5           0
   ...    ...         ...
     9     38           0
    10     36           0      ← 修正前は36件すべてが名前だけだった
    11     27           0      ← 修正前は存在すらしなかった
    12      3           0
    13      3           0
total GameObjects: 281   max depth: 13
```

### 実際に回復したもの

**指ボーン**（修正前は`IndexIntermediate.L`以降が完全に欠落していた）:

```
depth=11 /Plum/Armature/Hips/Spine/Chest/Shoulder.L/UpperArm.L/LowerArm.L/Hand.L/
         IndexProximal.L/IndexIntermediate.L/IndexDistal.L
    components=['Transform'] pos=[0.0, 0.014, 0.0]
```

**ツインテール・アホ毛の毛先**（深さ13）:

```
Plum/Armature/Hips/Spine/Chest/Neck/Head/Hair_Root/Hair_twintail_L/
  Hair_twintail_L.001/.002/.003/.004/.004_end
```

### Inspectorも深い階層で動作

修正前は選択すらできなかった深さ11の`IndexDistal.L`に対して`inspector-dump`を実行:

```
name: IndexDistal.L
- Transform: 4 props
    m_LocalPosition = (0.000, 0.014, 0.000)
    m_LocalScale = (1.000, 1.000, 1.000)
```

**Phase 2タスク3（プロパティ編集）・タスク4（Prefab対応）の対象範囲も
同時に広がった**ことになる。

### Prefabモード

`Assets/Amatousagi/Plum/Plum.prefab` をダンプ:

```
total: 271  max depth: 13
id=Armature/Hips/Spine/Chest/Neck/Head/Hair_Root/Hair_Ahoge/Hair_Ahoge.001/
   Hair_Ahoge.002/Hair_Ahoge.003/Hair_Ahoge.004/Hair_Ahoge.004_end
```

ヒエラルキーパス方式のidが深い階層でも正しく組み立てられている。

### 後方互換・防御の確認

旧形式（`roots`に木が入ったJSON）を置いて`GET /api/hierarchy`を叩くと、
そのままの形で返ることを確認。

壊れた`parentIndex`（範囲外99・自己参照・前方参照）を含むJSONでは、
該当ノードがルートに昇格するだけで**5ノードすべてが保持され**、
クラッシュも欠落も起きないことを確認:

```
roots: 4
- A
  - B-normal-child
- C-out-of-range
- D-self-ref
- E-forward-ref
```

## 気づいたこと

- Phase 2タスク1の findings にあった「`JsonUtility.ToJson`が再帰的な木構造を
  問題なくシリアライズできることを実機で確認」という記録は、**確認範囲が
  浅かった**（当時のテストシーンは深さ3程度）。「実機で確認した」と書いてあっても、
  その確認が**どの範囲をカバーしていたか**まで記録しないと、後から誤った安心材料に
  なりうるという教訓
- このバグは素のテストプロジェクトでは絶対に再現せず、**実アバターを使って初めて
  露見した**。Phase 3タスク2でユーザーが実アバターをlinux-hostに用意してくれたことが
  発見の直接のきっかけになっている
- 静かに（例外もログも無く）データが落ちる類のバグなので、
  「動いているように見える」状態が長く続いていた。Phase 1の教訓
  （エラーのサイレント握り潰しを避ける）と同じ構図が、
  今回はUnity APIの仕様側で起きていた

## 対応しなかったもの

- **frontendのブラウザ実操作確認**: API形状を変えていないため`HierarchyPanel.tsx`は
  無変更で、backendのAPIレベルまでで検証を止めた。linux-hostではfrontendを起動していない
- **深さ以外のJsonUtility制限**: 配列要素数の上限等は今回調べていない。
  281ノード規模では問題が出ていない
