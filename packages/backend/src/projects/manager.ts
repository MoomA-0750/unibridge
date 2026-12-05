import fs from "fs";
import { ACCOUNT_CONFIG_KEY, ACCOUNT_ORIGIN_CONFIG_KEY, accountForUrl, gitAuthEnv } from "../git/accounts.js";
import { CodedError } from "../api-errors.js";
import path from "path";
import { execFile } from "child_process";
import { promisify } from "util";
import { config } from "../config.js";
import { scopedProjectId, setFallbackProject } from "./scope.js";
import { reportLog } from "../logs/bus.js";
import {
  describeSyncResult,
  OPERATION_SCRIPTS,
  readScriptStates,
  syncEditorScripts,
} from "./editor-scripts.js";

const execFileAsync = promisify(execFile);

// ---------------------------------------------------------------------------
// 型定義
// ---------------------------------------------------------------------------

export type Project = {
  /** ディレクトリ名（URL セーフなスラッグとして使用） */
  id: string;
  /** 表示名（= id と同じ） */
  name: string;
  /** 絶対パス */
  path: string;
  /** .git があるか */
  hasGit: boolean;
  /** origin の remote URL */
  remoteUrl?: string;
  /** Assets/ ディレクトリの最終更新日時 */
  lastModified: string;
  /**
   * Unity操作用のスクリプト（`UnibridgeTools.cs` / `UnibridgeCatalog.cs`）が
   * **配布元と同じ中身で**揃って置かれているか。
   *
   * 有無だけでは足りない。スクリプトにバージョン表記が無いため、古いコピーが
   * 残っていても見分けがつかず、後から足した操作だけが失敗する
   * （実際に931行のまま取り残されたプロジェクトがあった）。
   *
   * プロジェクトを選んだ時点でbackendが配置し直すので、これが false なのは
   * **まだ一度も選んでいないか、配置に失敗したか**のどちらか
   */
  toolsReady: boolean;
  /** `Assets/Editor/UnibridgeUpload.cs` が同様に揃っているか（アップロードに必要） */
  uploadToolsReady: boolean;
};

/** そのプロジェクトのEditorスクリプトが配布元と揃っているか（書き込まずに調べる） */
function readSetupState(projectPath: string): Pick<
  Project,
  "toolsReady" | "uploadToolsReady"
> {
  const states = readScriptStates(projectPath);
  return {
    // Unity操作は本体スクリプトが**揃って初めて**成立する。同じ partial class を
    // 分けて書いたものなので、1本欠けると残りもコンパイルが通らない
    // （揃っていない状態は「一部の操作が失敗する」ではなく「Unity側が全部死ぬ」）
    toolsReady: OPERATION_SCRIPTS.every((n) => states[n] === "up-to-date"),
    uploadToolsReady: states["UnibridgeUpload.cs"] === "up-to-date",
  };
}

type State = {
  currentProjectId: string | null;
};

// ---------------------------------------------------------------------------
// 状態ファイル
// ~/.unibridge/state.json に現在のプロジェクトを永続化する
// ---------------------------------------------------------------------------

function stateFilePath(): string {
  return config.stateFile;
}

/**
 * 読んだ状態の控え。★Unity の結果の置き場（config.screenshotDir）を引くたびに、名乗らない要求の
 * プロジェクトとして読むので、毎回ファイルを読まない。書くのはこのプロセスだけなので、書いたら差し替える
 */
let stateCache: State | null = null;

function loadState(): State {
  if (stateCache) return stateCache;
  try {
    const raw = fs.readFileSync(stateFilePath(), "utf-8");
    stateCache = JSON.parse(raw) as State;
  } catch {
    stateCache = { currentProjectId: null };
  }
  return stateCache;
}

// 名乗らない要求（プロジェクト一覧の画面など）は、最後に選ばれたプロジェクトのもの
setFallbackProject(() => loadState().currentProjectId);

function saveState(state: State): void {
  stateCache = state;
  try {
    // 置き場が ~/.unibridge に移ったので、親が無いことがある
    fs.mkdirSync(path.dirname(stateFilePath()), { recursive: true });
    fs.writeFileSync(stateFilePath(), JSON.stringify(state, null, 2), "utf-8");
  } catch (e) {
    reportLog("project", `[Projects] 状態ファイルの保存に失敗: ${e}`, "error");
  }
}

// ---------------------------------------------------------------------------
// プロジェクトスキャン
// PROJECTS_ROOT 直下のディレクトリで Assets/ を持つものを Unity プロジェクトと判定
// ---------------------------------------------------------------------------

