// =============================================================================
// 移行前の安全チェック（純粋読み取り専用）
//
// 制約:
//   - 実プロジェクト（Assets/・.git/ 等）へ一切書き込まない（syncEditorScripts・git fetch 禁止）
//   - scanProjects() や setCurrentProject() を呼ばない（scanProjects は条件次第で
//     Assets/Editor/ と .git/info/exclude を書き換えるため）
//   - Unity を起動しない
//   - 「分からない」「確かめられない」状態を 0 件・安全として出さない
// =============================================================================

import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import type {
  SafetyBranchInfo,
  SafetyEnvironmentInfo,
  SafetyIssue,
  SafetyProjectReport,
  SafetyRemoteInfo,
  SafetyRemoteVerifyBranch,
  SafetyRemoteVerifyResult,
  SafetyReport,
  SafetyStatus,
  SafetyToolStatus,
  SafetyWorkingTree,
} from "@unibridge/shared";
import { CodedError } from "../api-errors.js";
import { downloadsDir } from "../browser/session.js";
import { config } from "../config.js";
import { stopBlockers } from "../lifecycle.js";
import { projectPathFor } from "../projects/manager.js";
import { isValidProjectId } from "../projects/scope.js";
import { isVrcgetAvailable } from "../vpm/vrcget.js";
import { listGitAccounts, remoteEnv } from "./accounts.js";
import { redact } from "./publish.js";

const GIT_READ_TIMEOUT_MS = 15_000;
const GIT_VERIFY_TIMEOUT_MS = 20_000;
const GIT_MAX_BUFFER = 8 * 1024 * 1024;
const SCAN_CONCURRENCY = 4;

type ScannedProjectDir = {
  id: string;
  name: string;
  path: string;
};

type GitExecResult = {
  ok: boolean;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  code: number | string | null;
  message: string;
};

/** タイムアウト時に確実に子プロセスを終了させる読み取り専用 git 実行 */
function runGitReadOnly(
  cwd: string,
  args: string[],
  opts?: { timeoutMs?: number; env?: NodeJS.ProcessEnv },
): Promise<GitExecResult> {
  const timeoutMs = opts?.timeoutMs ?? GIT_READ_TIMEOUT_MS;
  return new Promise((resolve) => {
    let settled = false;
    let timedOut = false;
    const proc = execFile(
      "git",
      ["-c", "core.quotepath=false", ...args],
      {
        cwd,
        maxBuffer: GIT_MAX_BUFFER,
        encoding: "utf-8",
        env: {
          ...process.env,
          ...opts?.env,
          GIT_TERMINAL_PROMPT: "0",
          GCM_INTERACTIVE: "never",
          GIT_OPTIONAL_LOCKS: "0",
        },
      },
      (err, stdout, stderr) => {
        clearTimeout(timer);
        if (settled) return;
        settled = true;
        if (!err) {
          resolve({ ok: true, stdout: stdout.trimEnd(), stderr: stderr.trimEnd(), timedOut: false, code: 0, message: "" });
          return;
        }
        const e = err as NodeJS.ErrnoException & { code?: number | string };
        resolve({
          ok: false,
          stdout: (stdout ?? "").trimEnd(),
          stderr: (stderr ?? "").trimEnd(),
          timedOut,
          code: e.code ?? null,
          message: (stderr || err.message || String(err)).trim(),
        });
      },
    );
    const timer = setTimeout(() => {
      if (settled) return;
      timedOut = true;
      try {
        proc.kill("SIGKILL");
      } catch {
        // 既に終了
      }
    }, timeoutMs);
  });
}

/**
 * PROJECTS_ROOT 直下を読み取り専用で走査する。
 * `fs.statSync` を使うためディレクトリへのシンボリックリンク・ジャンクションも拾う。
 */
