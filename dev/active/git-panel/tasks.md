# Tasks — S7 Gitパネルの底上げ

決定は `context.md` 3章、進め方は `plan.md`、結果は `findings.md`。

## 1. backend
- [x] `git/unity-gitignore.ts`: 雛形（実機のVCC製プロジェクトのもの＋`mono_crash.*`）
- [x] `git/local.ts`: `localInit()` / `gitRootInfo()` / `hasGitignore()`
- [x] `routes/git.ts`: `POST /local/init`、`status` に `projectOpen` / `hasGitignore` / `root`
- [x] curlで往復（無い所でinit → 2回目は409 → `.gitignore` があると "kept"）

## 2. frontend
- [x] `lib/types.ts` / `lib/api.ts`: `initGitRepo()` と型
- [x] `lib/rangeSelect.ts`: 範囲選択の計算（2か所で使う）
- [x] `GitPanel.tsx`: 全選択（中間状態つき）／Shift+クリック／`git init` の導線
- [x] `VpmCatalog.tsx`: Shift+クリック（選べない行は飛ばす）
- [x] `ui.module.css`: 全選択の行（新しい配色は足さない）

## 3. 検証（gco実機・実ブラウザ）
- [x] V1 全選択 → 「選択した◯件をコミット」の数が一致する
- [x] V2 一部だけ選んだ時に全選択が中間状態になる
- [x] V3 **Shift+クリックで範囲が選べる**（`onChange` からは読めないことを
      実ブラウザで測って、`onClick` で覚える形に変えた）
- [x] V4 Shift+クリックで**外す**方向も範囲になる
- [x] V5 `git init` の実走（`gco-testproj`。**戻せる状態にしてから**）
- [x] V6 `.gitignore` が作られ、`Library/` などが一覧に出ない
- [x] V7 `.gitignore` がすでにある時は**触らない**（中身のハッシュで確認）
- [x] V8 init直後にコミットが無い（`git log` が空。Q20）
- [x] V9 init後にパネルが通常表示に切り替わる／プロジェクト一覧の印も変わる
- [x] V10 「追加」一覧のShift+クリック（選べない行を飛ばす）
- [x] V11 403x655
- [x] V12 コンソールにエラー・hydration警告なし
- [x] V13 `tsc --noEmit`（backend / frontend）、frontendの `eslint`

## 4. 仕上げ
- [x] README
- [x] `findings.md`
- [x] 親（`usage-feedback-2026-08`）に済みを書く
- [x] 検証で触ったものを戻す（`gco-testproj`）
- [x] コミット（ワーキングツリーをクリーンに）

### 実測して初めて出た不具合（その場で直した）
- [x] init直後のブランチが「unknown」だった（コミットが無いと `rev-parse HEAD` が失敗する）
- [x] Shift+クリックが1行しか変えなかった（起点を更新関数の中で読んでいた）
- [x] Shiftは `onChange` からは読めなかった（React 19 の onChange は native の `input`）
- [x] `git init` してもプロジェクトのカードが「git無し」のままだった
- [x] プロジェクト未選択が「Gitリポジトリではありません」と出ていた
      （そのまま押せないボタンを出すところだった）
