# Findings — S7 Gitパネルの底上げ（実測）

作業機: gco / 2026-08-12
決定は `context.md` 3章、進め方は `plan.md`。

---

## 1. `git init` の実走（`gco-testproj`）

`.git` も `.gitignore` も無いUnityプロジェクトで、画面のボタンから実行:

```
Gitリポジトリを作りました（ブランチ: main）。.gitignore も作りました。
最初のコミットはまだありません。
```

そのまま「すべて選択」→「選択した34件をコミット」まで通した結果:

```
6c07e77 最初のコミット
git ls-files | wc -l              → 34
git ls-files | grep -E '^(Library|Logs|UserSettings)/'  → 0件
git status --short                → 空
```

**`.gitignore` が効いている。** これが無ければ `Library/` だけで数万ファイルが
「未追跡」で並ぶ。34件という数字がそのまま雛形の効き目。

### 最初のコミットを作らないこと（Q20）

init直後の `git log` は
`fatal: your current branch 'main' does not have any commits yet`。
一覧には34件が全部「未追跡」で並ぶので、そこから選んでコミットできる。

### `.gitignore` があるときは触らない（Q22）

手で書いた `.gitignore` を置いてから init:

```
before sha256 = 1808c8dda50128ac991816ba02341c53a463a27899252ebfabbb3ed6376332ec
after  sha256 = 1808c8dda50128ac991816ba02341c53a463a27899252ebfabbb3ed6376332ec  ← 同じ
応答: {"branch":"main","gitignore":"kept"}
```

画面の文面も「.gitignore はすでにあったので触っていません。」に変わる。

### ブランチ名（Q23）

```
init.defaultBranch 未設定        → {"branch":"main"}
init.defaultBranch = trunk       → {"branch":"trunk"}
```

（`git config --global` を一時的に設定して確認し、`--unset` で戻した）

### 2回目は409

```
{"error":"/home/.../gco-testproj はすでにGit管理下です"} [409]
```

## 2. 実測して初めて出た不具合（その場で直した）

### 2-1. init直後のブランチが「unknown」だった

`currentBranch()` は `git rev-parse --abbrev-ref HEAD` だけを見ていた。
**コミットが1つも無いリポジトリではこれが失敗する**（`git init` の直後がこれ）。
catchが `"unknown"` を返すので、パネルに「ブランチ: unknown」と出た。

ブランチが無いのではなく、まだ指す先が無いだけ。`symbolic-ref --short HEAD` を
フォールバックに足して「ブランチ: main」と出るようにした。

### 2-2. Shift+クリックが1行しか変えなかった（本命の実装ミス）

```ts
setSelected((prev) =>
  applyRangeSelection(prev, keys, withShift ? anchor.current : null, path, checked));
anchor.current = path;          // ← 更新関数より先に走る
```

**更新関数は後から呼ばれる。** その時には `anchor.current` が今押した行に
書き換わっているので、起点＝終点になり、範囲がいつも1行だった。
起点を `setSelected` の**前**に読むようにして直した。

### 2-3. Shiftは `onChange` からは読めない（設計をやり直した）

最初「Reactのチェックボックスの `onChange` は native の `click` から作られる」
という前提で `e.nativeEvent.shiftKey` を読んでいた。**実ブラウザで測ったら
そうではなかった**（キャプチャで並べた実測）:

```
click  shiftKey=true   PointerEvent
input  shiftKey=null   Event      ← React 19 の onChange はこれ
change shiftKey=null   Event
```

`onClick` で覚えて `onChange` で読む形に変えた（`click` は仕様上 `input`/`change`
より先に完了する）。キーボード（Space）でも `click` は飛ぶので、Shift無しとして扱われる。

### 2-4. `git init` してもプロジェクトのカードは「git無し」のままだった

一覧はマウント時に読んだきりで、`hasGit` は `.git` の有無から作っている。
`lib/events.ts` に `PROJECTS_CHANGED` を足し、init後に流すようにした
（リポジトリ・パッケージで同じ形を2回踏んでいる）。直した後は、押した直後に
カードの印が「git無し」→「git」に変わることを画面で確認した。

### 2-5. プロジェクト未選択が「Gitリポジトリではありません」と出ていた

`isGitRepo()` は中で `requireCurrentProjectPath()` が投げるのを握り潰すので、
**何も選んでいない時も `isRepo: false`** になっていた。今までは文面が
少しずれるだけだったが、そこに「Gitリポジトリを作る」を置くと
**押しても作れないボタン**になる。`projectOpen` を分けて返すようにした。

## 3. 全選択とShift+クリック（実測・234件のリポジトリ）

`plum-avatar-testproj`（変更234件）で:

| 操作 | 結果 |
|---|---|
| 「すべて選択」 | `234件中 234件を選択` / ボタン「選択した234件をコミット」 / 行のチェック234個 |
| もう一度押す | 0件（全解除） |
| 2行目を押す → 8行目をShift+クリック | **連続する7件**が選択（間の5行も入った） |
| 途中の行を押して外す → 下の行をShift+クリック | その範囲が**まとめて外れる**（3件残った） |
| 一部だけ選択中 | 全選択のチェックが `indeterminate: true` |

数はヘッダ・ボタン・実際のチェック数の3つを突き合わせて確認した。

### 選べない行は飛ばす（Q24）

パッケージの「追加」で「hai」で絞ると、途中に**プレリリースしか無いもの**が入る。
その上下をShift+クリックした結果:

```
選ばれた: Convert ComboGesture to FaceEmo / Denormalized Avatar Exporter /
          LetMeSee / Lightbox Viewer          （4件）
飛ばした: External Expressions Menu           （チェックされないまま）
```

## 4. 画面（実ブラウザ）

- 1008x777（ウィンドウ1316x903）: 全選択・範囲選択・init・コミットまで
- 403x532（ウィンドウ403x655）: 全選択の行が収まる（左「すべて選択」／右「234件中0件を選択」）。
  initの案内も折り返して収まり、ボタンを押せる
- コンソールにエラー・hydration警告なし（ブラウザ拡張のログのみ）
- `tsc --noEmit`（backend / frontend）、frontendの `eslint` すべて通る

## 5. 検証で触ったもの（控えと復帰）

| 対象 | 控え | 最終状態 |
|---|---|---|
| `gco-testproj` | 検証前の `ls -a` をscratchpadに保存 | `.git` と `.gitignore` を削除。`diff` で検証前と一致を確認 |
| `git config --global init.defaultBranch` | 元は**未設定** | `--unset` 済み（`--get` が空） |
| 現在のプロジェクト | 開始時は `plum-avatar-testproj` | 戻した |
| `plum-avatar-testproj` | — | 変更234件のまま（触っていない） |

## 6. 実測できていないこと

- **プロジェクトの外側にリポジトリがある状態**（`rootOutsideProject` の警告）。
  作るにはプロジェクトの置き場そのものをリポジトリにする必要があり、
  `git status -u` が全プロジェクトを舐めることになるのでやめた。
  代わりに、仕組みだけ手元の入れ子ディレクトリで確認した:
  `rev-parse --is-inside-work-tree` は入れ子の中でも `true`、
  `--show-toplevel` は外側を返す（＝比較すれば検出できる）
- **`git init` の失敗**（権限が無いなど）。エラーはそのまま画面に出る作りだが、
  その状況は作っていない
- Windows での `git init`（Linuxでのみ確認）
