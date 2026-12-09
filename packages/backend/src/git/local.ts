import { execFile } from "child_process";
import { remoteEnv } from "./accounts.js";
import { pushWithProgress } from "./publish.js";
import { CodedError } from "../api-errors.js";
import fs from "fs";
import path from "path";
import { promisify } from "util";
import { requireCurrentProjectPath } from "../projects/manager.js";
import { UNITY_GITIGNORE } from "./unity-gitignore.js";

const execFileAsync = promisify(execFile);

// ---------------------------------------------------------------------------
// ローカル git CLI ラッパー
// すべての操作は config.unityProjectPath を cwd として実行する
// ---------------------------------------------------------------------------

/** git コマンドを実行して stdout を返す */
async function git(...args: string[]): Promise<string> {
  // core.quotepath=false: 日本語などの非ASCII文字をオクタルエスケープしない
  const { stdout } = await execFileAsync(
    "git",
    ["-c", "core.quotepath=false", ...args],
    {
      cwd: requireCurrentProjectPath(),
      maxBuffer: 10 * 1024 * 1024,
    }
  );
  return stdout.trimEnd();
}

// ---------------------------------------------------------------------------
// 型定義
// ---------------------------------------------------------------------------

export type FileStatus =
  | "modified"    // M
  | "added"       // A
  | "deleted"     // D
  | "renamed"     // R
  | "untracked"   // ?
  | "staged"      // index のみ変更
  | "conflict"    // U / AA / DD
  | "other";

export type ChangedFile = {
  path: string;
  /** 元のパス（リネーム時のみ） */
  originalPath?: string;
  status: FileStatus;
  /** index (staged) 側の変化 */
  staged: boolean;
  /** worktree 側の変化 */
  unstaged: boolean;
};

export type CommitInfo = {
  hash: string;
  shortHash: string;
  subject: string;
  author: string;
  email: string;
  date: string;   // ISO 8601
};

export type BranchInfo = {
  name: string;
  current: boolean;
  remote: boolean;
  upstream?: string;
};

export type DiffStat = {
  path: string;
  insertions: number;
  deletions: number;
};

// ---------------------------------------------------------------------------
// 実装
// ---------------------------------------------------------------------------

/**
 * 現在のプロジェクトがgit管理下か。
 *
 * Gitでないプロジェクトを開くと `git status` が失敗し、そのまま500になって
 * 「backend側で処理に失敗しました」と出ていた。**壊れているのではなく
 * Gitリポジトリでないだけ**なので、状態として返して画面で書き分ける。
 */
export async function isGitRepo(): Promise<boolean> {
  try {
    return (await git("rev-parse", "--is-inside-work-tree")) === "true";
  } catch (e) {
    // ★リポジトリなのに「Gitリポジトリではない」と出ていた（2026-11-18、tofu の全プロジェクト）。
    //   git が動かなかった理由を握りつぶしていて分からなかった。「リポジトリでない」以外の失敗は残す
    const msg = e instanceof Error ? e.message : String(e);
    if (!/not a git repository/i.test(msg)) console.warn(`[git] rev-parse に失敗しました: ${msg.slice(0, 500)}`);
    return false;
  }
}

/**
 * リポジトリのルート（作業ツリーの最上位）。git管理下でなければ null。
 *
 * `isGitRepo()` は**プロジェクトの外側にあるリポジトリでも true** になる
 * （プロジェクト自身に `.git` が無くても、親がリポジトリなら true）。
 * その場合パネルはプロジェクトと関係の無いファイルまで並べるので、
 * どこのリポジトリを見ているのかを画面から読めるようにする。
 */
export async function gitRootInfo(): Promise<{
  root: string | null;
  /** リポジトリのルートがプロジェクトの外にある */
  outsideProject: boolean;
}> {
  let root: string;
  try {
    root = await git("rev-parse", "--show-toplevel");
  } catch {
    return { root: null, outsideProject: false };
  }

  // `--show-toplevel` はシンボリックリンクを解決した形で返る。
  // 設定に入っているプロジェクトパスは解決されていないことがあるので揃える
  const resolve = (p: string) => {
    try {
      return fs.realpathSync(p);
    } catch {
      return p;
    }
  };
  return {
    root,
    outsideProject: resolve(root) !== resolve(requireCurrentProjectPath()),
  };
}

