// ---------------------------------------------------------------------------
// Git のアカウント（GitHub・Gitea）。画面から登録し、リポジトリの一覧・クローン・pull・push に使う
//
// ★画面から GitHub・Gitea のリポジトリを取り込みたい（2026-11-14、本人の要望）。tofu の git には
//   資格情報マネージャーに Gitea の資格情報があるが、backend からは読めないことがある（ssh の鍵で入った
//   ときは Windows が開かない）ので、unibridge 自身にアクセストークンを登録する。
//   GITEA_TOKEN（Git パネルの Gitea の機能が使う）は、そのまま1つ目のアカウントとして出す。
//
// トークンは `~/.unibridge/git-accounts.json` に置き（Linux・Mac では本人だけが読める）、画面には返さない。
// git には、そのホストへの通信にだけ効く設定（http.<url>.extraHeader）を **環境変数で** 渡す
// （GIT_CONFIG_COUNT。コマンドの引数に出すと他のプロセスから見え、リポジトリの設定に書くとファイルに残る）
// ---------------------------------------------------------------------------

import fs from "fs";
import path from "path";
import crypto from "crypto";
import { config } from "../config.js";

export type GitAccountKind = "github" | "gitea";

export type GitAccount = {
  id: string;
  kind: GitAccountKind;
  /** GitHub は https://github.com。Gitea はその URL（http://gitea.home.example:3000 など） */
  baseUrl: string;
  username: string;
  token: string;
  /** settings: 画面から登録 / env: GITEA_TOKEN */
  source: "settings" | "env";
};

export type GitAccountView = Omit<GitAccount, "token">;

export type GitRepo = {
  fullName: string;
  cloneUrl: string;
  private: boolean;
  description: string;
  updatedAt: string;
  defaultBranch: string;
};

function storePath(): string {
  return path.join(config.configDir, "git-accounts.json");
}

function readStored(): GitAccount[] {
  try {
    const list = JSON.parse(fs.readFileSync(storePath(), "utf-8")) as GitAccount[];
    return Array.isArray(list) ? list.filter((a) => a && a.id && a.token) : [];
  } catch {
    return [];
  }
}

function writeStored(list: GitAccount[]): void {
  fs.mkdirSync(path.dirname(storePath()), { recursive: true });
  fs.writeFileSync(storePath(), JSON.stringify(list, null, 2), { mode: 0o600 });
  try {
    fs.chmodSync(storePath(), 0o600);
  } catch {
    // Windows では効かない（本人のプロファイルの下なので、ほかの利用者からは読めない）
  }
}

