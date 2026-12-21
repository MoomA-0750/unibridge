// 「リモートを作る」（git/publish.ts）。 cd packages/backend && npx tsx ../../dev/checks/git-publish.check.mts
// 本物の Gitea は使わない（API は差し替えた fetch、リモートはローカルの bare リポジトリ）
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { publishRepo, PublishError, parseProgress, redact, isValidRepoName, suggestRepoName } from "../../packages/backend/src/git/publish.ts";

const sh = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, encoding: "utf-8" }).trim();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ub-pub-"));
const TOKEN = "tok-SECRET-123456";
const account = { id: "acc1", kind: "gitea", baseUrl: "http://gitea.invalid:3000", username: "me", token: TOKEN, source: "settings" } as const;

function makeRepo(name: string) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir);
  sh(dir, "init", "-b", "main");
  sh(dir, "config", "user.email", "a@b.c");
  sh(dir, "config", "user.name", "t");
  fs.writeFileSync(path.join(dir, "a.txt"), "hello");
  sh(dir, "add", "-A");
  sh(dir, "commit", "-m", "first");
  return dir;
}
function makeFetch(opts: { private: boolean; anonStatus: number; bare: string; createStatus?: number }) {
  const calls: { url: string; method: string; auth: string | null; body?: string }[] = [];
  const impl = (async (url: string, init?: RequestInit) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const method = init?.method ?? "GET";
    calls.push({ url, method, auth: headers.Authorization ?? null, body: init?.body as string | undefined });
    if (method === "POST") {
      if (opts.createStatus) return new Response("conflict", { status: opts.createStatus });
      return new Response(JSON.stringify({ full_name: "me/proj", clone_url: opts.bare, html_url: "http://gitea.invalid:3000/me/proj", private: opts.private }), { status: 201 });
    }
    if (method === "PATCH") return new Response("{}", { status: 200 });
    // 匿名の読み取り（認証なし）
    return new Response("x", { status: opts.anonStatus });
  }) as unknown as typeof fetch;
  return { impl, calls };
}

// 1. 成功: 非公開で作り、origin に認証が入らず、push され、匿名では見えない
{
  const dir = makeRepo("ok");
  const bare = path.join(tmp, "ok.git");
  sh(tmp, "init", "--bare", "-b", "main", bare);
  const { impl, calls } = makeFetch({ private: true, anonStatus: 404, bare });
  const steps: string[] = [];
  const overalls: number[] = [];
  const r = await publishRepo({ cwd: dir, account, name: "proj", description: "", branch: "main", onEvent: (e) => { steps.push(e.step); overalls.push(e.overall); }, fetchImpl: impl });
  assert.ok(overalls.every((v, i) => i === 0 || v >= overalls[i - 1]) && overalls.at(-1)! < 1, "全体の進みは戻らない");
  assert.equal(r.fullName, "me/proj");
  assert.deepEqual([...new Set(steps)], ["create", "verify", "remote", "push", "check-anonymous"]);
  assert.equal(sh(dir, "remote", "get-url", "origin"), bare);
  assert.ok(!sh(dir, "config", "--list").includes(TOKEN), "git の設定にトークンが残らない");
  assert.equal(sh(bare, "rev-parse", "main"), sh(dir, "rev-parse", "main"), "push された");
  assert.equal(JSON.parse(calls[0].body!).private, true, "非公開で作る");
  assert.ok(calls.filter((c) => c.method === "GET").every((c) => c.auth === null), "匿名の確認にトークンを付けない");
  assert.equal(sh(dir, "config", "unibridge.gitAccount"), "acc1");
}
// 2. 匿名で見えてしまうなら、非公開へ直して失敗にする（push しない）
{
  const dir = makeRepo("visible");
  const bare = path.join(tmp, "visible.git");
  sh(tmp, "init", "--bare", "-b", "main", bare);
  const { impl, calls } = makeFetch({ private: true, anonStatus: 200, bare });
  await assert.rejects(publishRepo({ cwd: dir, account, name: "proj", description: "", branch: "main", onEvent: () => {}, fetchImpl: impl }), (e: unknown) => e instanceof PublishError && e.code === "not_private");
  assert.ok(calls.some((c) => c.method === "PATCH"));
  assert.throws(() => sh(bare, "rev-parse", "main"), "見えているうちは push しない");
}
// 3. 作成が公開で返ってきたら失敗
{
  const dir = makeRepo("pub");
  const bare = path.join(tmp, "pub.git");
  sh(tmp, "init", "--bare", "-b", "main", bare);
  const { impl } = makeFetch({ private: false, anonStatus: 404, bare });
  await assert.rejects(publishRepo({ cwd: dir, account, name: "proj", description: "", branch: "main", onEvent: () => {}, fetchImpl: impl }), { code: "not_private" });
}
// 4. 同名あり・コミット無し・origin あり
{
  const dir = makeRepo("dup");
  const { impl } = makeFetch({ private: true, anonStatus: 404, bare: "x", createStatus: 409 });
  await assert.rejects(publishRepo({ cwd: dir, account, name: "proj", description: "", branch: "main", onEvent: () => {}, fetchImpl: impl }), { code: "repo_exists" });
  const empty = path.join(tmp, "empty");
  fs.mkdirSync(empty);
  sh(empty, "init", "-b", "main");
  await assert.rejects(publishRepo({ cwd: empty, account, name: "proj", description: "", branch: "main", onEvent: () => {}, fetchImpl: impl }), { code: "no_commit" });
  sh(dir, "remote", "add", "origin", "http://x/y.git");
  await assert.rejects(publishRepo({ cwd: dir, account, name: "proj", description: "", branch: "main", onEvent: () => {}, fetchImpl: impl }), { code: "has_remote" });
}
// 5. push の失敗はトークンを伏せ、origin と非公開のリポジトリは残る（直して Push すれば続けられる）
{
  const dir = makeRepo("pushfail");
  const { impl } = makeFetch({ private: true, anonStatus: 404, bare: path.join(tmp, "missing.git") });
  await assert.rejects(publishRepo({ cwd: dir, account, name: "proj", description: "", branch: "main", onEvent: () => {}, fetchImpl: impl }), (e: unknown) => e instanceof PublishError && e.code === "push_failed" && !e.message.includes(TOKEN));
  assert.equal(sh(dir, "remote", "get-url", "origin"), path.join(tmp, "missing.git"));
}
// 6. 部品
const wp = parseProgress("Writing objects:  45% (900/2000), 800.00 MiB | 20.00 MiB/s")!;
assert.equal(wp.phase, "Writing objects");
assert.equal(wp.percent, 45);
assert.ok(Math.abs(wp.overall! - (0.25 + 0.75 * 0.45)) < 1e-9, "転送の段階が全体の 25〜100% に重なる");
assert.equal(parseProgress("Writing objects: 100% (2000/2000), 1.9 GiB | 20 MiB/s, done.")!.overall, 1);
assert.equal(parseProgress("To http://x"), null);
assert.equal(redact(`Authorization: Basic abcd== https://u:${TOKEN}@h/x ${TOKEN}`, [TOKEN]).includes(TOKEN), false);
assert.ok(isValidRepoName("sample-avatar") && !isValidRepoName("-x") && !isValidRepoName("a b") && !isValidRepoName("x.git"));
assert.equal(suggestRepoName("sample avatar (copy)"), "sample-avatar-copy");

fs.rmSync(tmp, { recursive: true, force: true });
console.log("ok git-publish");