export function scanProjectDirsReadOnly(root: string): {
  projects: ScannedProjectDir[];
  nonUnityDirs: { names: string[]; totalCount: number };
} {
  if (!fs.existsSync(root)) {
    return { projects: [], nonUnityDirs: { names: [], totalCount: 0 } };
  }
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return { projects: [], nonUnityDirs: { names: [], totalCount: 0 } };
  }

  const projects: ScannedProjectDir[] = [];
  const nonUnityNames: string[] = [];

  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const full = path.join(root, entry.name);
    let st: fs.Stats;
    try {
      st = fs.statSync(full);
    } catch {
      // 壊れた symlink 等も非 Unity エントリとして可視化（黙って落とさない）
      nonUnityNames.push(entry.name);
      continue;
    }
    if (!st.isDirectory()) continue;
    if (fs.existsSync(path.join(full, "Assets"))) {
      projects.push({ id: entry.name, name: entry.name, path: full });
    } else {
      nonUnityNames.push(entry.name);
    }
  }

  projects.sort((a, b) => a.name.localeCompare(b.name));
  nonUnityNames.sort((a, b) => a.localeCompare(b));
  return {
    projects,
    nonUnityDirs: {
      names: nonUnityNames.slice(0, 50),
      totalCount: nonUnityNames.length,
    },
  };
}

/** URL がローカルファイルシステム上のパス・file:// スキームかを判定する */
export function isLocalRemoteUrl(url: string): boolean {
  const u = url.trim();
  if (!u) return true;
  if (/^[A-Za-z]:[/\\]/.test(u)) return true; // Windows ドライブパス
  if (/^\\\\/.test(u)) return true; // UNC パス
  if (/^file:\/\//i.test(u)) return true;
  if (/^(\/|\.\.?(\/|$))/.test(u)) return true; // POSIX 絶対 / 相対パス
  return false;
}

/** リモート URL に埋め込まれた userinfo（トークン等）を伏せる */
export function sanitizeRemoteUrl(url: string): string {
  const trimmed = url.trim();
  if (!/^https?:\/\//i.test(trimmed)) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.username || parsed.password) {
      parsed.username = "***";
      parsed.password = "";
    }
    return parsed.toString();
  } catch {
    return trimmed;
  }
}

function sameResolvedPath(a: string, b: string): boolean {
  const norm = (p: string) => {
    try {
      const r = fs.realpathSync(p);
      return process.platform === "win32" ? r.toLowerCase() : r;
    } catch {
      const r = path.resolve(p);
      return process.platform === "win32" ? r.toLowerCase() : r;
    }
  };
  return norm(a) === norm(b);
}

function parseRemotes(stdout: string): SafetyRemoteInfo[] {
  const map = new Map<string, { fetchUrl: string; pushUrl: string }>();
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const m = /^(\S+)\t(.+?) \((fetch|push)\)$/.exec(line);
    if (!m) continue;
    const [, name, rawUrl, kind] = m;
    const url = sanitizeRemoteUrl(rawUrl);
    const cur = map.get(name) ?? { fetchUrl: url, pushUrl: url };
    if (kind === "fetch") cur.fetchUrl = url;
    else cur.pushUrl = url;
    map.set(name, cur);
  }
  return [...map.entries()].map(([name, urls]) => ({
    name,
    fetchUrl: urls.fetchUrl,
    pushUrl: urls.pushUrl,
    isLocalPath: isLocalRemoteUrl(urls.pushUrl),
  }));
}

function parseWorkingTree(
  stdout: string,
  inProgress: SafetyWorkingTree["inProgress"],
): SafetyWorkingTree {
  let staged = 0;
  let unstaged = 0;
  let untracked = 0;
  let conflicts = 0;
  for (const line of stdout.split(/\r?\n/)) {
    if (line.length < 3) continue;
    const x = line[0];
    const y = line[1];
    if (x === "?" && y === "?") {
      untracked++;
      continue;
    }
    if (x === "U" || y === "U" || (x === "A" && y === "A") || (x === "D" && y === "D")) {
      conflicts++;
      continue;
    }
    if (x !== " ") staged++;
    if (y !== " ") unstaged++;
  }
  return { staged, unstaged, untracked, conflicts, inProgress };
}

function detectInProgress(resolvedGitDir: string): SafetyWorkingTree["inProgress"] {
  if (fs.existsSync(path.join(resolvedGitDir, "MERGE_HEAD"))) return "merge";
  if (
    fs.existsSync(path.join(resolvedGitDir, "rebase-merge")) ||
    fs.existsSync(path.join(resolvedGitDir, "rebase-apply"))
  ) {
    return "rebase";
  }
  if (fs.existsSync(path.join(resolvedGitDir, "CHERRY_PICK_HEAD"))) return "cherry-pick";
  if (fs.existsSync(path.join(resolvedGitDir, "REVERT_HEAD"))) return "revert";
  if (fs.existsSync(path.join(resolvedGitDir, "BISECT_LOG"))) return "bisect";
  return null;
}

