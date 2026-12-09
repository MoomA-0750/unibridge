import { Hono } from "hono";
import { addGitAccount, gitAccount, listGitAccounts, listGitRepos, removeGitAccount, repoKind, viewOf } from "../git/accounts.js";
import { runOperation } from "../operations.js";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { CodedError } from "../api-errors.js";
import * as local from "../git/local.js";
import * as gitea from "../git/gitea.js";
import { pushLog } from "../logs/bus.js";
import { getCurrentProject, ProjectNotOpenError } from "../projects/manager.js";
import { stopUnityDaemon } from "../unity/process.js";
import { operationSSE } from "../operations.js";
import { isValidRepoName, publishRepo, PublishError, redact } from "../git/publish.js";
import { requireCurrentProjectPath } from "../projects/manager.js";

// ---------------------------------------------------------------------------
// /api/git
//
// ローカル操作 (git CLI)  → /api/git/local/*
// Gitea リモート操作      → /api/git/remote/*
// ---------------------------------------------------------------------------

export const gitRouter = new Hono();

/** ブランチ・リモートの名前（`-` で始まる名前などはオプションとして読まれるので断る。git/local.ts） */
const refName = z.string().min(1).refine(local.isValidRefName, { message: "invalid branch/remote name" });

/** 数のクエリ（数でなければ既定値。★ 2026-11-15: Number("x") の NaN がそのまま git に渡っていた） */
function intQuery(raw: string | undefined, def: number, min: number, max: number): number {
  const n = raw === undefined ? NaN : Math.trunc(Number(raw));
  return Number.isFinite(n) ? Math.min(Math.max(n, min), max) : def;
}

// ProjectNotOpenError を 409 に変換するミドルウェア
gitRouter.onError((err, c) => {
  if (
    err instanceof ProjectNotOpenError ||
    err instanceof local.AlreadyGitRepoError ||
    err instanceof local.OuterRepoTracksProjectError
  ) {
    // 文面はfrontendが訳す。ここはコードと値を返すだけ
    return c.json(err.body(), 409);
  }
  // 呼び方の間違い（owner/repo が決まらない）。壊れているのではないので400
  if (err instanceof CodedError && err.code === "gitea_owner_repo_unresolved") {
    return c.json(err.body(), 400);
  }
  // Gitの失敗（衝突・認証・非fast-forward）は理由が本体なので集約ログに残す
  pushLog("git", `[失敗] ${err instanceof Error ? err.message : String(err)}`, "error");
  throw err;
});

// ---------------------------------------------------------------------------
// ヘルパー: owner/repo をクエリパラメータまたは git remote から解決する
// クエリで明示された場合はそちらを優先し、省略時は origin URL から自動検出する
// ---------------------------------------------------------------------------
async function resolveOwnerRepo(
  ownerQ: string | undefined,
  repoQ: string | undefined
): Promise<{ owner: string; repo: string }> {
  if (ownerQ && repoQ) return { owner: ownerQ, repo: repoQ };

  const detected = await local.detectGiteaRepo();
  if (!detected) {
    // **素の Error にしない。** 投げっぱなしだと Hono が 500 にしてしまい、
    // 「backend側で処理に失敗しました」としか出ない（＝呼び方の間違いなのに
    // 壊れたように見える）。Phase 0 から申し送られていた既知課題
    throw new CodedError("gitea_owner_repo_unresolved");
  }
  return { owner: detected.owner, repo: detected.repo };
}

// ============================================================
// ローカル git 操作
// ============================================================

/**
 * GET /api/git/local/status
 * 変更ファイル一覧 + 現在のブランチ + リモート一覧
 */
