# BlendShapeWeightを名前で表示する

## 背景

`dev/done/phase2-array-property-display/`（配列プロパティ表示）で
「実用価値は高いが、コンポーネント固有の特別扱いが必要になるので今回は見送る」
として次タスク候補に送った項目。

## 現状

配列展開により`m_BlendShapeWeights`の中身は見えるようになったが、**添字のまま**:

```
Blend Shape Weights  [756 件]
　[0]                100.000
　[1]                100.000
　…                  （全756件中2件を表示／754件は既定値のため省略）
```

`[0]`が何のBlendShapeなのかが分からない。VRChatアバターのBlendShapeは
表情（`口_あ`等）・体型調整・衣装の変形など**名前にこそ意味がある**ため、
添字だけでは実質使えない。アバター改変ではBlendShape調整が
マテリアル差し替えと並ぶ主要作業なので、実用上のインパクトが大きい。

## 方針

`SkinnedMeshRenderer.sharedMesh.GetBlendShapeName(i)`でメッシュが持つ
BlendShape名を引き、要素のラベルに併記する。

```
　[0] 口_あ           100.000
```

**添字は残す**。編集時のパス（`m_BlendShapeWeights.Array.data[0]`）と
対応づけられる情報を消してしまうと、値がおかしい時に追いにくくなるため。

### 実装の形

`ExpandArrayElements`に「要素ラベルの配列（省略可）」を渡せるようにし、
ラベルの解決は`DumpComponentProperties`側の小さなヘルパーで行う。
こうすると`ExpandArrayElements`自体は汎用のまま保てる
（将来ほかの配列に名前を付けたくなったらヘルパーを足すだけで済む）。

### 想定する異常系

- `sharedMesh`が`null`（メッシュ未設定のSkinnedMeshRenderer）→ 従来どおり添字のみ
- `blendShapeCount`と`arraySize`が食い違う（メッシュ差し替え後など）
  → 範囲外は添字のみにフォールバックし、例外を出さない
- そもそも対象コンポーネントが`SkinnedMeshRenderer`でない → 何もしない

**名前が引けないことを理由にダンプ全体を失敗させない**のが原則。
ここは「読めるとうれしい付加情報」であって、無くても既存機能は成立する。

## スコープ外

- **マテリアル配列の要素ラベル**（スロット名）。`m_Materials`は要素数が少なく
  マテリアル名自体が値として出ているので、追加のラベルは不要と判断
- BlendShape名での検索・絞り込みUI
- 既定値（0）のBlendShapeも名前付きで一覧したい、という要望への対応
  （現状は既定値を省略する設計。必要になったら別途検討）
