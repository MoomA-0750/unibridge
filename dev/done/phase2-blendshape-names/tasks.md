# Tasks

`m_BlendShapeWeights`の各要素を、添字だけでなくBlendShape名で表示する。

## 受け入れ条件（EARS記法）

- WHEN `SkinnedMeshRenderer`のBlendShapeWeightを表示する時、THE システム SHALL
  各要素にメッシュが持つBlendShape名を併記する
- THE システム SHALL 添字（`[0]`等）も併せて表示する（編集パスとの対応を残すため）
- IF `sharedMesh`が未設定、またはBlendShape数と配列長が食い違う場合、THEN
  THE システム SHALL 名前を省いて添字のみで表示し、**ダンプ全体を失敗させない**
- THE 変更 SHALL `m_Materials`など他の配列の表示を変えない

## 実装

- [x] `ExpandArrayElements`に要素ラベル配列（省略可）の引数を追加
- [x] `TryGetArrayElementLabels()`で`SkinnedMeshRenderer`+`m_BlendShapeWeights`の
      場合のみBlendShape名を解決
- [x] 異常系（sharedMesh=null、件数不一致、別コンポーネント）のフォールバック
- [x] TypeScriptの変更は無し（C#のみ）。frontendも無変更で済んだ

## 検証（linux-host実機・実アバター）

- [x] `Plum.prefab`の`Body`でBlendShape名が出ること
      → `[0] mouth_default` / `[1] highlight_default`
- [x] 添字も残っていること → `[i] 名前` の形式
- [x] `m_Materials`の表示が従来どおりであること → `Plum_Face`/`Plum_Face_Effect`で変化なし
- [x] 別メッシュでも動くこと → `Costume_Shoes`で`[0] Shoes_Sole_high`
- [x] 実ブラウザ（Claude in Chrome）で表示を確認 → 名前・インデント・編集欄とも正常

### 受け入れ条件の充足状況

| 条件 | 状況 |
|---|---|
| BlendShape名を併記する | ✅ |
| 添字も併せて表示する | ✅ `[i] 名前` |
| 名前が引けなくてもダンプ全体を失敗させない | ✅ 4つのフォールバック経路を用意 |
| 他の配列の表示を変えない | ✅ `m_Materials`で確認 |

## 持ち越し

- **日本語BlendShape名での確認は未実施**。実データが英数字命名（`mouth_default`等）
  だったため。`GetBlendShapeName`はメッシュの文字列をそのまま返すので同じ経路で
  出るはずだが、確認はできていない
- **表情を作り込んだPrefab/シーンでの見え方は未確認**。今回のPrefabは非既定値が
  2件しかなく、数十件並んだ時のUIは見ていない
- 既定値(0)のBlendShapeも一覧したい場合は現状の設計では見られない
  （表示件数が数百件になるため、絞り込みUIとセットで検討すべき）