function readFetchHeadMtime(resolvedGitDir: string): string | null {
  try {
    const st = fs.statSync(path.join(resolvedGitDir, "FETCH_HEAD"));
    return st.mtime.toISOString();
  } catch {
    return null;
  }
}

function remoteNameOfUpstream(upstream: string, remoteNames: string[]): string | null {
  // 最長一致でリモート名を特定（リモート名に `/` が含まれても崩れないように）
  const sorted = [...remoteNames].sort((a, b) => b.length - a.length);
  for (const name of sorted) {
    if (upstream.startsWith(`${name}/`)) return name;
  }
  const slash = upstream.indexOf("/");
  return slash > 0 ? upstream.slice(0, slash) : null;
}

/** 複数ブランチを `--not` で非ローカルリモート参照と比較するための引数を組む */
function remoteExclusionArgs(nonLocalRemoteNames: string[], nonLocalRemoteRefs: string[]): string[] {
  if (nonLocalRemoteRefs.length <= 200) {
    return nonLocalRemoteRefs;
  }
  // 参照数が膨大な場合でも引数が長大化しないようリモート単位に畳む
  return nonLocalRemoteNames.map((r) => `--remotes=${r}`);
}

function aggregateStatus(issues: SafetyIssue[]): SafetyStatus {
  if (issues.some((i) => i.severity === "danger")) return "unsafe";
  if (issues.some((i) => i.severity === "unknown")) return "unknown";
  if (issues.some((i) => i.severity === "warn")) return "caution";
  return "safe";
}