gitRouter.get("/local/status", async (c) => {
  // Gitでないプロジェクトはエラーではない。ここで弾かないとgit CLIの失敗が
  // そのまま500になり、画面には「backend側で処理に失敗しました」としか出ない
  // **プロジェクト未選択と「Gitリポジトリでない」は別の状態。**
  // 今までは前者でも `isRepo: false` を返していたので、画面には
  // 「Gitリポジトリではありません」と出ていた（何も選んでいないだけなのに）。
  // 「Gitリポジトリを作る」を出すようになった以上、押しても作れない状態を
  // 作れる状態と混ぜられない
  if (!getCurrentProject()) {
    return c.json({
      projectOpen: false,
      isRepo: false,
      branch: null,
      remotes: [],
      files: [],
      root: null,
      rootOutsideProject: false,
      hasGitignore: false,
    });
  }

  if (!(await local.isGitRepo())) {
    // `hasGitignore` は「Gitリポジトリを作る」を押す**前に**、
    // .gitignore を作るのか既にあるものを使うのかを画面で言うために返す
    return c.json({
      projectOpen: true,
      isRepo: false,
      branch: null,
      remotes: [],
      files: [],
      root: null,
      rootOutsideProject: false,
      hasGitignore: local.hasGitignore(),
    });
  }
  const [files, branch, remotes, rootInfo] = await Promise.all([
    local.localStatus(),
    local.currentBranch(),
    local.localRemotes(),
    // プロジェクトの外側のリポジトリを見ていることがある（`local.gitRootInfo` 参照）
    local.gitRootInfo(),
  ]);

  // 外側を見ている時だけ、「このプロジェクトにリポジトリを作れるか」も返す。
  // 作れるかどうかは**外側がこのプロジェクトを追跡しているか**で決まる
  // （`local.outerRepoTracksProject` の実測を参照）
  const [outerTracksProject, outerIgnoresProject] = rootInfo.outsideProject
    ? await Promise.all([
        local.outerRepoTracksProject(),
        local.outerRepoIgnoresProject(),
      ])
    : [false, false];

  return c.json({
    projectOpen: true,
    isRepo: true,
    branch,
    remotes,
    files,
    root: rootInfo.root,
    rootOutsideProject: rootInfo.outsideProject,
    outerTracksProject,
    outerIgnoresProject,
  });
});

/**
 * POST /api/git/local/init
 * プロジェクトをGit管理下に置く（`git init` ＋ Unity向けの `.gitignore`）
 */
gitRouter.post("/local/init", async (c) => {
  const result = await local.localInit();
  pushLog(
    "git",
    `[git] init (ブランチ: ${result.branch}) / .gitignore: ` +
      (result.gitignore === "created" ? "作成" : "すでにあるので触っていない")
  );
  return c.json(result);
});

/**
 * GET /api/git/local/log?limit=30
 * ローカルコミット履歴
 */
gitRouter.get("/local/log", async (c) => {
  const limit = intQuery(c.req.query("limit"), 30, 1, 200);
  const commits = await local.localLog(limit);
  return c.json({ commits });
});

/**
 * GET /api/git/local/branches
 * ローカル + リモートブランチ一覧
 */
gitRouter.get("/local/branches", async (c) => {
  // status と同じ理由でGitでないプロジェクトは空で返す（画面は status の
  // isRepo=false を見て「Gitリポジトリではない」旨を出す）
  if (!(await local.isGitRepo())) return c.json({ isRepo: false, branches: [] });
  const branches = await local.localBranches();
  return c.json({ isRepo: true, branches });
});

/**
 * GET /api/git/local/diff?file=Assets/foo.unity&staged=false&context=3
 * ファイル diff（全体または個別ファイル）
 */
gitRouter.get("/local/diff", async (c) => {
  const filePath = c.req.query("file");
  const staged = c.req.query("staged") === "true";
  const context = intQuery(c.req.query("context"), 3, 0, 1000);

  const [patch, stat] = await Promise.all([
    local.localDiff({ filePath, staged, context }),
    local.localDiffStat(staged),
  ]);

  return c.json({ patch, stat });
});

/**
 * POST /api/git/local/checkout
 * ブランチをチェックアウト（create=true で新規作成）
 */
