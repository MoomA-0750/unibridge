# Findings — S7 Gitパネルの底上げ（実測）

作業機: linux-host / 2026-08-12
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

`sample-avatar-testproj`（変更234件）で:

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
| 現在のプロジェクト | 開始時は `sample-avatar-testproj` | 戻した |
| `sample-avatar-testproj` | — | 変更234件のまま（触っていない） |

## 6. 実測できていないこと

- ~~**プロジェクトの外側にリポジトリがある状態**~~ → **7章で実測した**（2026-08-12、追試）
- **`git init` の失敗**（権限が無いなど）。エラーはそのまま画面に出る作りだが、
  その状況は作っていない
- Windows での `git init`（Linuxでのみ確認）

---

## 7. 追試: プロジェクトの外側にリポジトリがある状態（実測）

6章で「作るのが高くつく」として飛ばしていた分。**実機の環境には一切触らずに**
測れる形を用意した。

### 7-1. 測り方（実機のプロジェクトを1つも巻き込まない）

`PROJECTS_ROOT` は環境変数で差し替えられるので、**使い捨てのbackendを別ポートで
立てる**ことで、丸ごと隔離できる:

```
scratchpad/outside/            ← ここをリポジトリにし、PROJECTS_ROOT にもする
  .git/
  docs/outside-note.txt        ← プロジェクトの外にあるファイル
  proj/                        ← Unityプロジェクト（.git を持たない）
    Assets/ ProjectSettings/
  flat/                        ← 比較用（自分が .git を持つ ＝ 普通の状態）
```

```
PORT=3002 PROJECTS_ROOT=…/outside UNIBRIDGE_CONFIG_DIR=…/cfg REDIS_PORT=6399 tsx src/index.ts
```

- `UNIBRIDGE_CONFIG_DIR` を分けたので、実機の `~/.unibridge/state.json` は無傷
- `REDIS_PORT` をわざと空きポートにして、**実機のジョブキューを横取りしない**
  ようにした（キュー名は `unity-jobs` で共通なので、繋がると持っていってしまう）
- `git status -u` が舐めるのはこの使い捨てディレクトリだけなので一瞬で終わる。
  6章で懸念していたコストはこれで消える
- 画面は `packages/frontend` の使い捨てコピーを3006番で動かし、3002へ中継した
  （検証後に削除）

### 7-2. 結果（backend）

```json
{"projectOpen":true,"isRepo":true,"branch":"master",
 "root":"…/scratchpad/outside","rootOutsideProject":true,
 "files":[{"path":"docs/outside-note.txt"},{"path":"proj/Assets/readme.txt"}, …]}
```

`flat`（自分がリポジトリのルート）に切り替えると `rootOutsideProject: false`。

### 7-3. 結果（画面・1316x903）

注意書きがそのまま出た:

> このプロジェクト自身にはリポジトリがありません。外側の `…/scratchpad/outside`
> を見ているので、下の一覧にはプロジェクトの外のファイルも入ります。

**一覧の1行目が実際に `docs/outside-note.txt`**（プロジェクトの外）で、
注意書きの言っていることが画面と一致している。Shift+クリックの範囲選択も
この状態で効き、「5件中 3件を選択」まで確認した。

プロジェクトのカードは「git無し」のまま（プロジェクト自身に `.git` が無いので
正しい）。**カードの印とGitパネルの食い違いを説明しているのがこの注意書き**にあたる。

## 8. 追試で初めて出た不具合（その場で直した）

### 8-1. 外側のリポジトリだと、選んでもコミットできなかった（実装ミス）

`git status --porcelain` が返すパスは**リポジトリのルートからの相対**。
一方 `git add` は cwd（＝プロジェクト）で動く。同じものだと思っていた:

```
cwd=…/outside/proj で git add -- proj/Assets/readme.txt
  → warning: could not open directory 'proj/proj/Assets/'
  → fatal: pathspec 'proj/Assets/readme.txt' did not match any files
```

つまり、注意書きを出して「選べます」という顔をしておきながら、
**押すと必ず失敗する**状態だった。`:(top,literal)` を付けて直した
（`fromRepoRoot()`）。直した後、画面から3件を選んでコミットが通っている:

```
b5c1928 外側リポジトリからのコミット
  docs/outside-note.txt / proj/Assets/Editor/UnibridgeTools.cs / proj/Assets/readme.txt
```

`literal` の方も効く。**チェックを入れていないファイルまでステージされる**のを防ぐ:

```
git add -- 'Assets/star*.txt'                  → star*.txt と starA.txt の両方
git add -- ':(top,literal)Assets/star*.txt'    → 選んだ1件だけ
```

（`Assets/Item [1].prefab` の方は、マジック無しでも一致した。gitは
リテラル一致も見るため。角かっこは大丈夫で、`*` は駄目、という実測）

