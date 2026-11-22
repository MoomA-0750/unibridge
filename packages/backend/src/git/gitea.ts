import { config } from "../config.js";
import { CodedError } from "../api-errors.js";

// ---------------------------------------------------------------------------
// Gitea REST API クライアント
// Gitea API v1 仕様: https://gitea.com/api/swagger
// ---------------------------------------------------------------------------

class GiteaError extends Error {
  constructor(public status: number, message: string) {
    super(`Gitea API ${status}: ${message}`);
  }
}

async function giteaFetch<T>(
  endpoint: string,
  init?: RequestInit
): Promise<T> {
  if (!config.giteaToken) {
    throw new CodedError("gitea_token_missing");
  }

  const url = `${config.giteaBaseUrl}/api/v1${endpoint}`;
  const res = await fetch(url, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      Authorization: `token ${config.giteaToken}`,
      ...(init?.headers ?? {}),
    },
  });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new GiteaError(res.status, body || res.statusText);
  }

  // 204 No Content などは body なし
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

// ---------------------------------------------------------------------------
// 型定義（Gitea API レスポンスの必要部分のみ抽出）
// ---------------------------------------------------------------------------

export type GiteaRepo = {
  id: number;
  name: string;
  full_name: string;
  description: string;
  default_branch: string;
  html_url: string;
  ssh_url: string;
  clone_url: string;
  empty: boolean;
  private: boolean;
};

export type GiteaBranch = {
  name: string;
  commit: { id: string; message: string };
  protected: boolean;
};

export type GiteaCommit = {
  sha: string;
  commit: {
    message: string;
    author: { name: string; email: string; date: string };
  };
  html_url: string;
};

export type GiteaFileContent = {
  name: string;
  path: string;
  sha: string;
  size: number;
  content: string;   // base64
  encoding: string;
  html_url: string;
};

export type GiteaUpdateFileResponse = {
  content: GiteaFileContent;
  commit: { sha: string; message: string };
};

export type GiteaPullRequest = {
  number: number;
  title: string;
  state: string;
  html_url: string;
  head: { label: string; sha: string };
  base: { label: string };
  created_at: string;
  updated_at: string;
};

// ---------------------------------------------------------------------------
// API メソッド
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// URLに埋める値の符号化
//
// **Phase 0で見つけて、Phase 1・2・3と申し送られ続けていた積み残し**
// （Vault `Human/Projects/Unibridge.md` の「軽微な既知課題」）。
// owner・repo・パスをそのまま埋めていたので、空白や `#` `?` を含む名前で
// URLが壊れる（`Assets/My Folder/a.txt` の空白、`#` 以降がフラグメント扱いになる等）。
// ---------------------------------------------------------------------------

/** 1つの区切りとして符号化する（`/` を含まない値に使う） */
function seg(value: string): string {
  return encodeURIComponent(value);
}

/**
 * パスを符号化する。**`/` は区切りとして残す。**
 * `encodeURIComponent` を丸ごとかけると `/` まで `%2F` になり、
 * Giteaが1つのファイル名として解釈してしまう。
 */
function encodePath(value: string): string {
  return value.split("/").filter(Boolean).map(encodeURIComponent).join("/");
}

/** リポジトリ情報 */
export async function getRepo(owner: string, repo: string): Promise<GiteaRepo> {
  return giteaFetch(`/repos/${seg(owner)}/${seg(repo)}`);
}

/** ブランチ一覧（最大 50 件） */
export async function getBranches(
  owner: string,
  repo: string,
  limit = 50
): Promise<GiteaBranch[]> {
  return giteaFetch(`/repos/${seg(owner)}/${seg(repo)}/branches?limit=${limit}`);
}

/** コミット履歴 */
export async function getCommits(
  owner: string,
  repo: string,
  opts: { branch?: string; limit?: number; page?: number } = {}
): Promise<GiteaCommit[]> {
  const params = new URLSearchParams();
  if (opts.branch) params.set("sha", opts.branch);
  params.set("limit", String(opts.limit ?? 30));
  params.set("page", String(opts.page ?? 1));
  return giteaFetch(`/repos/${seg(owner)}/${seg(repo)}/commits?${params}`);
}

/** ファイル内容を取得（base64 デコード済み） */
export async function getFileContent(
  owner: string,
  repo: string,
  filePath: string,
  ref?: string
): Promise<{ content: string; sha: string; path: string }> {
  const params = ref ? `?ref=${encodeURIComponent(ref)}` : "";
  const data = await giteaFetch<GiteaFileContent>(
    `/repos/${seg(owner)}/${seg(repo)}/contents/${encodePath(filePath)}${params}`
  );
  return {
    sha: data.sha,
    path: data.path,
    content: Buffer.from(data.content, "base64").toString("utf-8"),
  };
}

/** ファイルを更新してコミット（Gitea Files API） */
export async function updateFile(params: {
  owner: string;
  repo: string;
  filePath: string;
  /** UTF-8 テキスト（内部で base64 変換） */
  content: string;
  message: string;
  /** 既存ファイルの blob SHA（更新時に必要） */
  sha: string;
  branch?: string;
  authorName?: string;
  authorEmail?: string;
}): Promise<GiteaUpdateFileResponse> {
  const body = {
    message: params.message,
    content: Buffer.from(params.content, "utf-8").toString("base64"),
    sha: params.sha,
    branch: params.branch ?? "main",
    ...(params.authorName && params.authorEmail
      ? { author: { name: params.authorName, email: params.authorEmail } }
      : {}),
  };
  return giteaFetch(`/repos/${seg(params.owner)}/${seg(params.repo)}/contents/${encodePath(params.filePath)}`, {
    method: "PUT",
    body: JSON.stringify(body),
  });
}

/** ブランチを作成 */
export async function createBranch(
  owner: string,
  repo: string,
  newBranch: string,
  oldBranch = "main"
): Promise<GiteaBranch> {
  return giteaFetch(`/repos/${seg(owner)}/${seg(repo)}/branches`, {
    method: "POST",
    body: JSON.stringify({ new_branch_name: newBranch, old_branch_name: oldBranch }),
  });
}

/** Pull Request 一覧 */
export async function getPullRequests(
  owner: string,
  repo: string,
  state: "open" | "closed" | "all" = "open"
): Promise<GiteaPullRequest[]> {
  return giteaFetch(`/repos/${seg(owner)}/${seg(repo)}/pulls?state=${seg(state)}&limit=20`);
}

/** Pull Request 作成 */
export async function createPullRequest(params: {
  owner: string;
  repo: string;
  title: string;
  body?: string;
  head: string;
  base: string;
}): Promise<GiteaPullRequest> {
  return giteaFetch(`/repos/${seg(params.owner)}/${seg(params.repo)}/pulls`, {
    method: "POST",
    body: JSON.stringify({
      title: params.title,
      body: params.body ?? "",
      head: params.head,
      base: params.base,
    }),
  });
}

/** ユーザー情報を取得（トークンの疎通確認に使う） */
export async function getAuthenticatedUser(): Promise<{ login: string; email: string }> {
  return giteaFetch("/user");
}
