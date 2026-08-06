# Tasks — 隠しているものの一覧＋個別に戻す

決定事項は `plan.md` 5章。設計は同4章。検証は同6章。

## 0. 準備

- [x] 実行中のジョブが無いことを確認（backendのコードを触る前）
- [x] 検証対象を `Assets` の外へ**内容コピー**で控える
      （`~/backup-verify/removed-override-restore-2026-08-06/`、`baseline-sha256.txt`）

## 1. Unity側（`unity-editor/UnibridgeTools.cs`）

- [x] `HierarchyDump` に `removedGameObjects[]` を足す（フラット配列）
- [x] `CollectRemovedGameObjects()`: Prefabインスタンスのルートごとに
      `PrefabUtility.GetRemovedGameObjects` を呼ぶ。シーン／Prefabの両モード
- [x] `RevertRemovedGameObjectInScene` / `RevertRemovedGameObjectInPrefab`:
      `assetId` で現物と突き合わせてから `RevertRemovedGameObject` → 保存 → `newId`
- [x] `ResolveDaemonMethod` に2つ登録
- [x] **`ApplyRemovedGameObject` には触れない**（Prefabアセットを書き換える方向）

## 2. backend

- [x] `jobs/types.ts`: `RevertRemovedGameObjectJobData`
- [x] `routes/jobs.ts`: 3つ目の `op`、`assetId` 未指定は400
- [x] `jobs/worker.ts`: `structural-edit` の分岐に追加
- [x] `routes/hierarchy.ts`: `removedGameObjects` を通す（旧形式でも落ちない）
- [x] `history/store.ts`: `buildDetail` に新しい kind。
      `isRecorded` / `resolveAssetPath` が効いていることを確認

## 3. frontend

- [x] `lib/types.ts` / `lib/api.ts`
- [x] `components/HierarchyPanel.tsx`: 一覧セクション（ツリーの下・常設）＋戻す処理
      （ダンプし直し → 戻したものを選ぶ → `requestRecapture()` → `bumpHistory()`）
- [x] `components/HistoryPanel.tsx`: `describeDetail` の1行

## 4. 検証（`plan.md` 6章、gco実機）

- [x] X1 シーンで削除 → 一覧に出る
- [x] X2 1件だけ戻す（`m_RemovedGameObjects` が減る・`Plum.prefab` 無変更）
- [x] X3 `plain` / `added-override-removed` は一覧に出ない
- [x] X4 Prefabモード（入れ子の重複が出ないか）
- [x] X5 2件消して1件だけ戻す（**もう1件は消えたまま**）
- [x] X6 一覧が古い状態で押す（失敗・ファイル無変更）
- [x] X7 履歴に載る・その巻き戻しもできる
- [x] X8 戻したあとの取り直し（ジョブの並び）
- [x] X9 初期表示の視界（スクリーンショット。今回のビューポートは1316x903で、
      **スマホ幅は確認できていない**——`resize_window` は成功を返すが効かない）
- [x] X10 所要時間
- [x] X11 `tsc --noEmit`・`eslint .`
- [x] X12 控えからの復元（sha256一致）

## 5. 仕上げ

- [x] `findings.md` を書く
- [x] Vault `Human/Projects/Unibridge.md` に完了として記録
- [x] コミット（ワーキングツリーをクリーンに）