/**
 * `git status --porcelain` が返したパスを、そのままpathspecとして渡せる形にする。
 *
 * **porcelainのパスはリポジトリのルートからの相対**で、cwd（＝プロジェクト）
 * からの相対ではない。プロジェクト自身がリポジトリのルートなら同じものだが、
 * 外側のリポジトリを見ている時はずれる。実測（`findings.md` 7章）:
 *
 * ```
 * cwd=<root>/proj で git add -- proj/Assets/readme.txt
 *   → fatal: pathspec 'proj/Assets/readme.txt' did not match any files
 * ```
 *
 * `:(top,literal)` を付けるとルートからの相対として解釈される。
 * `literal` はついでにグロブを無効にする。これも実測で効く:
 *
 * ```
 * git add -- 'Assets/star*.txt'
 *   → Assets/star*.txt と Assets/starA.txt の**両方**がステージされた
 *      （チェックを入れていないファイルまで入る）
 * git add -- ':(top,literal)Assets/star*.txt'  → 選んだ1件だけ
 * ```
 */
function fromRepoRoot(p: string): string {
  return `:(top,literal)${p}`;
}

/**
 * 外側のリポジトリが、**このプロジェクトのファイルをすでに追跡しているか**。
 *
 * 「このプロジェクトにリポジトリを作る」を出してよいかの判定に使う。
 * 入れ子のリポジトリは、この一点で起きることがまるで別物になる（実測、git 2.53.0）:
 *
 * - **追跡されている**まま中で `git init` すると、外側は何事もなかったように
 *   同じファイルを追跡し続ける（gitlinkにならず、警告も出ない）。
 *   内側と外側が同じファイルを二重に管理する状態になり、しかも
 *   **内側の `.gitignore` は外側には効かない**（`Library/` を無視させても
 *   外側は追跡したままで、変更のたびに一覧に出続けた）
 * - **追跡されていない**なら、外側から見ると `?? proj/` の1行に畳まれ、
 *   `git add` した時にgitlink（mode 160000）になる。壊れた入れ子ではあるが、
 *   少なくとも二重管理にはならない
 *
 * `git ls-files` は**cwdの下だけ**を、cwdからの相対で返す（実測）。
 * ここでのcwdはプロジェクトなので、そのまま「このプロジェクトの分」になる。
 */
export async function outerRepoTracksProject(): Promise<boolean> {
  try {
    return (await git("ls-files", "-z")).length > 0;
  } catch {
    // 読めなければ「追跡されているかもしれない」側に倒す（作らせない方が安全）
    return true;
  }
}

/**
 * 外側のリポジトリが、このプロジェクトを**無視する設定になっているか**
 * （外側の `.gitignore` に入っている）。
 *
 * 追跡もされず無視もされていない場合、外側から見ると `?? proj/` の1行になり、
 * 誰かが `git add` するとgitlink（中身の入っていない入れ物）になる。
 * さらに**最初のコミットを作るまで外側の `git add -A` が丸ごと失敗する**
 * （実測: `error: 'proj/' does not have a commit checked out` → `fatal: adding files failed`）。
 * 無視されているなら、そのどちらも起きない。**画面に書く文言が変わる**ので分ける。
 *
 * `git check-ignore -q .` は無視されていれば終了コード0、そうでなければ1（実測）。
 */
export async function outerRepoIgnoresProject(): Promise<boolean> {
  try {
    await git("check-ignore", "-q", ".");
    return true;
  } catch {
    return false;
  }
}

/** プロジェクト直下に `.gitignore` があるか（作る前に画面で言うために使う） */
export function hasGitignore(): boolean {
  return fs.existsSync(path.join(requireCurrentProjectPath(), ".gitignore"));
}

/**
 * プロジェクトをGit管理下に置く（`git init` ＋ `.gitignore`）。
 *
 * - **最初のコミットは作らない**（Q20）。何を最初のコミットに含めるかは
 *   ユーザーが選ぶ。init直後は全ファイルが「未追跡」で一覧に並ぶ
 * - **`.gitignore` がすでにあれば触らない**（Q22）。上書きも追記もしない。
 *   作ったかどうかを返り値で言い分ける
 */