/** 1 プロジェクトの Git 安全状態を純粋読み取り専用で検査する */
export async function inspectProjectSafety(project: ScannedProjectDir): Promise<SafetyProjectReport> {
  const issues: SafetyIssue[] = [];
  const hasGitignore = fs.existsSync(path.join(project.path, ".gitignore"));
  const emptyTree: SafetyWorkingTree = { staged: 0, unstaged: 0, untracked: 0, conflicts: 0, inProgress: null };
  const baseRootInfo = {
    root: null as string | null,
    outsideProject: false,
    outerTracksProject: false,
    outerIgnoresProject: false,
    hasGitignore,
  };

  const revTop = await runGitReadOnly(project.path, ["rev-parse", "--show-toplevel"]);
  if (!revTop.ok) {
    if (/not a git repository/i.test(revTop.message)) {
      issues.push({ code: "not_git", severity: "danger", action: "git_init" });
      return {
        projectId: project.id,
        name: project.name,
        path: project.path,
        status: aggregateStatus(issues),
        gitState: "not_git",
        rootInfo: baseRootInfo,
        remotes: [],
        workingTree: emptyTree,
        head: { detached: false, branch: null, detachedCommit: null, detachedReachable: null },
        branches: [],
        stashes: { count: 0, entries: [] },
        hasSubmodules: false,
        hasLfs: false,
        checkedAgainst: "local_remote_refs",
        lastFetchAt: null,
        issues,
      };
    }
    issues.push({ code: "git_error", severity: "unknown" });
    return {
      projectId: project.id,
      name: project.name,
      path: project.path,
      status: aggregateStatus(issues),
      gitState: "error",
      gitError: (revTop.timedOut ? "git timed out" : revTop.message).slice(0, 200),
      rootInfo: baseRootInfo,
      remotes: [],
      workingTree: emptyTree,
      head: { detached: false, branch: null, detachedCommit: null, detachedReachable: null },
      branches: [],
      stashes: { count: 0, entries: [] },
      hasSubmodules: false,
      hasLfs: false,
      checkedAgainst: "local_remote_refs",
      lastFetchAt: null,
      issues,
    };
  }

  const toplevel = revTop.stdout;
  const outsideProject = !sameResolvedPath(toplevel, project.path);
  let outerTracksProject = false;
  let outerIgnoresProject = false;

  if (outsideProject) {
    const [lsRes, ignRes] = await Promise.all([
      runGitReadOnly(project.path, ["ls-files", "-z", "--", "."]),
      runGitReadOnly(project.path, ["check-ignore", "-q", "."]),
    ]);
    outerTracksProject = !lsRes.ok || lsRes.stdout.length > 0;
    outerIgnoresProject = ignRes.ok;
    if (outerTracksProject) {
      issues.push({ code: "outside_repo_tracks", severity: "warn", action: "open_git" });
    } else {
      issues.push({ code: "outside_repo_untracked", severity: "danger", action: "git_init" });
    }
  }

  const gitDirRes = await runGitReadOnly(project.path, ["rev-parse", "--git-dir"]);
  const resolvedGitDir = gitDirRes.ok
    ? (path.isAbsolute(gitDirRes.stdout) ? gitDirRes.stdout : path.resolve(project.path, gitDirRes.stdout))
    : path.join(toplevel, ".git");

  const inProgress = detectInProgress(resolvedGitDir);
  if (inProgress) {
    issues.push({ code: "in_progress_op", severity: "danger", action: "open_git", params: { op: inProgress } });
  }
  const lastFetchAt = readFetchHeadMtime(resolvedGitDir);

  const [remoteRes, statusRes, headRes, stashRes] = await Promise.all([
    runGitReadOnly(project.path, ["remote", "-v"]),
    runGitReadOnly(project.path, ["status", "--porcelain=v1", "--untracked-files=normal", "--", "."]),
    runGitReadOnly(project.path, ["rev-parse", "--verify", "-q", "HEAD"]),
    runGitReadOnly(project.path, ["stash", "list", "--format=%gd%x09%gs"]),
  ]);

  const remotes = remoteRes.ok ? parseRemotes(remoteRes.stdout) : [];
  const remoteNames = remotes.map((r) => r.name);
  const nonLocalRemotes = remotes.filter((r) => !r.isLocalPath);
  const localOnlyRemoteSet = new Set(remotes.filter((r) => r.isLocalPath).map((r) => r.name));

  if (remotes.length === 0) {
    issues.push({ code: "no_remote", severity: "danger", action: "create_remote" });
  } else if (nonLocalRemotes.length === 0) {
    issues.push({ code: "remote_local_only", severity: "danger", action: "create_remote" });
  } else if (localOnlyRemoteSet.size > 0) {
    issues.push({ code: "remote_has_local", severity: "warn" });
  }

  if (!statusRes.ok) {
    issues.push({ code: "git_status_failed", severity: "unknown" });
  }
  const workingTree = statusRes.ok ? parseWorkingTree(statusRes.stdout, inProgress) : { ...emptyTree, inProgress };
  if (workingTree.conflicts > 0) {
    issues.push({ code: "conflicts", severity: "danger", action: "open_git", params: { count: workingTree.conflicts } });
  }
  if (workingTree.staged + workingTree.unstaged > 0) {
    issues.push({
      code: "uncommitted_changes",
      severity: "danger",
      action: "commit",
      params: { count: workingTree.staged + workingTree.unstaged },
    });
  }
  if (workingTree.untracked > 0) {
    issues.push({
      code: "untracked_files",
      severity: "danger",
      action: "commit",
      params: { count: workingTree.untracked },
    });
  }

  const stashLines = stashRes.ok && stashRes.stdout ? stashRes.stdout.split(/\r?\n/).filter(Boolean) : [];
  if (!stashRes.ok) {
    issues.push({ code: "git_stash_check_failed", severity: "unknown" });
  } else if (stashLines.length > 0) {
    issues.push({ code: "has_stash", severity: "danger", action: "stash", params: { count: stashLines.length } });
  }

  const hasSubmodules = fs.existsSync(path.join(project.path, ".gitmodules"));
  if (hasSubmodules) issues.push({ code: "has_submodules", severity: "warn" });

  let hasLfs = false;
  try {
    const attrs = fs.readFileSync(path.join(project.path, ".gitattributes"), "utf-8");
    hasLfs = /filter=lfs/i.test(attrs);
  } catch {
    // 無ければ false
  }
  if (hasLfs) issues.push({ code: "has_lfs", severity: "warn" });

  const rootInfo = {
    root: toplevel,
    outsideProject,
    outerTracksProject,
    outerIgnoresProject,
    hasGitignore,
  };

  if (!headRes.ok) {
    issues.push({ code: "no_commits", severity: "danger", action: "commit" });
    return {
      projectId: project.id,
      name: project.name,
      path: project.path,
      status: aggregateStatus(issues),
      gitState: "unborn",
      rootInfo,
      remotes,
      workingTree,
      head: { detached: false, branch: null, detachedCommit: null, detachedReachable: null },
      branches: [],
      stashes: { count: stashLines.length, entries: stashLines.slice(0, 20) },
      hasSubmodules,
      hasLfs,
      checkedAgainst: "local_remote_refs",
      lastFetchAt,
      issues,
    };
  }

  // ローカル全ブランチと非ローカルリモート参照を検査
  const [headsRes, remoteRefsRes, symHeadRes] = await Promise.all([
    runGitReadOnly(project.path, ["for-each-ref", "--format=%(refname:short)%09%(objectname)%09%(upstream:short)", "refs/heads"]),
    runGitReadOnly(project.path, ["for-each-ref", "--format=%(refname)", "refs/remotes"]),
    runGitReadOnly(project.path, ["symbolic-ref", "--short", "-q", "HEAD"]),
  ]);

  if (!headsRes.ok || !remoteRefsRes.ok) {
    issues.push({ code: "git_refs_check_failed", severity: "unknown" });
  }

  const allRemoteRefs = remoteRefsRes.ok
    ? remoteRefsRes.stdout.split(/\r?\n/).filter((r) => r && !r.endsWith("/HEAD"))
    : [];
  const allRemoteRefSet = new Set(allRemoteRefs);
  const nonLocalRemoteRefs = allRemoteRefs.filter((ref) => {
    const rest = ref.slice("refs/remotes/".length);
    const rName = remoteNameOfUpstream(rest, remoteNames);
    return !rName || !localOnlyRemoteSet.has(rName);
  });
  const exclArgs = remoteExclusionArgs(
    nonLocalRemotes.map((r) => r.name),
    nonLocalRemoteRefs,
  );

  const branches: SafetyBranchInfo[] = [];
  const headLines = headsRes.ok && headsRes.stdout ? headsRes.stdout.split(/\r?\n/).filter(Boolean) : [];
  let hasUnpushed = false;
  let hasDiverged = false;
  let hasBehind = false;
  let hasUnverifiableBranch = false;
  let hasNoUpstreamReachable = false;

  for (const line of headLines) {
    const [name, oid, rawUpstream = ""] = line.split("\t");
    const upstream = rawUpstream || null;

    if (upstream) {
      const upRemote = remoteNameOfUpstream(upstream, remoteNames);
      if (upRemote && localOnlyRemoteSet.has(upRemote)) {
        branches.push({ name, oid, upstream, ahead: null, behind: null, syncState: "local_remote_only" });
        hasUnpushed = true;
        continue;
      }
      const upstreamRef = `refs/remotes/${upstream}`;
      if (allRemoteRefSet.has(upstreamRef)) {
        const lr = await runGitReadOnly(project.path, ["rev-list", "--left-right", "--count", `${name}...${upstreamRef}`]);
        if (!lr.ok) {
          branches.push({ name, oid, upstream, ahead: null, behind: null, syncState: "unverifiable" });
          hasUnverifiableBranch = true;
          continue;
        }
        const [aheadStr, behindStr] = lr.stdout.split(/\s+/);
        const ahead = Number(aheadStr) || 0;
        const behind = Number(behindStr) || 0;
        const syncState =
          ahead > 0 && behind > 0 ? "diverged" : ahead > 0 ? "ahead" : behind > 0 ? "behind" : "synced";
        if (syncState === "diverged") hasDiverged = true;
        else if (syncState === "ahead") hasUnpushed = true;
        else if (syncState === "behind") hasBehind = true;
        branches.push({ name, oid, upstream, ahead, behind, syncState });
        continue;
      }
      // upstream 設定があるが追跡参照が消えている
      if (nonLocalRemoteRefs.length === 0) {
        branches.push({ name, oid, upstream, ahead: null, behind: null, syncState: "unverifiable" });
        hasUnverifiableBranch = true;
      } else {
        const cntRes = await runGitReadOnly(project.path, ["rev-list", "--count", name, "--not", ...exclArgs]);
        const cnt = cntRes.ok ? Number(cntRes.stdout) : NaN;
        if (!Number.isFinite(cnt)) {
          branches.push({ name, oid, upstream, ahead: null, behind: null, syncState: "unverifiable" });
          hasUnverifiableBranch = true;
        } else if (cnt > 0) {
          branches.push({ name, oid, upstream, ahead: cnt, behind: null, syncState: "upstream_missing_unpushed" });
          hasUnpushed = true;
        } else {
          branches.push({ name, oid, upstream, ahead: 0, behind: null, syncState: "upstream_missing" });
          hasUnverifiableBranch = true;
        }
      }
      continue;
    }

    // upstream 未設定
    if (nonLocalRemoteRefs.length === 0) {
      branches.push({ name, oid, upstream: null, ahead: null, behind: null, syncState: "unverifiable" });
      hasUnverifiableBranch = true;
    } else {
      const cntRes = await runGitReadOnly(project.path, ["rev-list", "--count", name, "--not", ...exclArgs]);
      const cnt = cntRes.ok ? Number(cntRes.stdout) : NaN;
      if (!Number.isFinite(cnt)) {
        branches.push({ name, oid, upstream: null, ahead: null, behind: null, syncState: "unverifiable" });
        hasUnverifiableBranch = true;
      } else if (cnt > 0) {
        branches.push({ name, oid, upstream: null, ahead: cnt, behind: null, syncState: "no_upstream_unpushed" });
        hasUnpushed = true;
      } else {
        branches.push({ name, oid, upstream: null, ahead: 0, behind: null, syncState: "no_upstream_reachable" });
        hasNoUpstreamReachable = true;
      }
    }
  }

  if (hasDiverged) issues.push({ code: "branches_diverged", severity: "danger", action: "push" });
  if (hasUnpushed) issues.push({ code: "unpushed_commits", severity: "danger", action: "push" });
  if (hasUnverifiableBranch) issues.push({ code: "branches_unverifiable", severity: "unknown", action: "push" });
  if (hasBehind) issues.push({ code: "branches_behind", severity: "warn", action: "open_git" });
  if (hasNoUpstreamReachable) issues.push({ code: "branches_no_upstream", severity: "warn", action: "push" });

  // Detached HEAD 判定
  const detached = !symHeadRes.ok;
  const currentBranchName = detached ? null : symHeadRes.stdout;
  const detachedCommit = detached ? headRes.stdout : null;
  let detachedReachable: boolean | null = null;

  if (detached) {
    if (nonLocalRemoteRefs.length === 0) {
      issues.push({ code: "detached_unverifiable", severity: "unknown", action: "open_git" });
    } else {
      const cntRes = await runGitReadOnly(project.path, ["rev-list", "--count", "HEAD", "--not", ...exclArgs]);
      const cnt = cntRes.ok ? Number(cntRes.stdout) : NaN;
      if (!Number.isFinite(cnt)) {
        issues.push({ code: "detached_unverifiable", severity: "unknown", action: "open_git" });
      } else if (cnt > 0) {
        detachedReachable = false;
        issues.push({ code: "detached_unpushed", severity: "danger", action: "open_git" });
      } else {
        detachedReachable = true;
        issues.push({ code: "detached_head", severity: "warn", action: "open_git" });
      }
    }
  }

  return {
    projectId: project.id,
    name: project.name,
    path: project.path,
    status: aggregateStatus(issues),
    gitState: outsideProject ? "outside_project" : "ok",
    rootInfo,
    remotes,
    workingTree,
    head: { detached, branch: currentBranchName, detachedCommit, detachedReachable },
    branches,
    stashes: { count: stashLines.length, entries: stashLines.slice(0, 20) },
    hasSubmodules,
    hasLfs,
    checkedAgainst: "local_remote_refs",
    lastFetchAt,
    issues,
  };
}