/**
 * origin の URL。**ふだんは `.git/config` を直接読む**（一覧のたびにプロジェクトの数だけ
 * git を順番に起動していた。tofu で一覧に 0.6 秒）。読めない形（worktree などで `.git` が
 * ファイル）のときだけ git に聞く
 */
async function getRemoteUrl(projectPath: string): Promise<string | undefined> {
  try {
    const conf = await fs.promises.readFile(path.join(projectPath, ".git", "config"), "utf-8");
    const section = /^\[remote "origin"\]\s*$([\s\S]*?)(?=^\[|(?![\s\S]))/m.exec(conf)?.[1];
    if (section !== undefined) return /^\s*url\s*=\s*(.+?)\s*$/m.exec(section)?.[1] || undefined;
    return undefined;
  } catch {
    // `.git` がファイル（worktree・submodule）など。git に任せる
  }
  try {
    const { stdout } = await execFileAsync(
      "git",
      ["-c", "core.quotepath=false", "remote", "get-url", "origin"],
      { cwd: projectPath }
    );
    return stdout.trim() || undefined;
  } catch {
    return undefined;
  }
}

/**
 * 一覧の使い回し。★ホームを開くと画面の 3 か所が同時に一覧を頼み、それぞれが全プロジェクトを
 * たどって互いを待たせていた（2026-11-15、/api/perf で 3 回・合わせて 4.6 秒）。走っている走査と、
 * 終わってから少しの間はその結果を返す
 */
let scanShared: { at: number; p: Promise<Project[]> } | null = null;
const SCAN_SHARE_MS = 1500;

export function scanProjects(): Promise<Project[]> {
  const now = Date.now();
  if (scanShared && now - scanShared.at < SCAN_SHARE_MS) return scanShared.p;
  const p = scanProjectsNow();
  scanShared = { at: now, p };
  // 失敗した走査は使い回さない
  p.catch(() => {
    if (scanShared?.p === p) scanShared = null;
  });
  return p;
}

/** 一覧を作り直したことが分かっているとき（取り込み・作成・選択の後）に、使い回しを捨てる */
export function forgetProjectScan(): void {
  scanShared = null;
}

async function scanProjectsNow(): Promise<Project[]> {
  const root = config.projectsRoot;
  if (!fs.existsSync(root)) return [];

  const entries = fs.readdirSync(root, { withFileTypes: true });
  const projects: Project[] = [];
  const dirs = entries.filter(
    // 隠しディレクトリはスキップ。Assets/ がなければ Unity プロジェクトではない
    (e) => e.isDirectory() && !e.name.startsWith(".") && fs.existsSync(path.join(root, e.name, "Assets")),
  );
  // リモートの URL は並べて読む（★1件ずつ待っていた。2026-11-15）
  const remotes = await Promise.all(
    dirs.map((e) => (fs.existsSync(path.join(root, e.name, ".git")) ? getRemoteUrl(path.join(root, e.name)) : Promise.resolve(undefined))),
  );

  for (const [i, entry] of dirs.entries()) {
    const projectPath = path.join(root, entry.name);
    const assetsDir = path.join(projectPath, "Assets");
    const hasGit = fs.existsSync(path.join(projectPath, ".git"));
    const stat = fs.statSync(assetsDir);
    const remoteUrl = remotes[i];

    // ★**選択中のプロジェクトは、ここでも揃える**（選んだ時と同じ処理）。
    //   画面は「選択済みなのに揃っていない＝自動配置に失敗した」と読んで
    //   「Unityで開く」を隠す。ところが配布元のスクリプトが更新されると
    //   （unibridge を更新して起動し直した時も）、次のUnity操作までは単に古いだけで、
    //   その間ずっと「失敗」と言い、開く導線も無かった（2026-10-05に踏んだ）。
    //   中身が同じなら書かないので、毎回の一覧で重くはならない
    if (entry.name === loadState().currentProjectId && !readSetupState(projectPath).toolsReady) {
      const summary = describeSyncResult(syncEditorScripts(projectPath));
      if (summary) reportLog("project", `[Projects] Unity scripts: ${summary}`);
    }

    projects.push({
      id: entry.name,
      name: entry.name,
      path: projectPath,
      hasGit,
      remoteUrl,
      lastModified: stat.mtime.toISOString(),
      ...readSetupState(projectPath),
    });
  }

  // 最終更新日時の新しい順
  return projects.sort(
    (a, b) => new Date(b.lastModified).getTime() - new Date(a.lastModified).getTime()
  );
}

// ---------------------------------------------------------------------------
// 現在のプロジェクト管理
// ---------------------------------------------------------------------------

/** プロジェクトの id からフォルダを引く（アップロード用の写しは写しの置き場。projects/mirror.ts） */
let pathResolver: (id: string) => string | null = () => null;
export function setProjectPathResolver(fn: (id: string) => string | null): void {
  pathResolver = fn;
}
export function projectPathFor(id: string): string {
  return pathResolver(id) ?? path.join(config.projectsRoot, id);
}

/**
 * この要求のプロジェクト。★画面がプロジェクトを名乗っていればそれ（タブ・端末ごとに別のプロジェクトを
 * 開ける）、名乗っていなければ最後に選ばれたもの
 */
export function getCurrentProject(): Project | null {
  const scoped = scopedProjectId();
  const state = loadState();
  const id = scoped ?? state.currentProjectId;
  if (!id) return null;

  const projectPath = projectPathFor(id);
  const assetsDir = path.join(projectPath, "Assets");

  // ディレクトリが消えていたら null に戻す
  if (!fs.existsSync(assetsDir)) {
    if (!scoped) saveState({ currentProjectId: null });
    return null;
  }

  const hasGit = fs.existsSync(path.join(projectPath, ".git"));
  const stat = fs.statSync(assetsDir);

  return {
    id,
    name: id,
    path: projectPath,
    hasGit,
    lastModified: stat.mtime.toISOString(),
    ...readSetupState(projectPath),
  };
}

export function setCurrentProject(id: string): Project {
  // 空文字 = 選択解除
  if (!id) {
    saveState({ currentProjectId: null });
    return null as unknown as Project;
  }

  const projectPath = path.join(config.projectsRoot, id);
  const assetsDir = path.join(projectPath, "Assets");

  if (!fs.existsSync(assetsDir)) {
    throw new CodedError("project_not_found");
  }

  // **切り替えるなら、前のプロジェクトのダンプは捨てる**（同じプロジェクトを
  // 選び直しただけなら残す。「更新」を押し直す手間を増やさない）
  // ★前は切り替えるたびに Unity の結果の控えを捨てていた（置き場を全プロジェクトで共有していたため）。
  //   今は置き場がプロジェクトごとなので捨てない（捨てると、同じプロジェクトを開いている別のタブの控えが消える）

  saveState({ currentProjectId: id });
  forgetProjectScan();

  // Unity側スクリプトはbackendの一部なので、選んだ時点でこちらが揃える
  const sync = syncEditorScripts(projectPath);
  const summary = describeSyncResult(sync);
  if (summary) reportLog("project", `[Projects] Unity scripts: ${summary}`);

  const hasGit = fs.existsSync(path.join(projectPath, ".git"));
  const stat = fs.statSync(assetsDir);

  reportLog("project", `[Projects] 現在のプロジェクト: ${id} (${projectPath})`);

  return {
    id,
    name: id,
    path: projectPath,
    hasGit,
    lastModified: stat.mtime.toISOString(),
    ...readSetupState(projectPath),
  };
}

/**
 * 現在のプロジェクトパスを返す。
 * 未選択の場合は Error を throw する（各ルートで 409 を返す用途）。
 */
/**
 * プロジェクトを切り替えている途中（前の常駐を保存して止めている間）なら、終わるまで待つ。
 *
 * ★切り替えは「前の常駐を止める → 今のプロジェクトを替える」の順で、止めるのに数秒かかる。その間に
 *   始まった仕事（前のページが頼んだ撮影など）は、まだ前のプロジェクトを今のものと読み、止めた直後に
 *   前のプロジェクトの常駐を起こしていた（salt に移った直後に chiffon の常駐を 25 秒かけて起こし、
 *   次の仕事で止めた）。Unity を使う仕事は、切り替えが済んでから今のプロジェクトを読む
 */
let switching: Promise<void> | null = null;

export async function projectSwitchSettled(): Promise<void> {
  while (switching) await switching;
}

/** 切り替えを始める。返した関数を呼ぶと終わる（失敗しても必ず呼ぶ） */
export function beginProjectSwitch(): () => void {
  let end!: () => void;
  const done = new Promise<void>((resolve) => (end = resolve));
  const previous = switching;
  switching = (previous ?? Promise.resolve()).then(() => done);
  const mine = switching;
  return () => {
    end();
    if (switching === mine) switching = null;
  };
}

export function requireCurrentProjectPath(): string {
  // ★道筋だけが要る呼び出し（Scene の配信なら毎秒 20 回）で、git の有無・スクリプトの突き合わせまで
  //   作らない（2026-11-15）。消えたプロジェクトを選び直す扱いは getCurrentProject と同じにする
  const scoped = scopedProjectId();
  const id = scoped ?? loadState().currentProjectId;
  if (id) {
    const projectPath = projectPathFor(id);
    if (fs.existsSync(path.join(projectPath, "Assets"))) return projectPath;
  }
  const p = getCurrentProject();
  if (!p) {
    throw new ProjectNotOpenError();
  }
  return p.path;
}

export class ProjectNotOpenError extends CodedError {
  constructor() {
    super("project_not_open");
    this.name = "ProjectNotOpenError";
  }
}

// ---------------------------------------------------------------------------
// git clone
// ---------------------------------------------------------------------------

export type CloneOptions = {
  /** clone する git URL */
  url: string;
  /**
   * PROJECTS_ROOT 内のディレクトリ名。
   * 省略時は URL の末尾から自動生成（例: foo/bar.git → bar）
   */
  name?: string;
  /** 使う Git アカウント（git/accounts.ts）。無ければホストが合うもの */
  accountId?: string;
};

export async function cloneProject(
  opts: CloneOptions,
  onProgress?: (line: string) => void
): Promise<Project> {
  const dirName = opts.name ?? inferDirName(opts.url);
  const dest = path.join(config.projectsRoot, dirName);

  if (fs.existsSync(dest)) {
    throw new CodedError("project_dir_exists", { name: dirName });
  }

  onProgress?.(`[Clone] git clone ${opts.url} → ${dest}`);

  // 登録した Git アカウント（指定、またはホストが合うもの）で認証する（git/accounts.ts）
  const account = accountForUrl(opts.url, opts.accountId);
  if (opts.accountId && !account) throw new Error(`no such git account: ${opts.accountId}`);
  if (account) onProgress?.(`[Clone] Cloning with the ${account.username || account.kind} account`);
  await new Promise<void>((resolve, reject) => {
    const proc = execFile(
      "git",
      ["clone", "--progress", opts.url, dest],
      { env: { ...process.env, ...gitAuthEnv(account, opts.url) } },
      (err) => {
        if (err) reject(new Error(`git clone failed: ${err.message}`));
        else resolve();
      }
    );
    // git clone は進捗を stderr に出す
    proc.stderr?.on("data", (chunk: Buffer) => {
      for (const line of chunk.toString().split(/\r?\n/)) {
        if (line.trim()) onProgress?.(line);
      }
    });
  });

  // 使ったアカウントの印を残す（pull・push で同じアカウントを使う。git/local.ts）
  if (account && account.source === "settings") {
    await new Promise<void>((resolve) =>
      execFile("git", ["config", ACCOUNT_CONFIG_KEY, account.id], { cwd: dest }, () => resolve()),
    );
    // クローンしたホストも残す（トークンを付けてよいホスト。origin を別のホストへ向け直したら付けない）
    let origin = "";
    try {
      const u = new URL(opts.url);
      origin = `${u.protocol}//${u.host}`;
    } catch {
      // http(s) でない URL には extraHeader が効かないので残さない
    }
    if (origin) {
      await new Promise<void>((resolve) =>
        execFile("git", ["config", ACCOUNT_ORIGIN_CONFIG_KEY, origin], { cwd: dest }, () => resolve()),
      );
    }
  }

  // clone 後に Assets/ が存在しない = Unity プロジェクトではない
  const assetsDir = path.join(dest, "Assets");
  if (!fs.existsSync(assetsDir)) {
    // clone したが Unity プロジェクトでない場合は警告だけ出してそのまま返す
    onProgress?.(`[Clone] Warning: Assets/ not found (this may not be a Unity project)`);
  }

  onProgress?.(`[Clone] Done: ${dirName}`);

  forgetProjectScan();
  return {
    id: dirName,
    name: dirName,
    path: dest,
    hasGit: true,
    remoteUrl: opts.url,
    lastModified: new Date().toISOString(),
    // cloneしたてのプロジェクトはまず置かれていない。ここで嘘をつくと
    // 一覧に「準備が必要」が出ないまま「Unityで開く」を押させてしまう
    ...readSetupState(dest),
  };
}

function inferDirName(url: string): string {
  return url
    .replace(/\.git$/, "")
    .split("/")
    .filter(Boolean)
    .pop() ?? "project";
}
