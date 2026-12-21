# Findings（BlendShape名表示の作業ログ）

## 2026-07-31

## 実装

変更は**C#側のみ**、実質2箇所の小さな追加で済んだ。

- `TryGetArrayElementLabels(comp, arrayProp)` を追加。
  `m_BlendShapeWeights` かつ `SkinnedMeshRenderer` の場合だけ
  `sharedMesh.GetBlendShapeName(i)` で名前配列を作る
- `ExpandArrayElements` に `string[] elementLabels = null` の省略可能引数を追加し、
  ラベルがあれば `[i] 名前` の形式で出す

**`ExpandArrayElements`自体は汎用のまま**保った。ラベル解決の知識は
ヘルパー側に閉じているので、将来ほかの配列に名前を付けたくなったら
ヘルパーに条件を足すだけで済む。

### フォールバック方針

名前はあくまで「読めるとうれしい付加情報」で、無くても既存機能は成立する。
そのため**名前が引けないことを理由にダンプ全体を失敗させない**設計にした:

| 状況 | 挙動 |
|---|---|
| `sharedMesh`が`null` | `null`を返し、従来どおり添字のみ |
| 対象が`SkinnedMeshRenderer`でない | `null`を返す |
| `m_BlendShapeWeights`以外の配列 | `null`を返す（`m_Materials`等は無影響） |
| `blendShapeCount` < `arraySize` | 範囲外の要素だけ添字のみにフォールバック |

**添字は残した**。編集時のパス（`m_BlendShapeWeights.Array.data[0]`）と
対応づけられる情報を消すと、値がおかしい時に追えなくなるため。

## 検証結果（linux-host実機・実アバター）

### 名前が出るようになった

`Plum.prefab`の`Body`:

```
Blend Shape Weights      [756 件]
　[0] mouth_default      100.000
　[1] highlight_default  100.000
　…                      （全756件中2件を表示／754件は既定値のため省略）
```

### 別メッシュでも動く

`Costume_Shoes`（BlendShapeが1件だけのメッシュ）:

```
Materials                [1 件]
　[0]                    Plum_Costume
Mesh                     Costume_Shoes
Blend Shape Weights      [1 件]
　[0] Shoes_Sole_high    0.000
```

要素数1は`ArrayExpandAllMax`(32)以下なので、値が既定値(0)でも省略されずに出る。
設計どおりの挙動。

### 他の配列に影響していない

`m_Materials`は`Plum_Face`/`Plum_Face_Effect`のまま変化なし（ラベル対象外なので当然だが、
実際に確認した）。

### 実ブラウザでの確認

Claude in Chrome経由でlinux-hostのfrontend（`http://unity-host.example.net:3000`）を開き、
Hierarchyから`Body`を選択して確認:

```
Blend Shape Weights   [756 件]
   [0] mouth_default      [100.000]   ← 編集欄
   [1] highlight_default  [100.000]   ← 編集欄
   …                      （全756件中2件を表示／754件は既定値のため省略）
```

名前とインデントが崩れず描画され、編集欄も従来どおり出ている。
**frontendは今回も無変更**。

## 気づいたこと

- 実データのBlendShape名は`mouth_default`・`highlight_default`・`Shoes_Sole_high`のように
  **英数字だった**。当初は`口_あ`のような日本語名を想定していたが、このアバターは
  英語命名だった。日本語名のアバターでも同じ経路で出るはず（`GetBlendShapeName`は
  メッシュに格納された文字列をそのまま返すため）だが、**日本語BlendShape名での確認は
  できていない**
- 756件のうち非既定値が2件しかないのは、このPrefabが「素の状態」だからで、
  実際に表情を作り込んだシーン/Variantではもっと多くの名前が並ぶはず。
  そちらでの見え方（何十件も並んだ時のUI）は未確認

## 対応しなかったもの

- **既定値(0)のBlendShapeも名前付きで一覧する**機能。現状は既定値を省略する設計なので、
  「このメッシュにどんなBlendShapeがあるか」を眺める用途には使えない。
  必要になったら別途検討（表示件数が数百件になるため、絞り込みUIとセットで考えるべき）
- **BlendShape名での検索・絞り込み**
- **マテリアル配列の要素ラベル**（スロット名）。`m_Materials`は要素数が少なく、
  マテリアル名自体が値として出ているので追加ラベルは不要と判断
