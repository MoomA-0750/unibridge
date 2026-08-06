# Tasks — 隠しているコンポーネントの一覧＋個別に戻す

決定は `plan.md` 3章。結果は `findings.md`。

## 1. Unity側
- [x] `RemovedComponentEntry` と `HierarchyDump.removedComponents`
- [x] `CollectPrefabRemovals()`（GameObjectとコンポーネントを1回の走査で集める）
- [x] `RevertRemovedComponentInScene` / `…InPrefab`（`assetId` で現物と突き合わせ）
- [x] `ResolveDaemonMethod` に2つ登録。**`ApplyRemovedComponent` には触れない**

## 2. backend
- [x] `jobs/types.ts` / `routes/jobs.ts`（4つ目の `op`）/ `jobs/worker.ts`
- [x] `routes/hierarchy.ts`（`removedComponents` を通す）
- [x] `history/store.ts`（`buildDetail` に新しい kind）

## 3. frontend
- [x] `lib/types.ts` / `lib/api.ts`
- [x] `HierarchyPanel.tsx`（同じセクションに種別バッジ付きで並べる・戻す処理を共通化）
- [x] `HistoryPanel.tsx`

## 4. 検証（`findings.md` 5章）
- [x] C1 一覧に出る  - [x] C2 シーンで戻す  - [x] C3 Prefabで戻す
- [x] C4 古い一覧から押す（失敗・ファイル無変更）  - [x] C5 履歴
- [x] C6 初期表示の視界（403px幅）  - [x] C7 戻したあとの選択
- [x] C8 `tsc` / `eslint`  - [x] C9 控えからの復元・使い捨てスクリプトの削除

## 5. 仕上げ
- [x] `findings.md`
- [x] Vault に記録
- [x] コミット