gitRouter.post(
  "/local/checkout",
  zValidator("json", z.object({
    branch: refName,
    create: z.boolean().optional(),
  })),
  async (c) => {
    const { branch, create = false } = c.req.valid("json");
    // ★Git の操作は記録つき・1つずつ（`operations.ts`）。更新すると作業中を忘れて押し直せ、index.lock で落ちた
    return runOperation(c, "git", `checkout ${branch}`, async () => {
      pushLog("git", `[git] checkout ${create ? "-b " : ""}${branch}`);
      await local.localCheckout(branch, create);
      void stopUnityDaemon("チェックアウトでプロジェクトの内容が変わったため");
      return { branch, created: create };
    });
  }
);

/**
 * POST /api/git/local/stage
 * ファイルをステージ（git add）
 */
gitRouter.post(
  "/local/stage",
  zValidator("json", z.object({
    files: z.array(z.string().min(1)).min(1),
  })),
  async (c) => {
    const { files } = c.req.valid("json");
    await local.localAdd(files);
    pushLog("git", `[git] add ${files.length}件: ${files.join(" ")}`);
    return c.json({ staged: files });
  }
);

/**
 * POST /api/git/local/commit
 * ステージ済みファイルをコミット
 */
gitRouter.post(
  "/local/commit",
  zValidator("json", z.object({
    message: z.string().min(1),
    /** 省略時はすでにステージ済みのものをコミット。指定時は add → commit を一括実行 */
    files: z.array(z.string()).optional(),
  })),
  async (c) => {
    const { message, files } = c.req.valid("json");
    return runOperation(c, "git", "commit", async () => {
      if (files && files.length > 0) {
        await local.localAdd(files);
      }
      const { hash } = await local.localCommit(message);
      pushLog("git", `[git] commit ${hash}: ${message}`);
      return { hash, message };
    });
  }
);

/**
 * POST /api/git/local/push
 * リモートに push
 */
gitRouter.post(
  "/local/push",
  zValidator("json", z.object({
    remote: refName.optional(),
    branch: refName.optional(),
  })),
  async (c) => {
    const { remote = "origin", branch } = c.req.valid("json");
    return runOperation(c, "git", "push", async (report) => {
      pushLog("git", `[git] push ${remote}${branch ? ` ${branch}` : ""}`);
      const output = await local.localPush(remote, branch, (p) => report({ step: "push", progress: p, overall: p.overall ?? 0 }));
      pushLog("git", output);
      return { output };
    });
  }
);

/**
 * POST /api/git/local/pull
 * リモートから pull
 */
gitRouter.post(
  "/local/pull",
  zValidator("json", z.object({
    remote: refName.optional(),
    branch: refName.optional(),
  })),
  async (c) => {
    const { remote = "origin", branch } = c.req.valid("json");
    return runOperation(c, "git", "pull", async () => {
      pushLog("git", `[git] pull ${remote}${branch ? ` ${branch}` : ""}`);
      const output = await local.localPull(remote, branch);
      pushLog("git", output);
      void stopUnityDaemon("git pull でプロジェクトが更新されたため");
      return { output };
    });
  }
);

// ============================================================
// Gitea リモート操作
// ============================================================

/**
 * GET /api/git/remote/ping
 * Gitea への疎通確認（トークン検証）
 */
gitRouter.get("/remote/ping", async (c) => {
  try {
    const user = await gitea.getAuthenticatedUser();
    return c.json({ ok: true, user });
  } catch (e) {
    return c.json({ ok: false, error: String(e) }, 502);
  }
});

/**
 * GET /api/git/remote/repo?owner=x&repo=y  (owner/repo 省略時は自動検出)
 * リポジトリ情報
 */
gitRouter.get("/remote/repo", async (c) => {
  const { owner, repo } = await resolveOwnerRepo(
    c.req.query("owner"), c.req.query("repo")
  );
  const data = await gitea.getRepo(owner, repo);
  return c.json({ _resolved: { owner, repo }, ...data });
});

/**
 * GET /api/git/remote/branches?owner=x&repo=y  (省略可)
 * Gitea のブランチ一覧
 */
gitRouter.get("/remote/branches", async (c) => {
  const { owner, repo } = await resolveOwnerRepo(
    c.req.query("owner"), c.req.query("repo")
  );
  const branches = await gitea.getBranches(owner, repo);
  return c.json({ owner, repo, branches });
});

