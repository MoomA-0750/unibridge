# 配列プロパティ（マテリアル・BlendShapeWeight等）をInspectorに表示する

## 背景

`dev/done/phase2-prefab-variant-verify/`（Prefab Variant検証）で発見した制約の1件目。
実用上のインパクトが最も大きいと判断してユーザーが優先指定した。

## 現状の問題

`UnibridgeTools.DumpComponentProperties`は`SerializedProperty.NextVisible(false)`で
**コンポーネント直下の兄弟プロパティしか辿らない**ため、配列の中に入らない。
その結果`PropertyToDisplayString`が配列を要素数だけの文字列にしている:

```csharp
case SerializedPropertyType.Generic:
    return prop.isArray ? $"[{prop.arraySize} 件]" : "(...)";
```

Inspectorでの見え方:

```
m_Materials         type=Generic  value=[2 件]
m_BlendShapeWeights type=Generic  value=[756 件]
```

**Prefab Variantにとってこれが特に痛い**。実測した`Plum_kaihen`のオーバーライド48件の内訳は
マテリアル16件・BlendShapeWeight 10件・実質no-opの`m_IsActive` 3件で、
**Variantの差分のほぼ全部が配列要素**。つまり「このVariantが何を変えているのか」が
UIから一切分からない。アバター改変ではマテリアル差し替えとBlendShape調整が
作業の中心なので、実用上の欠落として大きい。

## 方針

`DumpComponentProperties`で配列を検出したら、その要素を追加の`PropertyEntry`として展開する。

### 要素数の扱い（最重要の設計判断）

`m_Materials`は2件だが`m_BlendShapeWeights`は**756件**あり、全部出すと
ペイロードが肥大するうえUIも使い物にならない。一方で単純に上限で打ち切ると、
**まさに今回直したばかりの「静かな切り捨て」を再発させる**ことになる
（`dev/done/phase2-hierarchy-depth-fix/`の教訓）。

そこで次のルールにする:

1. **要素数が32以下**: 全要素を展開する（マテリアルはここに該当し、常に全部見える）
2. **要素数が32超**: **既定値のままの要素を省略**し、既定値でないものだけ展開する
   （float=0、int=0、bool=false、空文字、null参照を「既定値」とみなす）。
   BlendShapeWeightは大半が0なので、実際に調整された数十件だけが出る
3. さらに展開数が64を超える場合はそこで打ち切る
4. **省略が発生した場合は必ず「何件を、どういう基準で省略したか」を明示する
   サマリ行を出す**。黙って消さない

3は保険で、通常は2で十分に収まる想定。

### 編集について

`ApplyGameObjectEdit`は`so.FindProperty(edit.path)`でプロパティを解決しており、
`m_BlendShapeWeights.Array.data[93]`のような配列要素パスも`FindProperty`は解決できる。
そのため**要素を展開すれば、既存の`editable`判定（Integer/Boolean/Float/String）が
そのまま効いてBlendShapeWeightの編集が可能になる**見込み。
これは副産物だが実用価値が高いので、実機で編集できることまで確認する。

マテリアルは`ObjectReference`型なので`editable=false`のまま（表示のみ）。
オブジェクト参照の差し替えUIはPhase 2のスコープ外（構造的変更に近い）。

## スコープ外

- **BlendShape名の解決**: `SkinnedMeshRenderer.sharedMesh.GetBlendShapeName(i)`を使えば
  `data[93]`ではなく「口_あ」等の名前で出せて格段に分かりやすくなるが、
  コンポーネント固有の特別扱いが必要になる。今回は汎用の配列展開に絞り、
  必要なら次タスクとする
- **マテリアルの差し替え（ObjectReferenceの編集）**
- **入れ子の構造体配列の深い再帰**（要素が`Generic`なら`(...)`のまま）