/** downloads フォルダの件数と合計サイズ（上限あり） */
function scanDownloadsSummary(): { count: number; totalBytes: number; truncated: boolean } {
  const dir = downloadsDir();
  if (!fs.existsSync(dir)) return { count: 0, totalBytes: 0, truncated: false };
  let count = 0;
  let totalBytes = 0;
  let truncated = false;
  const MAX_ENTRIES = 5000;
  const walk = (d: string, depth: number) => {
    if (truncated || depth > 4) {
      if (depth > 4) truncated = true;
      return;
    }
    let items: fs.Dirent[];
    try {
      items = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of items) {
      if (count >= MAX_ENTRIES) {
        truncated = true;
        return;
      }
      if (e.name.startsWith(".")) continue;
      const full = path.join(d, e.name);
      if (e.isDirectory()) {
        walk(full, depth + 1);
      } else if (e.isFile()) {
        count++;
        try {
          totalBytes += fs.statSync(full).size;
        } catch {
          // 消えたファイルは無視
        }
      }
    }
  };
  walk(dir, 0);
  return { count, totalBytes, truncated };
}

function commandExists(cmd: string): Promise<boolean> {
  const finder = process.platform === "win32" ? "where" : "which";
  return new Promise((resolve) => {
    execFile(finder, [cmd], { timeout: 3000 }, (err) => resolve(!err));
  });
}

