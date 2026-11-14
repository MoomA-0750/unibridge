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
