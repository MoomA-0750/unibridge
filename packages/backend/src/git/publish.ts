// ---------------------------------------------------------------------------
// 「リモートを作る」: Git のアカウント（accounts.ts）で、非公開のリポジトリを作り、origin を設定して push する
//
// ★購入素材を含むので、公開のリポジトリは作れない作りにする（入力に「公開」は無い）。
//   作った直後に、トークン無しで見えないことを確かめる。見えたら非公開へ直し、それでも見えれば失敗にする
// ★トークンは画面・ログ・git の設定に残さない。push は `remoteEnv`（環境変数でそのホストにだけ認証を付ける）で行い、
//   origin の URL にも認証は入れない。git の出力は載せる前にトークンを伏せる
// ---------------------------------------------------------------------------

import { spawn } from "child_process";
import { type GitAccount, ACCOUNT_CONFIG_KEY, ACCOUNT_ORIGIN_CONFIG_KEY, remoteEnv } from "./accounts.js";

export class PublishError extends Error {
  constructor(
    public code:
      | "no_commit"
      | "has_remote"
      | "repo_exists"
      | "token_rejected"
      | "api_failed"
      | "not_private"
      | "push_failed"
      | "invalid_name",
    message: string,
  ) {
    super(message);
  }
}

/** リポジトリ名（Gitea・GitHub に共通で通る範囲） */
export function isValidRepoName(name: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(name) && !name.endsWith(".git");
}

/** フォルダ名などから、リポジトリ名の初期値を作る */
export function suggestRepoName(folder: string): string {
  const s = folder.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[^A-Za-z0-9]+/, "").replace(/-+$/, "");
  return (s || "unity-project").slice(0, 100);
}

function apiBase(a: GitAccount): string {
  return a.kind === "github" ? "https://api.github.com" : `${a.baseUrl.replace(/\/+$/, "")}/api/v1`;
}

function authHeader(a: GitAccount): string {
  return a.kind === "github" ? `Bearer ${a.token}` : `token ${a.token}`;
}

export function redact(text: string, secrets: string[]): string {
  let out = text;
  for (const s of secrets) if (s && s.length >= 4) out = out.split(s).join("***");
  // Basic <base64> の形も伏せる
  return out.replace(/(Authorization:\s*Basic\s+)\S+/gi, "$1***").replace(/(https?:\/\/)[^/@\s]+@/g, "$1***@");
}

type CreatedRepo = { fullName: string; cloneUrl: string; htmlUrl: string; private: boolean };

/** 非公開のリポジトリを作る。Gitea は POST /user/repos、GitHub も同じ口 */
export async function createPrivateRepo(
  a: GitAccount,
  name: string,
  description: string,
  fetchImpl: typeof fetch = fetch,
): Promise<CreatedRepo> {
  if (!isValidRepoName(name)) throw new PublishError("invalid_name", `invalid repository name: ${name}`);
  let res: Response;
  try {
    res = await fetchImpl(`${apiBase(a)}/user/repos`, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        Authorization: authHeader(a),
        "User-Agent": "unibridge",
      },
      body: JSON.stringify({ name, description, private: true, auto_init: false }),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (e) {
    throw new PublishError("api_failed", `cannot reach ${a.baseUrl}: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (res.status === 401 || res.status === 403) {
    // Gitea は足りない scope を本文で教える（"required=[write:user], token scope=..."）。トークンそのものは含まない
    const detail = redact((await res.text().catch(() => "")).slice(0, 300), [a.token]);
    throw new PublishError("token_rejected", `${a.kind} refused the token (${res.status}); it needs permission to create repositories${detail ? `: ${detail}` : ""}`);
  }
  if (res.status === 409 || res.status === 422) {
    // Gitea: 409 = 同名あり。GitHub: 422 = 同名あり等
    throw new PublishError("repo_exists", `repository "${name}" already exists or the name is not allowed (${res.status})`);
  }
  if (!res.ok) throw new PublishError("api_failed", `${a.kind} API -> ${res.status}: ${redact((await res.text()).slice(0, 200), [a.token])}`);
  const r = (await res.json()) as { full_name: string; clone_url: string; html_url: string; private: boolean };
  return { fullName: r.full_name, cloneUrl: r.clone_url, htmlUrl: r.html_url, private: r.private };
}

/** 非公開へ直す（作った直後に見えてしまったときの保険） */
async function forcePrivate(a: GitAccount, fullName: string, fetchImpl: typeof fetch): Promise<void> {
  await fetchImpl(`${apiBase(a)}/repos/${fullName}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Authorization: authHeader(a), "User-Agent": "unibridge" },
    body: JSON.stringify({ private: true }),
    signal: AbortSignal.timeout(20_000),
  }).catch(() => undefined);
}

