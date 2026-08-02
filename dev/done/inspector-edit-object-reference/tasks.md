# Tasks — Inspectorで参照（ObjectReference）を編集できるようにする

決定は `plan.md` の1章（D1〜D5、2026-08-02にユーザーが選択）。

## 実装

- [x] T1 検証対象の**内容そのもの**を `Assets` の外へコピーして控える
      （`base 1.unity` と検証用Prefab。`git checkout` は使わない）
- [x] T2 Unity: `prop.type`（`PPtr<Material>`）から `System.Type` を解決するヘルパ
- [x] T3 Unity: `IsEditableType(型enum)` → `IsEditableProperty(SerializedProperty)`。
      ObjectReferenceは「アセット型」かつ「現在値のGUID:localIdが引ける」ときだけ編集可
- [x] T4 Unity: `PropertyEntry.objectType` 追加。`PropertyToEditString` に
      ObjectReference（`GUID:localFileId`）を追加
- [x] T5 Unity: `DumpComponentProperties()` と `ExpandArrayElements()` の**両方**を
      新しい判定・`objectType` に対応させる（片方だけだとマテリアルに情報が付かない）
- [x] T6 Unity: 候補の列挙（`AssetDatabase.FindAssets("t:<型>")` + サブアセット）と
      `GameObjectDetail.assetCandidates` への同梱。上限超過は件数を明示
- [x] T7 Unity: `ApplyEditToProperty` に `case "ObjectReference"`。
      解決失敗・空文字は例外。代入後に読み戻して検証
- [x] T8 backend: `jobs/types.ts` の対応型コメントを更新（コードの変更は無い見込み）
- [x] T9 frontend: `lib/types.ts` に `objectType` / `assetCandidates`
- [x] T10 frontend: `PropertyInput` のObjectReference分岐（絞り込み欄 + select）、
      `validateEdits` の対応、CSS
- [x] T11 `unity-editor/UnibridgeTools.cs` を検証プロジェクトの `Assets/Editor/` へコピー

## 検証（合格条件は plan.md 6章）

- [x] V1 ダンプに `objectType=Material` / `editable=true` / `editValue=<guid>:2100000`
- [x] V2 `m_RootBone`（`PPtr<Transform>`）は `editable=false` のまま
- [x] V3 curl: マテリアル差し替え → 再ダンプとYAMLの両方で確認
- [x] V4 curl: 障害注入（存在しないGUID・型違い）→ 全件保存されない
- [x] V5 curl: 空文字 → 拒否される
- [x] V6 curl: メッシュ（FBX内サブアセット）の差し替え
- [x] V7 curl: Prefab側でも同じ経路が通る
- [x] V8 実ブラウザ: 差し替え → 保存 → 再取得で反映
- [x] V9 **スクリーンショット**で初期表示の視界にドロップダウンが入っているか
- [x] V10 Inspectorダンプの所要時間（候補列挙の前後で比較）
- [x] V11 `tsc --noEmit` / `eslint .`
- [x] V12 控えたシーン/Prefabを**コピーから**戻して sha256 一致を確認

## 完了時

- [x] findings.md を書く
- [x] Vault `Human/Projects/Unibridge.md` を更新
- [x] `dev/active/` → `dev/done/` へ移動し、ワーキングツリーをクリーンにする

## 完了メモ（2026-08-02）

全タスク・全検証項目を実施した。検証中に**実機で1件バグを発見して修正**している
（ドロップダウンでEnterを押すと選んだ瞬間に保存まで走っていた。findings.md 6章）。
V10（候補列挙のコスト）は退避不要と判定（findings.md 4章）。