async function collectToolsStatus(): Promise<SafetyToolStatus[]> {
  const isLinux = process.platform === "linux";
  const [gitOk, vrcgetOk, ffmpegOk, xvfbOk, rsyncOk, xdotoolOk, xpropOk] = await Promise.all([
    commandExists("git"),
    isVrcgetAvailable(),
    commandExists("ffmpeg"),
    isLinux ? commandExists("xvfb-run") : Promise.resolve(false),
    isLinux ? commandExists("rsync") : Promise.resolve(false),
    isLinux ? commandExists("xdotool") : Promise.resolve(false),
    isLinux ? commandExists("xprop") : Promise.resolve(false),
  ]);
  const list: SafetyToolStatus[] = [
    { name: "git", available: gitOk, requiredOnLinux: true },
    { name: "vrc-get", available: vrcgetOk, requiredOnLinux: true },
    { name: "ffmpeg", available: ffmpegOk, requiredOnLinux: false },
  ];
  if (isLinux) {
    list.push(
      { name: "xvfb-run", available: xvfbOk, requiredOnLinux: true },
      { name: "rsync", available: rsyncOk, requiredOnLinux: false },
      { name: "xdotool", available: xdotoolOk, requiredOnLinux: false },
      { name: "xprop", available: xpropOk, requiredOnLinux: false },
    );
  }
  return list;
}

