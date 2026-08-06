# Tasks — 構造的な変更（Prefabの追加）

決定事項は `plan.md` 7章。設計は同2章。

## 0. 準備

- [x] 検証対象を `Assets` の外へコピーして控える
      （`~/backup-verify/structural-edit-2026-08-06/`、`baseline-sha256.txt`）
- [x] 実行中のジョブが無いことを確認（backendのコードを触る前）
- [x] Hierarchyの基準値（ノード数）を控え直す（シーン274 / Prefab271）

## 1. Unity側（`unity-editor/UnibridgeTools.cs`）

- [x] `AddPrefabInstance`（シーン）: `-scenePath` `-parentId`(GlobalObjectId) `-prefabPath`
- [x] `AddPrefabInstanceToPrefab`（Prefab）: `-prefabPath` `-parentPath` `-addPrefabPath`
- [x] 共通処理: `PrefabUtility.InstantiatePrefab` → 親を設定 →
      `GameObjectUtility.EnsureUniqueNameForSibling` → 保存 → 新idを取得
- [x] 自己参照の拒否（編集中のPrefab自身・それをベースに持つVariant）
- [x] 結果JSON `structural-edit.json` を書く（`ok` / `op` / `newId` / `newName` / `error`）
- [x] 常駐のディスパッチ表（`ResolveMethod`）に登録
- [x] 検証用プロジェクトの `Assets/Editor/` へコピー

## 2. backend

- [x] `jobs/types.ts`: `structural-edit` ジョブ（`op: "add-prefab"`）
- [x] `jobs/worker.ts`: シーン／Prefabの分岐。**実行前に結果JSONを消す**
      （Quest対応で踏んだ「前回の結果が今回の結果に化ける」を作らない）
- [x] `routes/jobs.ts`: zodスキーマ
- [x] `routes/structural-edit.ts`: `GET /api/structural-edit/result`
- [x] `index.ts` にルートを登録

## 3. frontend

- [x] `lib/types.ts` / `lib/api.ts`: 型とAPI
- [x] `HierarchyPanel.tsx`: 選択中のGameObjectのInspectorセクション先頭に
      「この配下にPrefabを追加」（Prefab選択＋絞り込み＋追加ボタン）
- [x] 成功後: Hierarchyを取り直し → `newId` を選択 → Inspectorを開く →
      `requestRecapture()`
- [x] 見つからなかった場合は**別のものを選ばず**、選択できなかったことを出す

## 4. 検証（`plan.md` 6章）

- [x] S1 シーンへの追加
- [x] S2 `newId` と再ダンプのidの一致
- [x] S3 同名の兄弟がある状態での追加（一意化）
- [x] S4 Prefabへの追加が **`PrefabInstance` として** 保存される（YAMLで確認）
- [x] S5 自己参照の拒否（ファイル無変更をsha256で確認）
- [x] S6 存在しないPrefabパス（ファイル無変更）
- [x] S7 自動プレビューの撮り直し
- [x] S8 追加UIが初期表示の視界に入っているか（スクリーンショット）
- [x] S9 所要時間の実測
- [x] S10 控えからの復元（sha256一致）

## 5. 仕上げ

- [x] `tsc --noEmit`（backend / frontend）、`eslint .`
- [x] `findings.md`
- [x] Vault `Human/Projects/Unibridge.md` に結果を追記
- [x] コミット（ワーキングツリーをクリーンに）
