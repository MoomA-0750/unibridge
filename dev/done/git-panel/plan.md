# Plan — S7 Gitパネルの底上げ

決定は `context.md` 3章、手順は `tasks.md`、実測は `findings.md`。

---

## 1. 形

```
Gitパネル（リポジトリがある時）
  ブランチ: main / リモート: origin           [Pull] [Push]
  [✓] すべて選択            12件中 3件を選択     ← 追加（Q19）
  [ ] Assets/foo.prefab                  変更
  [ ] Assets/bar.mat                     未追跡   ← Shift+クリックで範囲選択（Q24）
  ...
  [コミットメッセージ]  [選択した3件をコミット]

Gitパネル（リポジトリでない時）
  このプロジェクトはGit管理下にありません。
  [Gitリポジトリを作る]
  git init を実行し、Unity/VRChat向けの .gitignore を作ります。
  最初のコミットは作りません。
  （.gitignore がすでにある時は「そのまま使います」と書き換える）
```

## 2. backend

```
POST /api/git/local/init  →  { branch, gitignore: "created" | "kept" }
GET  /api/git/local/status →  isRepo=false の時に hasGitignore を足す
                              root（リポジトリのルート）も足す
```

- `git/unity-gitignore.ts`: 雛形の文字列（Q21）
- `local.ts` に `localInit()` / `gitRoot()` / `hasGitignore()`
- **`.gitignore` は無い時だけ書く**（Q22）。`fs.existsSync` で分岐し、
  どちらだったかを返す

## 3. frontend

- `lib/rangeSelect.ts`: 範囲選択の計算だけを関数に出す（2か所で使う）
- `GitPanel.tsx`: 全選択の行 / Shift+クリック / 「Gitリポジトリを作る」
- `VpmCatalog.tsx`: Shift+クリック（選べない行は飛ばす）
- `lib/api.ts` / `lib/types.ts`: `initGitRepo()` と型

### Shift+クリックの取り方

React の `onChange` は、チェックボックスでは**native の `click` イベント**を
包んでいる。`e.nativeEvent` から `shiftKey` を読める。
`onMouseDown` で別に覚える形にすると、キーボード（Space）での操作と
食い違うのでやらない。**実ブラウザで実際に効くことを確かめる**（V3）。

アンカー（範囲の起点）は**押すたびに更新する**。GitHubやメーラーと同じで、
「最後に押した行」から次のShift+クリックまでが範囲になる。

## 4. 進める順番

1. backend（`git init` ＋ `.gitignore`）。**空のUnityプロジェクトで実走**
2. 全選択（Q19）
3. Shift+クリック（Q24。まずGitパネル、同じ関数をVpmCatalogへ）
4. 実ブラウザで検証 → README → コミット

## 5. 気をつけること（このリポジトリで踏んだもの）

- 実走の前に**戻せるようにする**（`gco-testproj` に `.git` を作るので、
  検証後は `rm -rf .git` と `.gitignore` の削除で戻す。sha256だけでは戻せない）
- 「作りました」は backend の応答を見てから出す
- 新しい色は足さない。既存の `gitFileLabel` / `fileRow` に寄せる
- 一覧が読み直されると選択は詰め直される。**全選択の直後に読み直しが走っても
  数が合う**ようにする（表示している行から数える）
