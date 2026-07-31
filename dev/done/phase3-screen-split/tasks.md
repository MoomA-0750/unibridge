# Tasks

管理画面とUnity画面を分け、`/project/[id]` のルーティングと常駐ステータス表示を入れる。

## 1. backend

- [x] `PUT /current` から直前タスクの無条件自動キャプチャを外す
- [x] `unity/daemon.ts` に `getDaemonStatus()`（`stopped`/`starting`/`running`）
- [x] `GET /api/unity/status`
- [x] `POST /api/projects/current/open`（screenshotジョブを積むだけ・ブロックしない）
- [x] `POST /api/projects/current/close`（`killUnity()`）

## 2. frontend — レイアウトの共通化

- [x] `DockviewShell` を `panels` / `primaryId` を受け取る形に変更
- [x] パネル定義を管理用とUnity用の2つに分ける

## 3. frontend — ルーティング

- [x] `app/project/[id]/page.tsx`（server component、`await params`）
- [x] `app/project/[id]/ProjectWorkspace.tsx`（client、context類はここへ）
- [x] `app/page.tsx` を管理画面に絞る（`AutoPreviewProvider` はUnity画面へ移す）
- [x] `ProjectPanel` に「Unityで開く」
- [x] Unity画面に「プロジェクト一覧へ戻る」（`<Link href="/">`）
- [x] `/project/[id]` マウント時に `PUT /current` で選択状態を合わせる
- [x] 常駐が動いていなければ `POST /current/open`（動いていれば撮り直さない）

## 4. frontend — ヘッダと常駐ステータス

- [x] `AppHeader`（2画面共通）
- [x] `UnityStatus`（5秒ポーリング、非表示タブでは止める、復帰時に即取得）

## 5. 検証（実機ブラウザ / `/chrome`）

- [x] `/` でプロジェクトを選んでもUnityが起動しない
- [x] 「Unityで開く」で遷移し、常駐が起きてプレビューが出る
- [x] 戻るボタンで `/` に戻れる
- [x] `/project/[id]` を直接リロードしても復元される。常駐が生きていれば撮り直さない
- [x] ステータスが 停止中 → 起動中 → 常駐中 と変わる。落ちたら 停止中 に戻る
- [x] タブ非表示中はポーリングが止まる
- [x] 自動再撮影とトグルの永続化が引き続き動く
- [x] スマホ幅で両画面のタイリングが破綻しない
      → ブラウザの幅を変えられない環境だったため、`MOBILE_BREAKPOINT`を一時的に
      400へ下げてPC幅を確認し、800へ戻した。両画面とも両方の幅を目視確認済み

## 5.5 追加でやったこと

- [x] Unity画面に「Unityを閉じる」（`POST /current/close` の導線。未使用のAPIを残さない）
- [x] Unity画面はPC幅でHierarchyを左に固定（実機を見て決めた。当初は全部タブの予定）

## 6. 仕上げ

- [x] eslint / tsc
- [x] READMEを2画面構成に合わせて更新（直前タスクで書いた先読み起動の記述を直す）
- [x] `findings.md`
- [x] Vaultに反映（複数タブ同時オープンが別タスクである旨も残す）
- [x] 常駐Unityの残存が無いことを確認
- [x] `dev/active/` → `dev/done/`