export async function localInit(): Promise<{
  branch: string;
  gitignore: "created" | "kept";
}> {
  const projectPath = requireCurrentProjectPath();
  if (fs.existsSync(path.join(projectPath, ".git"))) {
    throw new AlreadyGitRepoError(projectPath);
  }

  // 外側のリポジトリがこのプロジェクトを追跡しているなら作らせない。
  // **画面だけの歯止めにしない**（`outerRepoTracksProject` の実測を参照）。
  // ここで作ると二重管理になり、しかもそれが警告も出ずに静かに起きる
  if (await isGitRepo()) {
    const info = await gitRootInfo();
    if (info.outsideProject && (await outerRepoTracksProject())) {
      throw new OuterRepoTracksProjectError(info.root ?? "(unknown)");
    }
  }

  // 環境のgitの既定（多くは `master`）に任せると、gitが毎回出す長い警告ごと
  // 入ってくる。かといって `main` を強制するとユーザーの設定を無視することになる
  let branch = "main";
  try {
    const configured = (await git("config", "--get", "init.defaultBranch")).trim();
    if (configured) branch = configured;
  } catch {
    // 未設定なら `git config --get` は終了コード1。既定の main のまま
  }

  try {
    // `git init -b <branch>` は git 2.28 以降にしか無い。
    // init してから HEAD を差し替えれば版に依らない（コミットが無いので安全）
    await git("init");
    await git("symbolic-ref", "HEAD", `refs/heads/${branch}`);
  } catch (e) {
    throw new Error(`git init failed: ${e}`);
  }

  const gitignorePath = path.join(projectPath, ".gitignore");
  if (fs.existsSync(gitignorePath)) {
    return { branch, gitignore: "kept" };
  }
  fs.writeFileSync(gitignorePath, UNITY_GITIGNORE, "utf-8");
  return { branch, gitignore: "created" };
}

/** すでにGit管理下のプロジェクトに `git init` を投げた時（409にする） */
export class AlreadyGitRepoError extends CodedError {
  constructor(projectPath: string) {
    super("already_git_repo", { path: projectPath });
    this.name = "AlreadyGitRepoError";
  }
}

/**
 * 外側のリポジトリがこのプロジェクトを追跡しているのに
 * `git init` を投げた時（409にする）。
 */
export class OuterRepoTracksProjectError extends CodedError {
  constructor(root: string) {
    super("outer_repo_tracks_project", { root });
    this.name = "OuterRepoTracksProjectError";
  }
}

/** git status --porcelain=v1 をパースして変更ファイル一覧を返す */
export async function localStatus(): Promise<ChangedFile[]> {
  let out: string;
  try {
    out = await git("status", "--porcelain=v1", "-u");
  } catch (e) {
    throw new Error(`git status failed: ${e}`);
  }

  if (!out) return [];

  return out.split("\n").map((line): ChangedFile => {
    const xy = line.slice(0, 2);        // "XY" (index, worktree)
    const rest = line.slice(3);

    const x = xy[0]; // index  状態
    const y = xy[1]; // worktree 状態

    let status: FileStatus;
    if (xy === "??") status = "untracked";
    else if (x === "U" || y === "U" || xy === "AA" || xy === "DD") status = "conflict";
    else if (x === "R" || y === "R") status = "renamed";
    else if (x === "A") status = "added";
    else if (x === "D" || y === "D") status = "deleted";
    else if (x === "M" || y === "M") status = "modified";
    else status = "other";

    // リネームの場合は "new -> old" 形式
    const [rawPath, rawOriginalPath] = rest.includes(" -> ")
      ? rest.split(" -> ").reverse()
      : [rest, undefined];

    // git が稀に残す先頭・末尾クォートを除去
    const unquote = (s: string) => s.trim().replace(/^"|"$/g, "");

    return {
      path: unquote(rawPath),
      originalPath: rawOriginalPath ? unquote(rawOriginalPath) : undefined,
      status,
      staged: x !== " " && x !== "?",
      unstaged: y !== " " && y !== "?",
    };
  });
}

/** git log でコミット履歴を返す */
export async function localLog(limit = 30): Promise<CommitInfo[]> {
  const fmt = "%H%x1f%h%x1f%s%x1f%an%x1f%ae%x1f%aI";
  let out: string;
  try {
    out = await git("log", `--max-count=${limit}`, `--format=${fmt}`);
  } catch (e) {
    throw new Error(`git log failed: ${e}`);
  }

  if (!out) return [];

  return out.split("\n").map((line) => {
    const [hash, shortHash, subject, author, email, date] = line.split("\x1f");
    return { hash, shortHash, subject, author, email, date };
  });
}

