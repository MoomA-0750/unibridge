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

---

# その2: GameObjectの削除（2026-08-06）

決定事項は `plan.md` 15章。設計は同12章、**核心は10章**（Prefabインスタンスの中身を消す意味）。

## 6. 準備

- [x] 実行中のジョブが無いことを確認（backendのコードを触る前）
- [x] 検証対象を `Assets` の外へコピーして控える（`~/backup-verify/structural-edit-delete-2026-08-06/`）
- [x] Hierarchyの基準値（ノード数）を控え直す（セッションをまたぐと変わりうる）
- [x] **R0: `DestroyImmediate` がPrefabインスタンスの子に対して何をするかを最初に実測**
      （例外か、Removed GameObject オーバーライドか）

## 7. Unity側（`unity-editor/UnibridgeTools.cs`）

- [x] `DeleteGameObject`（シーン）: `-scenePath` `-targetId`(GlobalObjectId)
- [x] `DeleteGameObjectInPrefab`（Prefab）: `-prefabPath` `-targetPath`
- [x] 拒否: Prefabルート自身 / シーンのルート直下 / 見つからないid
- [x] `removalKind` の判定（`IsAddedGameObjectOverride` / `GetRemovedGameObjects`）
- [x] 削除後の親のidを返す（削除前に取っておく）
- [x] 結果JSON `structural-edit.json` に `op: "delete-gameobject"` で書く
- [x] `ResolveMethod` に登録
- [x] 検証用プロジェクトの `Assets/Editor/` へコピー

## 8. backend

- [x] `jobs/types.ts`: `op` を union に。削除用のフィールド（`targetId`）
- [x] `jobs/worker.ts`: op とシーン／Prefabの分岐。**実行前に結果JSONを消す**（既存の処理を維持）
- [x] `routes/jobs.ts`: zodスキーマを discriminated union に

## 9. frontend

- [x] `lib/types.ts` / `lib/api.ts`: `op` union、`removalKind`、削除ジョブ投入
- [x] `HierarchyPanel.tsx`: 追加UIの隣に削除（2段階ボタン、対象名と「子ごと消える」旨）
- [x] 未保存の編集があるときは止める（追加と同じガード）
- [x] 成功後: 再ダンプ → **親を選択** → Inspector → `requestRecapture()`
- [x] `removalKind` が `removed-override` のときは**Prefabには残っていることを出す**

## 10. 検証（`plan.md` 14章）

- [x] R0 `DestroyImmediate` の挙動
- [x] R1 追加したものの削除（`m_AddedGameObjects` が減る／YAML）
- [x] R2 Prefab由来の子の削除（`m_RemovedGameObjects` が増える／Prefabアセット無変更）
- [x] R3 Prefabアセットの中の子の削除（YAML）
- [x] R4 ルートの拒否（ファイル無変更）
- [x] R5 存在しないid（ファイル無変更・結果JSONは404）
- [x] R6 削除後に親が選択されInspectorが開く
- [x] R7 未保存の編集があるとき止まる
- [x] R8 自動プレビューの撮り直し
- [x] R9 削除UIが初期表示の視界に入っているか（スクリーンショット）
- [x] R10 所要時間の実測
- [x] R11 控えからの復元（sha256一致）

## 11. 仕上げ

- [x] `tsc --noEmit`（backend / frontend）、`eslint .`
- [x] `findings.md`
- [x] Vault `Human/Projects/Unibridge.md` に結果を追記
- [x] コミット（ワーキングツリーをクリーンに）

---

# その2の申し送りのうち小さい2件（2026-08-06、同日追加）

ユーザーの判断で、履歴機能に着手する前に小さい2件を先に片付けた。

## 12. シーンのルート直下も削除できるようにする

- [x] Unity側: 親がいない場合の拒否をやめ、`hadParent` を結果に持たせる
- [x] frontend: `hadParent=false` なら**選択を解除**（`clearSelection`）。
      「見つからなかった」とは書かない（異常ではないため）
- [x] **`DescribeRemoval` の誤分類を修正**: Prefabインスタンスの**ルート自身**を
      消すのはオーバーライドではないので `plain`
      （`GetOutermostPrefabInstanceRoot(go) == go`）

## 13. Hierarchyの取得元が変わったら選択を解除する

- [x] `loadHierarchy` が取得元を返すようにし、`refresh` で前後を比較して
      変わっていれば `clearSelection`

## 14. 検証

- [x] V1 シーンのルート直下かつPrefabインスタンスのルート（`Plum`）の削除 →
      **`plain`**・`hadParent=false`・`Plum.prefab` 無変更・274→3ノード
- [x] V2 シーン→Prefabに切り替えて更新 → Inspectorごと消える（実ブラウザ）
- [x] V3 ルート直下の削除（実ブラウザ）→ 選択解除・**通知は残る**
- [x] **V4 常駐Unityを動かしたままシーンを控えから戻す → 次のダンプで
      ディスクから読み直され、ファイルも書き換わらない**（履歴機能の下調べ）
- [x] 控えからの復元（sha256一致）
- [x] `tsc --noEmit` / `eslint .`