/**
 * GET /api/git/remote/commits?branch=main&limit=30  (owner/repo 省略可)
 * Gitea のコミット履歴
 */
gitRouter.get("/remote/commits", async (c) => {
  const { owner, repo } = await resolveOwnerRepo(
    c.req.query("owner"), c.req.query("repo")
  );
  const branch = c.req.query("branch");
  const limit = intQuery(c.req.query("limit"), 30, 1, 200);
  const commits = await gitea.getCommits(owner, repo, { branch, limit });
  return c.json({ owner, repo, commits });
});

/**
 * GET /api/git/remote/file?path=Assets/foo.unity&ref=main  (owner/repo 省略可)
 * Gitea からファイル内容を取得
 */
gitRouter.get("/remote/file", async (c) => {
  const path = c.req.query("path");
  if (!path) return c.json({ error: "path is required" }, 400);

  const { owner, repo } = await resolveOwnerRepo(
    c.req.query("owner"), c.req.query("repo")
  );
  const ref = c.req.query("ref");
  const file = await gitea.getFileContent(owner, repo, path, ref);
  return c.json({ owner, repo, ...file });
});

/**
 * PUT /api/git/remote/file
 * Gitea 上のファイルを更新してコミット（owner/repo 省略可）
 */
gitRouter.put(
  "/remote/file",
  zValidator("json", z.object({
    owner: z.string().optional(),
    repo: z.string().optional(),
    filePath: z.string(),
    content: z.string(),
    message: z.string().min(1),
    sha: z.string(),
    branch: z.string().optional(),
    authorName: z.string().optional(),
    authorEmail: z.string().optional(),
  })),
  async (c) => {
    const body = c.req.valid("json");
    const { owner, repo } = await resolveOwnerRepo(body.owner, body.repo);
    const result = await gitea.updateFile({ ...body, owner, repo });
    return c.json(result);
  }
);

/**
 * GET /api/git/remote/prs?state=open  (owner/repo 省略可)
 * Pull Request 一覧
 */
gitRouter.get("/remote/prs", async (c) => {
  const { owner, repo } = await resolveOwnerRepo(
    c.req.query("owner"), c.req.query("repo")
  );
  const state = (c.req.query("state") ?? "open") as "open" | "closed" | "all";
  const prs = await gitea.getPullRequests(owner, repo, state);
  return c.json({ owner, repo, prs });
});

/**
 * POST /api/git/remote/prs
 * Pull Request を作成（owner/repo 省略可）
 */
gitRouter.post(
  "/remote/prs",
  zValidator("json", z.object({
    owner: z.string().optional(),
    repo: z.string().optional(),
    title: z.string().min(1),
    body: z.string().optional(),
    head: z.string().min(1),
    base: z.string().min(1),
  })),
  async (c) => {
    const body = c.req.valid("json");
    const { owner, repo } = await resolveOwnerRepo(body.owner, body.repo);
    const pr = await gitea.createPullRequest({ ...body, owner, repo });
    return c.json(pr);
  }
);

// ---------------------------------------------------------------------------
// Git のアカウント（git/accounts.ts）。トークンは返さない
//   GET    /accounts            … 一覧
//   POST   /accounts            … 登録 { kind: github|gitea, baseUrl?, token }（トークンでログインできるか確かめる）
//   DELETE /accounts/:id        … 外す（GITEA_TOKEN の分は外せない）
//   GET    /accounts/:id/repos  … 見られるリポジトリ（?q= で名前を絞る）
//   POST   /accounts/:id/repo-kinds … 中身から見た種類（アバター・ワールド・Unity・それ以外）{ repos: [{fullName, updatedAt}] }
// ---------------------------------------------------------------------------

gitRouter.get("/accounts", (c) => c.json({ accounts: listGitAccounts().map(viewOf) }));

gitRouter.post(
  "/accounts",
  zValidator(
    "json",
    z.object({
      kind: z.enum(["github", "gitea"]),
      baseUrl: z.string().max(300).optional(),
      token: z.string().min(1).max(500),
    }),
  ),
  async (c) => {
    try {
      const a = await addGitAccount(c.req.valid("json"));
      return c.json({ account: viewOf(a) }, 201);
    } catch (e) {
      return c.json({ error: e instanceof Error ? e.message : String(e) }, 400);
    }
  },
);