/**
 * トークン無し（匿名）で、そのリポジトリが見えないことを確かめる。見えなければ true。
 * API と、画面の URL の両方を見る（どちらかが 200 なら見えている）。
 * 匿名の 404（Gitea は非公開を 404 で隠す）・401・403 は「見えない」。通信できないときは確かめられないので例外にする
 */
export async function isHiddenAnonymously(a: GitAccount, fullName: string, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  const urls = [`${apiBase(a)}/repos/${fullName}`, `${a.kind === "github" ? "https://github.com" : a.baseUrl.replace(/\/+$/, "")}/${fullName}`];
  for (const u of urls) {
    const res = await fetchImpl(u, { headers: { "User-Agent": "unibridge" }, redirect: "manual", signal: AbortSignal.timeout(20_000) });
    // ログイン画面へのリダイレクト（302・303）は見えていない。200 だけが見えている
    if (res.status === 200) return false;
  }
  return true;
}

export type PushProgress = { phase: string; percent: number | null; line: string; overall?: number };

/** push の段階ごとの重み（全体を 0〜1 にする。転送（Writing）が大半） */
const PUSH_WEIGHTS: Record<string, [number, number]> = {
  "Enumerating objects": [0, 0.03],
  "Counting objects": [0.03, 0.08],
  "Compressing objects": [0.08, 0.25],
  "Writing objects": [0.25, 1],
};

/** git push の進み具合の行（"Writing objects:  45% (900/2000), 800 MiB | 20 MiB/s"）を読む */
export function parseProgress(line: string): PushProgress | null {
  const m = /^(Enumerating objects|Counting objects|Compressing objects|Writing objects|Delta compression|remote: [A-Za-z ]+):?\s+(\d+)%/.exec(line.trim());
  if (!m) return null;
  const percent = Number(m[2]);
  const w = PUSH_WEIGHTS[m[1]];
  return { phase: m[1].replace(/^remote:\s*/, ""), percent, line: line.trim(), ...(w ? { overall: w[0] + (w[1] - w[0]) * (percent / 100) } : {}) };
}

/**
 * origin へ push する（進み具合を onProgress へ）。`--progress` を付けると、端末でなくても進み具合が stderr に出る。
 * 通信が 3 分止まれば git 自身が諦める（lowSpeedTime）。ほか、失敗の文はトークンを伏せて返す
 */
