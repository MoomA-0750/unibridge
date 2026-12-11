// 移行前の安全チェック（packages/backend/src/git/safety.ts）の自動テスト。
//   cd packages/backend && npx tsx ../../dev/checks/migration-safety.check.mts
// 一時ディレクトリ上で使い捨て Git リポジトリを作成し、実プロジェクトへ一切触れずに検証する。

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ub-mig-safety-"));
const projectsRoot = path.join(tmp, "projects");
const configDir = path.join(tmp, "config");
fs.mkdirSync(projectsRoot, { recursive: true });
fs.mkdirSync(configDir, { recursive: true });

process.env.PROJECTS_ROOT = projectsRoot;
process.env.UNIBRIDGE_CONFIG_DIR = configDir;
process.env.HOME = path.join(tmp, "home");
process.env.UNITY_EDITOR_PATH = "/nonexistent";
process.env.BROWSER_DIR = path.join(configDir, "browser");
process.env.REDIS_PORT = "6399";
fs.mkdirSync(process.env.HOME, { recursive: true });

const { inspectAllProjectsSafety, verifyProjectRemote } = await import(
  "../../packages/backend/src/git/safety.ts"
);
const { CodedError } = await import("../../packages/backend/src/api-errors.ts");

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf-8" }).trim();
}

function makeUnityProject(name: string): string {
  const dir = path.join(projectsRoot, name);
  fs.mkdirSync(path.join(dir, "Assets"), { recursive: true });
  fs.writeFileSync(path.join(dir, "Assets", "keep.txt"), "asset\n");
  return dir;
}

function initGitRepo(dir: string, branch = "main") {
  git(dir, "init", "-b", branch);
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "user.name", "Test User");
}

function makeBareRemote(name: string, branch = "main"): string {
  const bare = path.join(tmp, `${name}.git`);
  git(tmp, "init", "--bare", "-b", branch, bare);
  return bare;
}

