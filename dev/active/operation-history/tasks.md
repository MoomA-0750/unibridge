# Tasks — 操作履歴＋巻き戻し T1（記録と表示）

決定事項は `plan.md` 5章。設計は同2章。検証は同4章。

## 0. 準備

- [x] 実行中のジョブが無いことを確認（backendのコードを触る前）
- [x] 検証対象を `Assets` の外へコピーして控える
      （`~/backup-verify/operation-history-2026-08-06/`、`baseline-sha256.txt`、10ファイル）

## 1. backend（記録）

- [x] `config.ts`: `historyDir`（既定 `PROJECTS_ROOT/.unibridge-history`、`HISTORY_DIR` で上書き）
      と `historyMaxEntries`（既定200）
- [x] `history/store.ts`（新規）: エントリの型・索引の読み書き・控えのコピー・
      sha256・保持数の間引き
- [x] `jobs/worker.ts`: `switch` の**外側**で `begin` / `finish` を呼ぶ
      （既存の各caseは触らない）。失敗したジョブも記録する
- [x] `jobs/types.ts` / `routes/jobs.ts`: 表示用の `label`（任意）を受け取れるようにする
- [x] `routes/history.ts`（新規）: `GET /api/history`、`GET /api/history/:id/snapshot`
- [x] `index.ts` にルートを登録

## 2. frontend（表示）

- [x] `lib/types.ts` / `lib/api.ts`: 型とAPI
- [x] `context/HistoryContext.tsx`（新規）: 操作の成功後に取り直すための版数
- [x] `components/HistoryPanel.tsx`（新規）: 1行=1ジョブ、展開で詳細、
      控えなし／変更なし／連鎖の切れ目を明示
- [x] `DockviewShell.tsx`: `MANAGE_PANELS` と `EDITOR_PANELS` の両方に追加
- [x] `HierarchyPanel.tsx`: 編集・追加・削除の成功後に `bumpHistory()`、
      ジョブ投入時に `label` を渡す

## 3. 検証（`plan.md` 4章、gco実機）

- [x] H1 値の編集（シーン）
- [x] H2 値の編集（Prefab）
- [x] H3 Prefabの追加
- [x] H4 GameObjectの削除
- [x] H5 失敗したジョブ（`changed: false`）
- [x] H6 控えたファイルで実際に元に戻せる（sha256一致）
- [x] H7 控えの連鎖が切れる（`chainBroken: true`）
- [x] H8 `scenePath` が無い操作（控えなし・別のファイルを控えない）
- [x] H9 保持数の上限（古い控えのファイルも消える）
- [x] H10 履歴パネルが初期表示の視界に入っているか（スクリーンショット。
      **ここでパネル追加が初期表示のタブを奪う不具合を発見・修正**）
- [x] H11 操作の直後に履歴が更新される（実ブラウザ）
- [x] H12 控えのコピーがジョブに足す時間
- [x] H13 控えからの復元（検証で書き換えたアセット、sha256一致）

## 4. 仕上げ

- [x] `tsc --noEmit`（backend / frontend）、`eslint .`
- [x] `findings.md`
- [x] Vault `Human/Projects/Unibridge.md` に結果を追記
- [x] コミット（ワーキングツリーをクリーンに）

## 5. 検証中に足したもの

- [x] `DockviewShell.buildLayout`: 並びの先頭をアクティブにする（`activateFirst`）。
      dockviewは最後に追加したパネルをアクティブにするため、履歴パネルを足した
      だけで `/project/[id]` の初期表示がプレビューから履歴に変わってしまっていた