/** ローカルブランチ一覧（現在のブランチ・upstream 含む） */
export async function localBranches(): Promise<BranchInfo[]> {
  let out: string;
  try {
    // %(refname:short) は既に "remotes/" を剥がした形（例: "origin/master"）を
    // 返すため、そこから isRemote を判定しようとすると常にfalseになるバグが
    // あった（Phase 0で発見）。フルの%(refname)（例: "refs/remotes/origin/master"）
    // から判定し、表示名は別途剥がす
    out = await git(
      "branch",
      "--list",
      "--all",
      "--format=%(HEAD)|%(refname)|%(upstream:short)"
    );
  } catch (e) {
    throw new Error(`git branch failed: ${e}`);
  }

  if (!out) return [];

  return out.split("\n")
    .filter(Boolean)
    .map((line): BranchInfo => {
      const [head, refname, upstream] = line.split("|");
      const isRemote = refname.startsWith("refs/remotes/");
      const name = refname.replace(/^refs\/(heads|remotes)\//, "");
      return {
        name,
        current: head === "*",
        remote: isRemote,
        upstream: upstream || undefined,
      };
    })
    // origin/HEAD -> origin/master のようなシンボリック参照は表示上ノイズなので除外
    .filter((b) => !b.name.endsWith("/HEAD"));
}

/**
 * git に渡すブランチ・リモートの名前を確かめる。
 * ★ 2026-11-15: `-` で始まる名前がオプションとして読まれた（`--upload-pack=…` を pull に渡せた）。
 *   `checkout .` は全部の変更を捨てた。先頭の `-`・空白・制御文字・`..` などを断る
 */
export function isValidRefName(name: string): boolean {
  return !(
    !name ||
    name.length > 250 ||
    name.startsWith("-") ||
    /[\s\x00-\x1f\x7f~^:?*\[\\]/.test(name) ||
    name.includes("..") ||
    name.includes("@{") ||
    name === "." ||
    name.endsWith(".lock") ||
    name.endsWith("/") ||
    name.endsWith(".")
  );
}

export function assertRefName(name: string, what: "branch" | "remote" = "branch"): void {
  if (!isValidRefName(name)) throw new Error(`Invalid ${what} name: ${JSON.stringify(name)}`);
}

/** ブランチをチェックアウト（存在しなければ -b で作成） */
export async function localCheckout(branch: string, create = false): Promise<void> {
  assertRefName(branch);
  try {
    if (create) {
      await git("switch", "-c", branch);
    } else {
      // switch はブランチだけを取る（checkout のようにパスとして読まれない）
      await git("switch", branch);
    }
  } catch (e) {
    throw new Error(`git checkout failed: ${e}`);
  }
}

/** 指定ファイル（または全体）の diff を返す */
export async function localDiff(opts: {
  filePath?: string;
  staged?: boolean;
  context?: number;
}): Promise<string> {
  const args = ["diff", `--unified=${opts.context ?? 3}`];
  if (opts.staged) args.push("--staged");
  // 一覧から渡ってくるパスは status のもの（＝ルートからの相対）なので揃える。
  // diffは無関係なパスでもエラーにならず**空を返す**ので、ずれても気づけない
  if (opts.filePath) args.push("--", fromRepoRoot(opts.filePath));

  try {
    return await git(...args);
  } catch (e) {
    throw new Error(`git diff failed: ${e}`);
  }
}

/** diff --stat を返す（変更ファイルと行数） */
export async function localDiffStat(staged = false): Promise<DiffStat[]> {
  const args = ["diff", "--numstat"];
  if (staged) args.push("--staged");

  let out: string;
  try {
    out = await git(...args);
  } catch (e) {
    throw new Error(`git diff --numstat failed: ${e}`);
  }

  if (!out) return [];

  return out.split("\n").filter(Boolean).map((line) => {
    const [ins, del, path] = line.split("\t");
    return {
      path,
      insertions: Number(ins) || 0,
      deletions: Number(del) || 0,
    };
  });
}

/** ファイルをステージ（git add） */
export async function localAdd(files: string[]): Promise<void> {
  if (files.length === 0) return;
  try {
    await git("add", "--", ...files.map(fromRepoRoot));
  } catch (e) {
    throw new Error(`git add failed: ${e}`);
  }
}

/** ステージ済みファイルのコミット */
export async function localCommit(message: string): Promise<{ hash: string }> {
  let out: string;
  try {
    out = await git("commit", "-m", message);
  } catch (e) {
    throw new Error(`git commit failed: ${e}`);
  }

  // "master abc1234" のような行から hash を抽出
  const match = out.match(/\[.+ ([0-9a-f]+)\]/);
  return { hash: match?.[1] ?? "unknown" };
}

/**
 * push。
 * branch省略時は現在のブランチを明示的に解決してから渡す。
 * upstreamが設定されていない場合`git push origin`（ブランチ省略）は
 * 「そのブランチをどこにpushするか分からない」エラーになるため
 * （Phase 0で`git pull origin`が同種の理由で失敗するのを実測済み）
 */
export async function localPush(
  remote = "origin",
  branch?: string,
  onProgress?: (p: { phase: string; percent: number | null; line: string; overall?: number }) => void,
): Promise<string> {
  assertRefName(remote, "remote");
  if (branch !== undefined) assertRefName(branch);
  const targetBranch = branch ?? (await currentBranch());
  const args = ["push", remote, targetBranch];
  try {
    // push は stderr にも出るので両方取る
    const cwd = requireCurrentProjectPath();
    // 進み具合を読むため spawn で動かす（大きいリポジトリの push は長い）
    return await pushWithProgress(cwd, await remoteEnv(cwd, remote), targetBranch, onProgress ?? (() => {}), [], remote, false);
  } catch (e: unknown) {
    const err = e as { stdout?: string; stderr?: string; message?: string };
    const msg = err.stderr ?? err.message ?? String(e);
    throw new Error(msg.startsWith("git push failed") ? msg : `git push failed: ${msg}`);
  }
}

/**
 * pull。
 * branch省略時は現在のブランチを明示的に解決してから渡す（理由はlocalPush参照。
 * Phase 0で`git pull origin`がブランチ未指定のため失敗することを実測済み）
 */
export async function localPull(remote = "origin", branch?: string): Promise<string> {
  assertRefName(remote, "remote");
  if (branch !== undefined) assertRefName(branch);
  const targetBranch = branch ?? (await currentBranch());
  const args = ["pull", remote, targetBranch];
  try {
    const cwd = requireCurrentProjectPath();
    const { stdout, stderr } = await execFileAsync("git", args, {
      cwd,
      env: await remoteEnv(cwd, remote),
    });
    return (stdout + stderr).trimEnd();
  } catch (e: unknown) {
    const err = e as { stdout?: string; stderr?: string; message?: string };
    throw new Error(`git pull failed: ${err.stderr ?? err.message ?? String(e)}`);
  }
}

/** 現在のブランチ名 */
export async function currentBranch(): Promise<string> {
  try {
    return await git("rev-parse", "--abbrev-ref", "HEAD");
  } catch {
    // コミットが1つも無いリポジトリでは `rev-parse HEAD` が失敗する
    // （`git init` の直後がこれ）。ブランチが無いのではなく、まだ指す先が
    // 無いだけなので、`symbolic-ref` から名前を取る。
    // これが無いと init 直後のパネルに「ブランチ: unknown」と出る（実測）
    try {
      return await git("symbolic-ref", "--short", "HEAD");
    } catch {
      return "unknown";
    }
  }
}

// ---------------------------------------------------------------------------
// Gitea URL パーサー
// ---------------------------------------------------------------------------

/**
 * git remote の URL から { owner, repo } を抽出する。
 *
 * 対応フォーマット:
 *   http(s)://host[:port]/owner/repo[.git]
 *   git@host:owner/repo[.git]
 *   ssh://git@host[:port]/owner/repo[.git]
 */
export function parseGiteaOwnerRepo(
  url: string
): { owner: string; repo: string } | null {
  // SSH: git@host:owner/repo.git
  const sshMatch = url.match(/^git@[^:]+:([^/]+)\/(.+?)(?:\.git)?$/);
  if (sshMatch) return { owner: sshMatch[1], repo: sshMatch[2] };

  // HTTP(S) / SSH URL: https://host/owner/repo.git
  try {
    const u = new URL(url);
    const parts = u.pathname.replace(/^\//, "").replace(/\.git$/, "").split("/");
    if (parts.length >= 2) {
      return { owner: parts[0], repo: parts[1] };
    }
  } catch {
    // URL パース失敗は無視
  }
  return null;
}

/**
 * origin の remote URL から owner/repo を返す。
 * origin が見つからない場合は最初のリモートを使う。
 */
export async function detectGiteaRepo(): Promise<{ owner: string; repo: string; remote: string; url: string } | null> {
  const remotes = await localRemotes();
  const target = remotes.find((r) => r.name === "origin") ?? remotes[0];
  if (!target) return null;

  const parsed = parseGiteaOwnerRepo(target.url);
  if (!parsed) return null;

  return { ...parsed, remote: target.name, url: target.url };
}

/** リモート一覧 */
export async function localRemotes(): Promise<{ name: string; url: string }[]> {
  let out: string;
  try {
    out = await git("remote", "-v");
  } catch {
    return [];
  }

  const seen = new Set<string>();
  const result: { name: string; url: string }[] = [];

  for (const line of out.split("\n").filter(Boolean)) {
    const [name, url] = line.split("\t");
    if (!seen.has(name)) {
      seen.add(name);
      result.push({ name, url: url.replace(/ \(fetch\)$| \(push\)$/, "") });
    }
  }
  return result;
}