gitRouter.delete("/accounts/:id", (c) => {
  if (!removeGitAccount(c.req.param("id"))) return c.json({ error: "no such account (GITEA_TOKEN accounts are set in .env)" }, 404);
  return c.json({ ok: true });
});

gitRouter.get("/accounts/:id/repos", async (c) => {
  const a = gitAccount(c.req.param("id"));
  if (!a) return c.json({ error: "no such account" }, 404);
  try {
    return c.json({ repos: await listGitRepos(a, c.req.query("q")) });
  } catch (e) {
    return c.json({ error: e instanceof Error ? e.message : String(e) }, 502);
  }
});

gitRouter.post(
  "/accounts/:id/repo-kinds",
  zValidator("json", z.object({ repos: z.array(z.object({ fullName: z.string().min(1).max(300), updatedAt: z.string().max(60).optional() })).max(100) })),
  async (c) => {
    const a = gitAccount(c.req.param("id"));
    if (!a) return c.json({ error: "no such account" }, 404);
    const list = c.req.valid("json").repos;
    const kinds: Record<string, unknown> = {};
    // 1件に3〜4回 API を聞くので、同時に聞くのは6件まで
    let next = 0;
    await Promise.all(
      Array.from({ length: Math.min(6, list.length) }, async () => {
        while (next < list.length) {
          const r = list[next++];
          kinds[r.fullName] = await repoKind(a, r.fullName, r.updatedAt);
        }
      }),
    );
    return c.json({ kinds });
  },
);

// ---------------------------------------------------------------------------
// POST /api/git/publish — 「リモートを作る」（SSE）
//   非公開のリポジトリを作る → 非公開を確かめる → origin を設定 → push → 匿名で見えないことを確かめる
//   body: { accountId, name, description? }。公開で作る指定は無い（購入素材を含むため）
//   イベント: step { step, progress? } … 進み具合 / done { success, ...結果 | code, error }
// ---------------------------------------------------------------------------

gitRouter.post(
  "/publish",
  zValidator(
    "json",
    z.object({
      accountId: z.string().min(1),
      name: z.string().min(1).max(100).refine(isValidRepoName, { message: "invalid repository name" }),
      description: z.string().max(300).optional(),
    }),
  ),
  async (c) => {
    const { accountId, name, description = "" } = c.req.valid("json");
    const account = gitAccount(accountId);
    if (!account) return c.json({ error: "no such account" }, 404);
    const cwd = requireCurrentProjectPath();
    // 外側のリポジトリを見ているときは、そこへ origin を足してしまうので作らない
    if (!(await local.isGitRepo()) || (await local.gitRootInfo()).outsideProject) {
      return c.json({ error: "this project has no git repository of its own", code: "not_own_repo" }, 409);
    }
    return operationSSE(c, "git", `publish ${name}`, async (stream) => {
      const secrets = [account.token];
      try {
        const branch = await local.currentBranch();
        pushLog("git", `[git] リモートを作る: ${account.kind} ${account.baseUrl} / ${name}（非公開）`);
        const result = await publishRepo({
          cwd,
          account,
          name,
          description,
          branch,
          onEvent: (e) => {
            void stream.writeSSE({ event: "step", data: JSON.stringify(e) });
          },
        });
        pushLog("git", `[git] リモートを作って push しました: ${result.fullName}（匿名では見えないことを確認）`);
        await stream.writeSSE({ event: "done", data: JSON.stringify({ success: true, ...result }) });
      } catch (e) {
        const code = e instanceof PublishError ? e.code : "push_failed";
        const msg = redact(e instanceof Error ? e.message : String(e), secrets);
        pushLog("git", `[失敗] リモートを作る: ${msg}`, "error");
        await stream.writeSSE({ event: "done", data: JSON.stringify({ success: false, code, error: msg }) });
      }
    });
  },
);