export function pushWithProgress(
  cwd: string,
  env: NodeJS.ProcessEnv,
  branch: string,
  onProgress: (p: PushProgress) => void,
  secrets: string[],
  remote = "origin",
  setUpstream = true,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const args = [
      "-c", "http.lowSpeedLimit=1000",
      "-c", "http.lowSpeedTime=180",
      "-c", "http.postBuffer=524288000",
      "push", "--progress", ...(setUpstream ? ["-u"] : []), remote, branch,
    ];
    const child = spawn("git", args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let tail = "";
    let buf = "";
    const onData = (chunk: Buffer) => {
      buf += chunk.toString("utf-8");
      // 進み具合は \r で上書きされる。\r と \n の両方で区切る
      const parts = buf.split(/[\r\n]+/);
      buf = parts.pop() ?? "";
      for (const raw of parts) {
        const line = redact(raw, secrets);
        if (!line.trim()) continue;
        tail = (tail + "\n" + line).slice(-2000);
        const p = parseProgress(line);
        if (p) onProgress(p);
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("error", (e) => reject(new PublishError("push_failed", redact(e.message, secrets))));
    child.on("close", (code) => {
      if (buf.trim()) tail = (tail + "\n" + redact(buf, secrets)).slice(-2000);
      if (code === 0) resolve(tail.trim());
      else reject(new PublishError("push_failed", `git push failed (exit ${code}): ${tail.trim().slice(-600)}`));
    });
  });
}

async function gitRun(cwd: string, args: string[]): Promise<string> {
  const { execFile } = await import("child_process");
  return new Promise((resolve, reject) => {
    execFile("git", args, { cwd }, (err, stdout, stderr) => (err ? reject(new Error(String(stderr || err.message))) : resolve(String(stdout).trim())));
  });
}

/** overall: 操作全体の進み（0〜1）。タスク欄・Git パネルのバーに使う */
export type PublishEvent =
  | { step: "create" | "verify" | "remote"; overall: number }
  | { step: "push"; progress?: PushProgress; overall: number }
  | { step: "check-anonymous"; overall: number };

export type PublishResult = { fullName: string; htmlUrl: string; cloneUrl: string; branch: string; hiddenAnonymously: true };

/**
 * 1操作: 作る → 非公開を確かめる → origin を設定 → push → 匿名で見えないことをもう一度確かめる
 * 失敗の扱い: 作ったあとで失敗しても、リポジトリ（非公開）と origin は残す。直したあと「Push」で続きから送れる
 */
export async function publishRepo(opts: {
  cwd: string;
  account: GitAccount;
  name: string;
  description: string;
  branch: string;
  onEvent: (e: PublishEvent) => void;
  fetchImpl?: typeof fetch;
}): Promise<PublishResult> {
  const { cwd, account, name, branch, onEvent } = opts;
  const f = opts.fetchImpl ?? fetch;
  const secrets = [account.token, Buffer.from(`${account.username || (account.kind === "github" ? "x-access-token" : "oauth2")}:${account.token}`).toString("base64")];

  // 事前: 送れるコミットがあるか・origin が空か
  try {
    await gitRun(cwd, ["rev-parse", "--verify", "HEAD"]);
  } catch {
    throw new PublishError("no_commit", "there is no commit to push yet");
  }
  const remotes = (await gitRun(cwd, ["remote"])).split("\n").filter(Boolean);
  if (remotes.includes("origin")) throw new PublishError("has_remote", "origin is already set");

  onEvent({ step: "create", overall: 0.01 });
  const repo = await createPrivateRepo(account, name, opts.description, f);

  onEvent({ step: "verify", overall: 0.03 });
  if (!repo.private) {
    await forcePrivate(account, repo.fullName, f);
    throw new PublishError("not_private", `the created repository ${repo.fullName} came back as public; asked the server to make it private — check it on the site before going on`);
  }
  if (!(await isHiddenAnonymously(account, repo.fullName, f))) {
    await forcePrivate(account, repo.fullName, f);
    throw new PublishError("not_private", `${repo.fullName} was visible without a token; asked the server to make it private — check it on the site before going on`);
  }

  onEvent({ step: "remote", overall: 0.04 });
  // 認証は URL に入れない（トークンを git の設定に残さない）
  await gitRun(cwd, ["remote", "add", "origin", repo.cloneUrl]);
  await gitRun(cwd, ["config", ACCOUNT_CONFIG_KEY, account.id]);
  try {
    const u = new URL(repo.cloneUrl);
    await gitRun(cwd, ["config", ACCOUNT_ORIGIN_CONFIG_KEY, `${u.protocol}//${u.host}`]);
  } catch {
    // file:// など（試験）。ホストの印は要らない
  }

  onEvent({ step: "push", overall: 0.05 });
  const env = await remoteEnv(cwd, "origin");
  await pushWithProgress(cwd, env, branch, (progress) => onEvent({ step: "push", progress, overall: 0.05 + 0.9 * (progress.overall ?? 0) }), secrets);

  onEvent({ step: "check-anonymous", overall: 0.97 });
  if (!(await isHiddenAnonymously(account, repo.fullName, f))) {
    await forcePrivate(account, repo.fullName, f);
    throw new PublishError("not_private", `${repo.fullName} became visible without a token after the push; asked the server to make it private`);
  }
  return { fullName: repo.fullName, htmlUrl: repo.htmlUrl, cloneUrl: repo.cloneUrl, branch, hiddenAnonymously: true };
}