`git diff` にも同じずれがある。こちらは**エラーにならず空を返す**ので
気づけない分たちが悪い。同じ関数を通した。

### 8-2. 画面が低いと、一覧が高さ0まで潰れて1件も選べなかった

403x476（403x655のウィンドウ）で、「2件中 0件を選択」と出ているのに
**行が1つも見えなかった**。実測:

```
ul.fileList → height 0px / 子要素は2件ある
```

`.fileList` は `overflow-y: auto` を持つため `min-height: auto` が0に解決され、
縦に積まれた兄弟（コミット欄・ブランチ一覧）に押されていくらでも縮む。
S7の検証では「全選択の行が収まること」しか見ておらず、**その下を見ていなかった**。

一覧に下限（`min-height: 88px` ＝ 2行）を与え、収まらない分はGitパネルごと
縦スクロールさせた（`.gitPanel { overflow-y: auto }`）。直した後:

```
ul.fileList → height 88px / 行が2つとも描画されている / パネルはスクロール可
```

1316x903 の実機（変更234件）でも、一覧が今までどおり内側でスクロールし、
コミット欄とブランチ一覧が下に並ぶことを確認した（見た目の変化なし）。

## 9. 追試で触ったもの（控えと復帰）

| 対象 | 最終状態 |
|---|---|
| 使い捨てbackend（3002）・使い捨てfrontend（3006） | 停止済み |
| `packages/frontend-verify/`（frontendの使い捨てコピー） | 削除済み |
| 実機のbackend（3001）・frontend（3000） | **触っていない**（止めていない） |
| 実機の `~/.unibridge/` | **触っていない**（使い捨て側は別ディレクトリ） |
| 現在のプロジェクト | `sample-avatar-testproj` のまま（変更234件も手つかず） |

## 10. 追試で残った疑問 → **決着（2026-08-13）**

外側のリポジトリを見ている時に「このプロジェクト自身にリポジトリを作る」導線を
出すか。**外側がこのプロジェクトをどう扱っているかで3つに分かれる**ことが
実測で分かったので、その3つで出し分けることにした（11章）。

## 11. 入れ子のリポジトリで実際に起きること（実測。git 2.53.0、2026-08-13）

使い捨てのリポジトリで3通り作って測った。**「入れ子」と一言で言っても、
外側がそのプロジェクトのファイルを追跡しているかどうかで起きることが別物**。

### A. 外側がすでに追跡している → **作らせない**

```
proj/ の中で git init  → 外側の git status は「何も変わっていない」
proj/Assets/a.txt を編集 → 外側にも  M proj/Assets/a.txt  と出る
外側で git add -A       → 普通のファイル（mode 100644）としてステージされる
```

**gitlinkにならず、警告も一切出ない。** 内側と外側が同じファイルを二重に
管理し続ける。さらに**内側の `.gitignore` は外側に効かない**（実測: 内側で
`Library/` を無視させても、外側は `proj/Library/big.bin` を追跡したままで
変更のたびに出続けた）。S7で `.gitignore` を用意した意味が外側からは消える。

### B. 外側が無視する設定になっている（外側の `.gitignore` に入っている） → **作れる。影響なし**

作っても外側には何も出ない。いちばん素直な状態。

### C. 追跡も無視もされていない → **作れるが、外側に影響が出る**

```
外側の status が  ?? proj/  の1行に畳まれる
外側で git add proj → warning: adding embedded git repository: proj
                      index に 160000（gitlink）。.gitmodules は無い
                      → 外側をcloneした人には中身の無いディレクトリが届く
```

さらに、**unibridgeの `git init` は最初のコミットを作らない**（Q20）ため、
そのままだと外側で:

```
git add -A
  → error: 'proj/' does not have a commit checked out
  → fatal: adding files failed
```

**外側の `git add -A` が丸ごと失敗する。** 実測では proj と無関係な
`docs/note.txt` も含めて何一つステージされなかった。

### 判定に使うもの（どちらもプロジェクトをcwdにして実行）

| 判定 | コマンド | 実測 |
|---|---|---|
| 外側が追跡しているか | `git ls-files -z` | **cwdの下だけ**をcwdからの相対で返す。空でなければ追跡されている |
| 外側が無視しているか | `git check-ignore -q .` | 無視されていれば終了コード0、そうでなければ1 |

### 画面の出し分け（実機で確認）

| 状態 | 画面 |
|---|---|
| A | ボタンを出さず、**なぜ作れないか**を書く（二重管理・`.gitignore` が効かない） |
| B | ボタン＋「外側には影響しません」 |
| C | ボタン＋「外側から見ると中身の無い入れ物になる」「最初のコミットまで外側の `git add -A` が失敗する」 |

**backend側にも同じ歯止めを入れた**（Aで `POST /local/init` を叩くと409）。
画面だけの歯止めにすると、直接叩かれた時に静かに二重管理が始まる。
