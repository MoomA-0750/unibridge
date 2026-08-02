# Tasks — InspectorでBlendShapeを探せるようにする

決定は `plan.md` の1章（D1〜D6、2026-08-02にユーザーが選択）。

## 実装

- [x] T1 検証対象の**内容そのもの**を `Assets` の外へコピーして控える
      （`git checkout` は使わない）
- [x] T2 Unity: `PropertyEntry.changed`（`prefabOverride`）と
      `ComponentDetail.isPrefabInstance`（`isInstantiatedPrefab`）を追加
- [x] T3 Unity: **`IsDefaultValue()` を削除**（軸が「変更あり」だけになり未使用に）
- [x] T4 Unity: `ExpandArrayElements()` と `DumpComponentProperties()` の**両方**に
      `changed` を入れる。親行の件数表示を `[N 件／変更あり M件]` に
- [x] T5 Unity: `BuildComponentDetail()` に集約（シーン版とPrefab版で食い違わせない）
- [x] T6 frontend: `lib/types.ts` に `changed` / `isPrefabInstance`
- [x] T7 frontend: `normalizeForSearch()`（NFKC + 小文字化 + ひらがな→カタカナ）
- [x] T8 frontend: `ArrayFilterBar`（検索欄・変更ありのみ・件数表示）とCSS
- [x] T9 frontend: 絞り込みロジック。**未保存の編集がある行は一致しなくても残す**
- [x] T10 `unity-editor/UnibridgeTools.cs` を検証プロジェクトの `Assets/Editor/` へコピー

## 検証（合格条件は plan.md 6章）

- [x] V1 シーンの `Plum/Body`: マテリアルが `changed=false`・親行が `[2 件]`／
      BlendShapeの `changed` が1件
- [x] V2 Prefab編集パス: `changed` が92件（着手前の実測と一致）
- [x] V3 `Main Camera`: `isPrefabInstance=false`、トグルを出さない
- [x] V4 実ブラウザ: `ウィンク` → 4件。**`ｳｨﾝｸ２右`（半角カタカナ）も出る**
- [x] V5 実データ照合 + 実ブラウザ: `EYE`/`eye`、`まばたき`/`マバタキ` が同一結果
- [x] V6 実ブラウザ: 「変更ありのみ」→ 756件中1件
- [x] V7 実ブラウザ: 親行の件数表示（`[756 件／変更あり 1件]` / `[2 件]`）
- [x] V8 実ブラウザ: 絞り込みで隠れる編集が残り、印が付き、保存されることを実証
- [x] V9 **スクリーンショット**で初期表示の視界にツールバーが入っているか
- [x] V10 性能（絞り込み時10〜22ms／全件復帰151〜212ms。findings.md 5章）
- [x] V11 `tsc --noEmit` / `eslint .`
- [x] V12 控えたシーン/Prefabを**コピーから**戻して sha256 一致

## 完了時

- [x] findings.md を書く
- [x] Vault `Human/Projects/Unibridge.md` を更新
- [x] `dev/active/` → `dev/done/` へ移動し、ワーキングツリーをクリーンにする

## 完了メモ（2026-08-02）

全タスク・全検証項目を実施した。壊れていた「既定値以外」は、判定を直すのではなく
**概念ごと削除**して `prefabOverride` に置き換わった（findings.md 1章）。
セッション間で検証シーンが書き換わっていた件も記録した（同7章）。