try {
  // 1. 非 Unity フォルダは nonUnityDirs に入る
  fs.mkdirSync(path.join(projectsRoot, "plain-folder"), { recursive: true });

  // 2. 未 Git（.gitignore あり）
  const notGitDir = makeUnityProject("p-not-git");
  fs.writeFileSync(path.join(notGitDir, ".gitignore"), "Library/\n");

  // 3. unborn HEAD
  const unbornDir = makeUnityProject("p-unborn");
  initGitRepo(unbornDir);

  // 4. 汚れ + 未追跡 + stash + upstream あり & 同期済み (ただし作業ツリー汚れ+stash で unsafe)
  const dirtyDir = makeUnityProject("p-dirty");
  initGitRepo(dirtyDir);
  git(dirtyDir, "add", "Assets/keep.txt");
  git(dirtyDir, "commit", "-m", "init");
  const dirtyBare = makeBareRemote("dirty");
  git(dirtyDir, "remote", "add", "origin", dirtyBare);
  git(dirtyDir, "push", "-u", "origin", "main");
  // stash
  fs.writeFileSync(path.join(dirtyDir, "Assets", "keep.txt"), "stashed\n");
  git(dirtyDir, "stash", "push", "-m", "wip");
  // staged + unstaged + untracked
  fs.writeFileSync(path.join(dirtyDir, "Assets", "staged.txt"), "s\n");
  git(dirtyDir, "add", "Assets/staged.txt");
  fs.writeFileSync(path.join(dirtyDir, "Assets", "keep.txt"), "unstaged\n");
  fs.writeFileSync(path.join(dirtyDir, "Assets", "untracked.txt"), "u\n");

  // 5. refs/remotes 空（upstream 無し、リモートに push されていない未知状態） -> unknown（絶対に safe にしない）
  const unknownDir = makeUnityProject("p-unknown");
  initGitRepo(unknownDir);
  git(unknownDir, "add", "Assets/keep.txt");
  git(unknownDir, "commit", "-m", "init");
  git(unknownDir, "remote", "add", "origin", "https://example.com/user/p-unknown.git");

  // 6. 非ローカルリモート + 全ブランチ同期済み（ただしテスト環境ではローカル bare のみ使えるため、
  //    https:// とローカル bare の比較差を検証しつつ、ローカルパスリモートは unsafe 判定になることを確認）
  const localOnlyDir = makeUnityProject("p-local-remote");
  initGitRepo(localOnlyDir);
  git(localOnlyDir, "add", "Assets/keep.txt");
  git(localOnlyDir, "commit", "-m", "init");
  const localBare = makeBareRemote("local-only");
  git(localOnlyDir, "remote", "add", "origin", localBare);
  git(localOnlyDir, "push", "-u", "origin", "main");
  // ローカルパスリモートしかない環境では、未 push あり / remote_local_only で unsafe になる
  git(localOnlyDir, "checkout", "-b", "feature-unpushed");
  fs.writeFileSync(path.join(localOnlyDir, "Assets", "feat.txt"), "feat\n");
  git(localOnlyDir, "add", "Assets/feat.txt");
  git(localOnlyDir, "commit", "-m", "feat");

  // 7. 親リポジトリ配下プロジェクト（親が別フォルダ変更を持っていても、プロジェクト配下に誤帰属しない）
  const parentRepo = path.join(projectsRoot, "outer-repo-non-unity");
  fs.mkdirSync(path.join(parentRepo, "other"), { recursive: true });
  initGitRepo(parentRepo);
  fs.writeFileSync(path.join(parentRepo, "other", "parent-dirty.txt"), "x\n");
  // プロジェクト直下（親は non-unity、直下に置いた別ケースで outsideProject を確認するため、
  // projectsRoot 自体を git repo にするのではなく、symlink で親 repo 内の Unity プロジェクトを繋ぐ）
  const nestedHolder = path.join(tmp, "nested-holder");
  const nestedProj = path.join(nestedHolder, "sub-unity");
  fs.mkdirSync(path.join(nestedProj, "Assets"), { recursive: true });
  initGitRepo(nestedHolder);
  fs.writeFileSync(path.join(nestedHolder, "outside-file.txt"), "initial\n");
  fs.writeFileSync(path.join(nestedProj, "Assets", "a.txt"), "a\n");
  git(nestedHolder, "add", ".");
  git(nestedHolder, "commit", "-m", "outer init");
  // 親側だけ変更する（sub-unity 側はクリーン）
  fs.writeFileSync(path.join(nestedHolder, "outside-file.txt"), "modified-outside\n");
  fs.symlinkSync(nestedProj, path.join(projectsRoot, "p-symlink-nested"));

  // 8. .gitmodules と .gitattributes (LFS) + detached HEAD
  const metaWarnDir = makeUnityProject("p-lfs-submod");
  initGitRepo(metaWarnDir);
  fs.writeFileSync(path.join(metaWarnDir, ".gitmodules"), "[submodule \"x\"]\n\tpath = x\n\turl = https://example.com/x.git\n");
  fs.writeFileSync(path.join(metaWarnDir, ".gitattributes"), "*.fbx filter=lfs diff=lfs merge=lfs -text\n");
  git(metaWarnDir, "add", ".");
  git(metaWarnDir, "commit", "-m", "init");
  git(metaWarnDir, "remote", "add", "origin", "https://example.com/user/lfs.git");
  // refs/remotes/origin/main を手で配置して同期状態を擬似再現
  const headOid = git(metaWarnDir, "rev-parse", "HEAD");
  git(metaWarnDir, "update-ref", "refs/remotes/origin/main", headOid);
  git(metaWarnDir, "config", "branch.main.remote", "origin");
  git(metaWarnDir, "config", "branch.main.merge", "refs/heads/main");
  // detached HEAD へ移る（同じ OID なので remote ref から到達可 -> caution）
  git(metaWarnDir, "checkout", "--detach", headOid);

  // 9. 完全クリーン + 非ローカルリモート + 追跡済み -> safe!
  const cleanDir = makeUnityProject("p-safe");
  initGitRepo(cleanDir);
  git(cleanDir, "add", "Assets/keep.txt");
  git(cleanDir, "commit", "-m", "init");
  git(cleanDir, "remote", "add", "origin", "https://user:secret-token@example.com/user/p-safe.git");
  const cleanOid = git(cleanDir, "rev-parse", "HEAD");
  git(cleanDir, "update-ref", "refs/remotes/origin/main", cleanOid);
  git(cleanDir, "config", "branch.main.remote", "origin");
  git(cleanDir, "config", "branch.main.merge", "refs/heads/main");

  // 検査前の mtime / ファイル数記録（非改変検証）
  const beforeAssetsEntries = fs.readdirSync(path.join(cleanDir, "Assets"));
  const beforeGitIndexMtime = fs.statSync(path.join(cleanDir, ".git", "index")).mtimeMs;

  const report = await inspectAllProjectsSafety();

  // 非改変検証: Assets/Editor 等が作られていない・.git/index も変わっていない
  assert.deepEqual(fs.readdirSync(path.join(cleanDir, "Assets")), beforeAssetsEntries);
  assert.equal(fs.existsSync(path.join(cleanDir, "Assets", "Editor")), false);
  assert.equal(fs.statSync(path.join(cleanDir, ".git", "index")).mtimeMs, beforeGitIndexMtime);

  // 非 Unity フォルダ
  assert.ok(report.environment.nonUnityDirs.names.includes("plain-folder"));

  const byId = new Map(report.projects.map((p) => [p.projectId, p]));

  // p-not-git
  const pNotGit = byId.get("p-not-git")!;
  assert.equal(pNotGit.status, "unsafe");
  assert.equal(pNotGit.gitState, "not_git");
  assert.equal(pNotGit.rootInfo.hasGitignore, true);

  // p-unborn
  const pUnborn = byId.get("p-unborn")!;
  assert.equal(pUnborn.status, "unsafe");
  assert.equal(pUnborn.gitState, "unborn");

  // p-dirty
  const pDirty = byId.get("p-dirty")!;
  assert.equal(pDirty.status, "unsafe");
  assert.equal(pDirty.workingTree.staged, 1);
  assert.equal(pDirty.workingTree.unstaged, 1);
  assert.equal(pDirty.workingTree.untracked, 1);
  assert.equal(pDirty.stashes.count, 1);

  // p-unknown: refs/remotes 空は絶対に safe にせず unknown にする
  const pUnknown = byId.get("p-unknown")!;
  assert.equal(pUnknown.status, "unknown");
  assert.equal(pUnknown.branches[0].syncState, "unverifiable");

  // p-local-remote: ローカルパスリモートは unsafe、ローカル ref で未 push 0 に誤判定しない
  const pLocal = byId.get("p-local-remote")!;
  assert.equal(pLocal.status, "unsafe");
  assert.ok(pLocal.issues.some((i) => i.code === "remote_local_only"));
  assert.equal(pLocal.branches.find((b) => b.name === "main")?.syncState, "local_remote_only");
  assert.equal(pLocal.branches.find((b) => b.name === "feature-unpushed")?.syncState, "unverifiable");

  // p-symlink-nested: symlink 経由でも検出され、親リポの外側変更を自分の uncommitted にしない
  const pNested = byId.get("p-symlink-nested")!;
  assert.ok(pNested, "symlink の Unity プロジェクトも走査される");
  assert.equal(pNested.rootInfo.outsideProject, true);
  assert.equal(pNested.rootInfo.outerTracksProject, true);
  assert.equal(pNested.workingTree.staged + pNested.workingTree.unstaged, 0, "親フォルダの変更を誤帰属しない");

  // p-lfs-submod: submodule + lfs + detached head -> caution
  const pMetaWarn = byId.get("p-lfs-submod")!;
  assert.equal(pMetaWarn.status, "caution");
  assert.equal(pMetaWarn.hasSubmodules, true);
  assert.equal(pMetaWarn.hasLfs, true);
  assert.equal(pMetaWarn.head.detached, true);
  assert.equal(pMetaWarn.head.detachedReachable, true);

  // p-safe: safe + URL の秘密トークン伏字
  const pSafe = byId.get("p-safe")!;
  assert.equal(pSafe.status, "safe");
  assert.ok(!pSafe.remotes[0].pushUrl.includes("secret-token"), "URL のトークンは伏せる");
  assert.ok(pSafe.remotes[0].pushUrl.includes("***@"), "ユーザー情報伏字あり");

  // verifyProjectRemote の異常系: 存在しないリモート / ローカルパスリモート / - 始まり拒否
  await assert.rejects(
    verifyProjectRemote("p-safe", "--upload-pack=evil"),
    (e: unknown) => e instanceof CodedError && e.code === "migration_remote_not_found",
  );
  await assert.rejects(
    verifyProjectRemote("p-local-remote", "origin"),
    (e: unknown) => e instanceof CodedError && e.code === "migration_remote_local_only",
  );

  console.log("migration-safety: ok");
} finally {
  const { redis } = await import("../../packages/backend/src/redis.ts");
  redis.disconnect();
  fs.rmSync(tmp, { recursive: true, force: true });
}