function normalizeBase(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

function envAccount(): GitAccount | null {
  if (!config.giteaToken) return null;
  return {
    id: "env-gitea",
    kind: "gitea",
    baseUrl: normalizeBase(config.giteaBaseUrl),
    username: "",
    token: config.giteaToken,
    source: "env",
  };
}

export function listGitAccounts(): GitAccount[] {
  const env = envAccount();
  return [...(env ? [env] : []), ...readStored()];
}

export function viewOf(a: GitAccount): GitAccountView {
  const { token: _token, ...rest } = a;
  return rest;
}

function apiBase(a: Pick<GitAccount, "kind" | "baseUrl">): string {
  return a.kind === "github" ? "https://api.github.com" : `${normalizeBase(a.baseUrl)}/api/v1`;
}

async function apiGet<T>(a: Pick<GitAccount, "kind" | "baseUrl" | "token">, pathname: string): Promise<T> {
  const res = await fetch(`${apiBase(a)}${pathname}`, {
    headers: {
      Accept: "application/json",
      Authorization: a.kind === "github" ? `Bearer ${a.token}` : `token ${a.token}`,
      "User-Agent": "unibridge",
    },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`${a.kind} API ${pathname} -> ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return (await res.json()) as T;
}

/** 登録する。トークンでログインできるかを確かめ、利用者名を引いてから控える */
export async function addGitAccount(input: { kind: GitAccountKind; baseUrl?: string; token: string }): Promise<GitAccount> {
  const baseUrl = input.kind === "github" ? "https://github.com" : normalizeBase(input.baseUrl ?? "");
  if (input.kind === "gitea" && !/^https?:\/\//.test(baseUrl)) throw new Error("Gitea needs its URL (http://host:port)");
  const probe = { kind: input.kind, baseUrl, token: input.token.trim() };
  const me = await apiGet<{ login?: string; username?: string }>(probe, "/user");
  const username = me.login ?? me.username ?? "";
  if (!username) throw new Error("The token did not return a user");
  const account: GitAccount = { id: crypto.randomBytes(6).toString("hex"), ...probe, username, source: "settings" };
  const list = readStored().filter((a) => !(a.kind === account.kind && a.baseUrl === account.baseUrl && a.username === account.username));
  writeStored([...list, account]);
  return account;
}

export function removeGitAccount(id: string): boolean {
  const list = readStored();
  const next = list.filter((a) => a.id !== id);
  if (next.length === list.length) return false;
  writeStored(next);
  return true;
}

export function gitAccount(id: string): GitAccount | null {
  return listGitAccounts().find((a) => a.id === id) ?? null;
}

/** 自分が見られるリポジトリ（新しく更新した順）。q があれば名前で絞る */
export async function listGitRepos(a: GitAccount, q?: string): Promise<GitRepo[]> {
  const query = (q ?? "").trim().toLowerCase();
  if (a.kind === "github") {
    const repos = await apiGet<
      { full_name: string; clone_url: string; private: boolean; description: string | null; pushed_at: string; default_branch: string }[]
    >(a, "/user/repos?per_page=100&sort=pushed&affiliation=owner,collaborator,organization_member");
    return repos
      .filter((r) => !query || r.full_name.toLowerCase().includes(query))
      .map((r) => ({
        fullName: r.full_name,
        cloneUrl: r.clone_url,
        private: r.private,
        description: r.description ?? "",
        updatedAt: r.pushed_at,
        defaultBranch: r.default_branch,
      }));
  }
  const res = await apiGet<{
    data?: { full_name: string; clone_url: string; private: boolean; description: string; updated_at: string; default_branch: string }[];
  }>(a, `/repos/search?limit=50&sort=updated&order=desc${query ? `&q=${encodeURIComponent(query)}` : ""}`);
  return (res.data ?? []).map((r) => ({
    fullName: r.full_name,
    cloneUrl: r.clone_url,
    private: r.private,
    description: r.description ?? "",
    updatedAt: r.updated_at,
    defaultBranch: r.default_branch,
  }));
}

/**
 * リポジトリの中身から見た種類。avatar / world: VRChat の SDK（Packages/vpm-manifest.json か
 * Packages/manifest.json、Packages/ の下のフォルダ）、unity: Unity のプロジェクトだが SDK が無い、
 * other: Unity のプロジェクトではない（ProjectSettings/ProjectVersion.txt が無い）、unknown: 読めなかった
 */
export type RepoKind = { kind: "avatar" | "world" | "unity" | "other" | "unknown"; unityVersion: string | null };

/** リポジトリのファイルを読む（無ければ null）。中身の API は GitHub と Gitea で同じ形 */
async function repoFile(a: GitAccount, fullName: string, filePath: string): Promise<string | null> {
  const url = `${apiBase(a)}/repos/${fullName.split("/").map(encodeURIComponent).join("/")}/contents/${filePath}`;
  const res = await fetch(url, {
    headers: {
      Accept: "application/json",
      Authorization: a.kind === "github" ? `Bearer ${a.token}` : `token ${a.token}`,
      "User-Agent": "unibridge",
    },
    signal: AbortSignal.timeout(15_000),
  });
  // 404: 無い。409: 空のリポジトリ（GitHub）
  if (res.status === 404 || res.status === 409) return null;
  if (!res.ok) throw new Error(`${a.kind} API contents ${filePath} -> ${res.status}`);
  const body = (await res.json()) as { content?: string; encoding?: string } | { name: string }[];
  if (Array.isArray(body)) return JSON.stringify(body.map((e) => e.name));
  if (body.encoding === "base64" && typeof body.content === "string") return Buffer.from(body.content, "base64").toString("utf-8");
  return body.content ?? "";
}

/** 調べた結果の控え（同じリポジトリは、更新されるまで聞き直さない） */
const kindCache = new Map<string, { updatedAt: string; kind: RepoKind }>();

export async function repoKind(a: GitAccount, fullName: string, updatedAt = ""): Promise<RepoKind> {
  const cacheKey = `${a.id}:${fullName}`;
  const hit = kindCache.get(cacheKey);
  if (hit && hit.updatedAt === updatedAt) return hit.kind;
  let kind: RepoKind;
  try {
    const version = await repoFile(a, fullName, "ProjectSettings/ProjectVersion.txt");
    if (version === null) {
      kind = { kind: "other", unityVersion: null };
    } else {
      const unityVersion = /m_EditorVersion:\s*(\S+)/.exec(version)?.[1] ?? null;
      const [vpm, manifest] = await Promise.all([
        repoFile(a, fullName, "Packages/vpm-manifest.json"),
        repoFile(a, fullName, "Packages/manifest.json"),
      ]);
      let text = `${vpm ?? ""}\n${manifest ?? ""}`;
      // VCC 以前の作り方などで、SDK を Packages/ の下にそのまま置いていることもある
      if (!/com\.vrchat\.(avatars|worlds)/.test(text)) text += `\n${(await repoFile(a, fullName, "Packages")) ?? ""}`;
      // ワールドの SDK もアバターの SDK も com.vrchat.base を連れてくるので、avatars・worlds で見分ける
      const sdk = /com\.vrchat\.worlds/.test(text) ? "world" : /com\.vrchat\.avatars/.test(text) ? "avatar" : "unity";
      kind = { kind: sdk, unityVersion };
    }
  } catch {
    return { kind: "unknown", unityVersion: null };
  }
  kindCache.set(cacheKey, { updatedAt, kind });
  return kind;
}

function originOf(url: string): string | null {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.host}`;
  } catch {
    return null;
  }
}

/** その URL（https / http のリモート）に使うアカウント（ホストが合うもの。指定があればそれ） */
export function accountForUrl(url: string, accountId?: string): GitAccount | null {
  if (accountId) return gitAccount(accountId);
  const origin = originOf(url);
  if (!origin) return null;
  return listGitAccounts().find((a) => originOf(a.baseUrl) === origin) ?? null;
}

/**
 * git に渡す環境変数（そのアカウントのホストへの通信にだけ認証を付ける）。アカウントが無ければ空。
 * ★対話の窓・入力待ちを出さない（backend から動かす git が、資格情報の窓を出して止まらないように）
 */
export function gitAuthEnv(account: GitAccount | null, alsoUrl?: string): NodeJS.ProcessEnv {
  const quiet = { GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" };
  if (!account) return quiet;
  // ★Gitea が返すクローンの URL は Gitea の ROOT_URL のホストで、登録した URL（Tailscale の IP など）と
  //   違うことがある。使う URL のホストにも付ける
  const origins = [...new Set([originOf(account.baseUrl), alsoUrl ? originOf(alsoUrl) : null].filter((o): o is string => !!o))];
  if (!origins.length) return quiet;
  const user = account.username || (account.kind === "github" ? "x-access-token" : "oauth2");
  const basic = Buffer.from(`${user}:${account.token}`).toString("base64");
  const env: NodeJS.ProcessEnv = { ...quiet, GIT_CONFIG_COUNT: String(origins.length) };
  origins.forEach((o, i) => {
    env[`GIT_CONFIG_KEY_${i}`] = `http.${o}/.extraHeader`;
    env[`GIT_CONFIG_VALUE_${i}`] = `Authorization: Basic ${basic}`;
  });
  return env;
}

/** 取り込んだリポジトリに残す、使ったアカウントの印（git config の名前。トークンは残さない） */
export const ACCOUNT_CONFIG_KEY = "unibridge.gitAccount";

/**
 * クローンしたときのリモートのホスト（`https://host:port`）。アカウントの印の隣に置く（任意）。
 * 登録した URL と Gitea の ROOT_URL のホストが違うとき、クローンに使ったホストを覚えておく
 */
export const ACCOUNT_ORIGIN_CONFIG_KEY = "unibridge.gitAccountOrigin";

/** Gitea が名乗るクローンの URL のホスト（owner/repo ごとに控える） */
const giteaCloneOrigins = new Map<string, { at: number; origin: string | null }>();

async function giteaCloneOrigin(a: GitAccount, url: string): Promise<string | null> {
  let parts: string[];
  try {
    parts = new URL(url).pathname.replace(/\.git$/, "").split("/").filter(Boolean);
  } catch {
    return null;
  }
  if (parts.length < 2) return null;
  const [owner, repo] = parts.slice(-2);
  const key = `${a.id}|${owner}/${repo}`;
  const hit = giteaCloneOrigins.get(key);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.origin;
  let origin: string | null = null;
  try {
    const r = await apiGet<{ clone_url?: string }>(a, `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`);
    origin = r.clone_url ? originOf(r.clone_url) : null;
  } catch {
    origin = null;
  }
  giteaCloneOrigins.set(key, { at: Date.now(), origin });
  return origin;
}

async function gitOut(cwd: string, args: string[]): Promise<string> {
  const { execFile } = await import("child_process");
  return new Promise((resolve) => {
    execFile("git", args, { cwd }, (err, stdout) => resolve(err ? "" : String(stdout).trim()));
  });
}

/**
 * そのリポジトリのリモートへ git を動かすときの環境変数（登録したアカウントの認証を付ける）。
 * push・pull・fetch から使う（git/local.ts・jobs/worker.ts の git-pull）
 *
 * アカウントは、取り込んだときの印（unibridge.gitAccount）があればそれ、無ければリモートのホストが合うもの。
 * ★ 2026-11-15: 印で選んだアカウントのトークンを、今のリモートの URL のホストへそのまま付けていた。
 *   origin を別のホストへ向け直すと、そこへトークンが送られる。リモートのホストへ付けるのは次のときだけにした:
 *   - 登録した URL のホストと同じ
 *   - クローンのときに覚えたホスト（unibridge.gitAccountOrigin）と同じ
 *   - Gitea のアカウントで、その Gitea がそのリポジトリのクローンの URL として名乗るホストと同じ
 *     （ROOT_URL が登録した URL と違うホストのとき。登録した URL へ API で聞く）
 *   どれでもなければ認証を付けない（git が断る）
 */
export async function remoteEnv(cwd: string, remote = "origin"): Promise<NodeJS.ProcessEnv> {
  const url = await gitOut(cwd, ["remote", "get-url", remote]);
  const marked = await gitOut(cwd, ["config", "--get", ACCOUNT_CONFIG_KEY]);
  const account = (marked ? gitAccount(marked) : null) ?? (url ? accountForUrl(url) : null);
  if (!account || !url) return { ...process.env, ...gitAuthEnv(account) };
  const urlOrigin = originOf(url);
  if (!urlOrigin) return { ...process.env, ...gitAuthEnv(account) }; // ssh などは extraHeader が効かない
  let allowed = urlOrigin === originOf(account.baseUrl);
  if (!allowed) {
    const recorded = await gitOut(cwd, ["config", "--get", ACCOUNT_ORIGIN_CONFIG_KEY]);
    allowed = !!recorded && originOf(recorded) === urlOrigin;
  }
  if (!allowed && account.kind === "gitea") allowed = (await giteaCloneOrigin(account, url)) === urlOrigin;
  return { ...process.env, ...gitAuthEnv(allowed ? account : null, allowed ? url : undefined) };
}
