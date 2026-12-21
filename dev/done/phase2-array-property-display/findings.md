# Findings（配列プロパティ表示の作業ログ）

## 2026-07-31

## 実装

`UnibridgeTools.DumpComponentProperties`に配列展開を追加した。
変更は**C#側のみ**で、backend・frontendは1行も触っていない
（`PropertyEntry`の配列が増えるだけで、APIの形は変わらないため）。

追加したもの:

- `ExpandArrayElements()`: 配列要素を`PropertyEntry`として展開する
- `IsDefaultValue()`: 要素が既定値のままか判定（float=0・int=0・bool=false・
  空文字・null参照）。**判定できない型は「既定値ではない」扱いにして必ず出す**
  （取りこぼさない側に倒す）
- `IsEditableType()`: 既存の編集可能型判定を関数に切り出して重複を解消

### 要素数の扱い

| 条件 | 挙動 |
|---|---|
| 要素数 ≤ 32 | 全要素を展開（マテリアルはここに該当） |
| 要素数 > 32 | 既定値のままの要素を省略し、設定済みのものだけ展開 |
| 展開数が64超 | そこで打ち切り（保険。通常は上の絞り込みで収まる） |

**省略が発生したら必ずサマリ行を出す**設計にした。
`dev/done/phase2-hierarchy-depth-fix/`で「静かにデータが欠ける」バグを
直したばかりなので、同じ構図を自分で作らないことを設計上の制約として置いた。

## 検証結果（linux-host実機・実アバター）

### マテリアルが名前で見えるようになった

`Plum.prefab`の`Body`（SkinnedMeshRenderer）:

```
Materials            m_Materials                     Generic         [2 件]
　[0]                m_Materials.Array.data[0]       ObjectReference Plum_Face
　[1]                m_Materials.Array.data[1]       ObjectReference Plum_Face_Effect
```

### BlendShapeWeightが「実際に設定されているものだけ」に絞られた

756件のうち非0はわずか2件で、省略の理由も明示される:

```
Blend Shape Weights  m_BlendShapeWeights             Generic  [756 件]
　[0]                m_BlendShapeWeights.Array.data[0]  Float  100.000   (editable)
　[1]                m_BlendShapeWeights.Array.data[1]  Float  100.000   (editable)
　…                  m_BlendShapeWeights.__summary   Summary  （全756件中2件を表示／754件は既定値のため省略）
```

### 本題: Variantのオーバーライドが見えるようになった

**これがこのタスクの目的**。`Plum`（ベース）と`Plum_kaihen`（Variant）の
`Body`を比較すると、**修正前は差分0件**だったものが:

```
Plum vs Plum_kaihen の Body: 値が異なるプロパティ 1 件
  [SkinnedMeshRenderer] m_Materials.Array.data[0]
      Plum        = Plum_Face
      Plum_kaihen = Plum_Face_Kaihen
```

Variantが何を差し替えているのかがUIから読み取れるようになった。

### 副産物: BlendShapeWeightが編集できるようになった

想定どおり、`so.FindProperty()`は`m_BlendShapeWeights.Array.data[0]`のような
配列要素パスを解決できるため、**既存の編集経路を一切変えずに配列要素の編集が
可能になった**。実際に`100.000` → `42.5`へ編集・保存し、読み直して反映を確認した
（テスト後`git checkout`で復元済み、prefabの差分が無いことを確認）。

マテリアルは`ObjectReference`型なので`editable=false`のまま（表示のみ）。

### frontendは変更不要だった

`HierarchyPanel.tsx`は`prop.editable`で入力欄の有無を分岐しているため、
`Summary`行は読み取り専用のテキストとして自然に表示される。
`PropertyEntry`の型も変わっていないので`lib/types.ts`も無変更。

## 判断したこと・見送ったこと

- **BlendShape名の解決は見送った**。`SkinnedMeshRenderer.sharedMesh.GetBlendShapeName(i)`
  を使えば`[93]`ではなく「口_あ」等の名前で出せて格段に分かりやすくなるが、
  コンポーネント固有の特別扱いが必要になる。今回は「汎用の配列展開」に絞った方が
  変更が小さくレビューしやすいと判断した。**実用上の価値は高いので次タスク候補**
- **マテリアルの差し替え（ObjectReferenceの編集）は対象外**。参照先アセットを
  選ぶUIが必要で、Phase 2が明示的にスコープ外としている構造的変更に近い
- **既定値の省略しきい値（32/64）に強い根拠は無い**。マテリアルが確実に全部出る
  こと、BlendShapeWeightが絞り込みの対象になることを満たす値として選んだ。
  実運用で不足が出れば調整すればよい
- 要素が構造体（`Generic`）の配列は`(...)`のままで、深い再帰はしていない