/** 全プロジェクトの移行前安全チェックを実行する（読み取り専用） */
export async function inspectAllProjectsSafety(): Promise<SafetyReport> {
  const startedAt = new Date().toISOString();
  const { projects: dirs, nonUnityDirs } = scanProjectDirsReadOnly(config.projectsRoot);
  const reports: SafetyProjectReport[] = new Array(dirs.length);

  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(SCAN_CONCURRENCY, dirs.length) }, async () => {
      while (next < dirs.length) {
        const idx = next++;
        reports[idx] = await inspectProjectSafety(dirs[idx]);
      }
    }),
  );

  const [activeBlockers, tools] = await Promise.all([stopBlockers(), collectToolsStatus()]);
  const environment: SafetyEnvironmentInfo = {
    platform: process.platform,
    projectsRoot: config.projectsRoot,
    nonUnityDirs,
    downloads: scanDownloadsSummary(),
    browserProfileExists: fs.existsSync(path.join(config.browserDir, "profile")),
    activeBlockers,
    tools,
  };

  const summary = {
    total: reports.length,
    safe: reports.filter((r) => r.status === "safe").length,
    caution: reports.filter((r) => r.status === "caution").length,
    unknown: reports.filter((r) => r.status === "unknown").length,
    unsafe: reports.filter((r) => r.status === "unsafe").length,
  };

  return {
    startedAt,
    checkedAt: new Date().toISOString(),
    summary,
    projects: reports,
    environment,
  };
}

/** エラー出力からトークンを伏せ、ユーザー向けの分類済みメッセージへ整形する */
function classifyVerifyFailure(raw: string, timedOut: boolean): string {
  const secrets = listGitAccounts().map((a) => a.token).filter(Boolean);
  const safe = redact(raw, secrets);
  if (timedOut) return "Timed out while contacting remote (20s)";
  if (/authentication|permission denied|could not read username|401|403/i.test(safe)) {
    return "Authentication failed or credentials are missing";
  }
  if (/could not resolve host|connection refused|network is unreachable|unable to access/i.test(safe)) {
    return "Network connection failed";
  }
  return safe.split(/\r?\n/)[0]?.slice(0, 180) || "Unknown error";
}

/**
 * オンデマンド実リモート照合（読み取り専用 `git ls-remote --heads`）。
 * `.git` には一切書き込まない。
 */
export async function verifyProjectRemote(
  projectId: string,
  remoteName?: string,
): Promise<SafetyRemoteVerifyResult> {
  if (!isValidProjectId(projectId)) {
    throw new CodedError("project_not_found");
  }
  const projectPath = projectPathFor(projectId);
  if (!fs.existsSync(path.join(projectPath, "Assets"))) {
    throw new CodedError("project_not_found");
  }

  const remoteRes = await runGitReadOnly(projectPath, ["remote", "-v"]);
  if (!remoteRes.ok) {
    throw new CodedError("migration_remote_verify_failed", {
      remote: remoteName ?? "origin",
      detail: classifyVerifyFailure(remoteRes.message, remoteRes.timedOut),
    });
  }
  const remotes = parseRemotes(remoteRes.stdout);
  const target = remoteName
    ? remotes.find((r) => r.name === remoteName)
    : remotes.find((r) => r.name === "origin") ?? remotes[0];

  if (!target) {
    throw new CodedError("migration_remote_not_found", { remote: remoteName ?? "origin" });
  }
  if (target.isLocalPath) {
    throw new CodedError("migration_remote_local_only", { remote: target.name });
  }

  const authEnv = await remoteEnv(projectPath, target.name);
  const lsRes = await runGitReadOnly(projectPath, ["ls-remote", "--heads", "--", target.name], {
    timeoutMs: GIT_VERIFY_TIMEOUT_MS,
    env: {
      ...authEnv,
      GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND || "ssh -o BatchMode=yes -o ConnectTimeout=10",
    },
  });

  if (!lsRes.ok) {
    throw new CodedError("migration_remote_verify_failed", {
      remote: target.name,
      detail: classifyVerifyFailure(lsRes.message, lsRes.timedOut),
    });
  }

  const remoteHeads = new Map<string, string>();
  for (const line of lsRes.stdout.split(/\r?\n/)) {
    const m = /^([0-9a-f]{40,})\s+refs\/heads\/(.+)$/i.exec(line.trim());
    if (m) remoteHeads.set(m[2], m[1].toLowerCase());
  }

  const headsRes = await runGitReadOnly(
    projectPath,
    ["for-each-ref", "--format=%(refname:short)%09%(objectname)%09%(upstream:short)", "refs/heads"],
  );
  const localHeads = headsRes.ok && headsRes.stdout ? headsRes.stdout.split(/\r?\n/).filter(Boolean) : [];
  const branches: SafetyRemoteVerifyBranch[] = [];

  for (const line of localHeads) {
    const [name, oid, upstream = ""] = line.split("\t");
    const localOid = oid.toLowerCase();
    const expectedRemoteBranch = upstream.startsWith(`${target.name}/`)
      ? upstream.slice(target.name.length + 1)
      : name;
    const remoteOid = remoteHeads.get(expectedRemoteBranch) ?? null;

    if (remoteOid === localOid) {
      branches.push({ name, localOid, expectedRemoteBranch, remoteOid, status: "matched" });
      continue;
    }

    const otherMatches = [...remoteHeads.entries()]
      .filter(([b, roid]) => b !== expectedRemoteBranch && roid === localOid)
      .map(([b]) => b);

    if (remoteOid) {
      // ローカルが既にリモート OID を知っている場合だけ祖先関係を判定する
      const localBehind = await runGitReadOnly(projectPath, ["merge-base", "--is-ancestor", localOid, remoteOid]);
      if (localBehind.ok) {
        branches.push({ name, localOid, expectedRemoteBranch, remoteOid, status: "behind_remote" });
        continue;
      }
      const localAhead = await runGitReadOnly(projectPath, ["merge-base", "--is-ancestor", remoteOid, localOid]);
      if (localAhead.ok) {
        branches.push({ name, localOid, expectedRemoteBranch, remoteOid, status: "ahead_of_remote" });
        continue;
      }
      branches.push({
        name,
        localOid,
        expectedRemoteBranch,
        remoteOid,
        status: "differs_from_remote",
        ...(otherMatches.length ? { matchedBranches: otherMatches } : {}),
      });
    } else if (otherMatches.length > 0) {
      branches.push({
        name,
        localOid,
        expectedRemoteBranch,
        remoteOid: null,
        status: "matched_other_branch",
        matchedBranches: otherMatches,
      });
    } else {
      branches.push({ name, localOid, expectedRemoteBranch, remoteOid: null, status: "not_on_remote" });
    }
  }

  return {
    projectId,
    remote: target.name,
    remoteUrl: target.pushUrl,
    checkedAt: new Date().toISOString(),
    remoteHeadCount: remoteHeads.size,
    branches,
  };
}
