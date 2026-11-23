// ライブラリ 段階3a（本人が渡した ID の BOOTH の公開の商品情報。packages/backend/src/booth/item-meta.ts）を確かめる。
//   cd packages/backend && npx tsx ../../dev/checks/booth-meta.check.mts
// 偽の fetch で、Cookie を付けない・直列で間隔を空ける・1 回 20 件まで・30 日キャッシュ・404 は gone（前の情報を残す）・
// 429/403/5xx が 2 回続いたら止める、を確かめる。BOOTH には行かない。後半は別の口で backend を起こして受け口の検証だけ見る
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { META_FRESH_MS, META_INTERVAL_MS, META_MAX_PER_RUN, parseItemId, parseItemMeta, runMetaFetch, type MetaDeps } from "../../packages/backend/src/booth/item-meta.ts";
import { LibraryStore, buildLibraryState } from "../../packages/backend/src/booth/library-store.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ub-boothmeta-"));
try {
  // ---- ID の取り出し ----
  assert.equal(parseItemId("123"), 123);
  assert.equal(parseItemId(" b456 "), 456);
  assert.equal(parseItemId("https://booth.pm/ja/items/789"), 789);
  assert.equal(parseItemId("https://booth.pm/en/items/789?x=1"), 789);
  assert.equal(parseItemId("https://someshop.booth.pm/items/55"), 55);
  assert.equal(parseItemId("https://example.com/items/1"), null, "BOOTH 以外は断る");
  assert.equal(parseItemId("abc"), null);
  assert.equal(parseItemId("0"), null);

  // ---- 公開 JSON の整形 ----
  const sample = {
    id: 1, name: "衣装X", description: "長い説明", price: "¥1,000", is_adult: false,
    category: { id: 209, name: "3D衣装", parent: { name: "3Dモデル", url: "x" }, url: "y" },
    tags: [{ name: "VRChat", url: "a" }, { name: "衣装", url: "b" }, { name: "VRChat", url: "c" }],
    shop: { name: "店", url: "https://shop.booth.pm/", subdomain: "shop" },
    images: [{ original: "https://i/o.jpg", resized: "https://i/r.jpg" }],
  };
  const f = parseItemMeta(sample)!;
  assert.equal(f.name, "衣装X");
  assert.deepEqual(f.category, { id: 209, name: "3D衣装", parent: "3Dモデル" });
  assert.deepEqual(f.tags, ["VRChat", "衣装"], "重複を落とす");
  assert.equal(f.thumbnail, "https://i/r.jpg");
  assert.equal("description" in f || "price" in f, false, "説明文・価格は持たない");
  assert.equal(parseItemMeta({}), null);
  assert.equal(parseItemMeta(null), null);

  // ---- 取得 ----
  const store = new LibraryStore(path.join(dir, "lib"));
  let now = 1_700_000_000_000;
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const sleeps: number[] = [];
  let respond: (id: number) => { status: number; body?: unknown } = () => ({ status: 200, body: sample });
  const deps: MetaDeps = {
    fetch: async (url, init) => {
      calls.push({ url, headers: init.headers });
      const id = Number(/items\/(\d+)\.json/.exec(url)![1]);
      const r = respond(id);
      return { status: r.status, json: async () => r.body };
    },
    sleep: async (ms) => { sleeps.push(ms); },
    now: () => now,
    random: () => 0.5,
  };

  let r = await runMetaFetch(store, [11, 12, 13], {}, deps);
  assert.deepEqual([r.ok, r.gone, r.failed, r.skipped], [3, 0, 0, 0]);
  assert.equal(calls.length, 3);
  assert.deepEqual(calls.map((c) => c.url), [11, 12, 13].map((i) => `https://booth.pm/ja/items/${i}.json`));
  for (const c of calls) {
    assert.equal(Object.keys(c.headers).some((k) => /cookie|authorization/i.test(k)), false, "Cookie・認証を付けない");
  }
  assert.equal(sleeps.length, 2, "最初の 1 件の前は待たず、あとは件ごとに間隔を空ける");
  assert.ok(sleeps.every((s) => s >= META_INTERVAL_MS), "間隔は 2 秒以上");
  assert.equal(store.meta()["12"].status, "ok");
  assert.equal(store.meta()["12"].name, "衣装X");

  // 30 日以内は取らない・force なら取る・30 日を過ぎたら取る
  calls.length = 0;
  r = await runMetaFetch(store, [11, 12], {}, deps);
  assert.equal(calls.length, 0);
  assert.equal(r.skipped, 2);
  r = await runMetaFetch(store, [11], { force: true }, deps);
  assert.equal(calls.length, 1);
  now += META_FRESH_MS + 1;
  calls.length = 0;
  await runMetaFetch(store, [11], {}, deps);
  assert.equal(calls.length, 1, "期限が過ぎたら取り直す");

  // 1 回 20 件まで
  calls.length = 0;
  await runMetaFetch(store, Array.from({ length: 50 }, (_, i) => 1000 + i), {}, deps);
  assert.equal(calls.length, META_MAX_PER_RUN);

  // 404 は gone（前の情報は残す）
  respond = () => ({ status: 404 });
  r = await runMetaFetch(store, [11], { force: true }, deps);
  assert.equal(r.gone, 1);
  assert.equal(store.meta()["11"].status, "gone");
  assert.equal(store.meta()["11"].name, "衣装X", "前に取れた情報は残す");

  // 429 が 2 回続いたら止める（残りは取りに行かない）
  respond = () => ({ status: 429 });
  calls.length = 0;
  r = await runMetaFetch(store, [21, 22, 23, 24], {}, deps);
  assert.equal(r.stopped, "HTTP 429");
  assert.equal(calls.length, 2, "2 回続いたら残りを取らない");
  respond = (id) => (id === 31 ? { status: 503 } : { status: 200, body: sample });
  r = await runMetaFetch(store, [31, 32, 33], {}, deps);
  assert.equal(r.stopped, undefined, "途中で成功すれば数え直す");
  assert.equal(r.ok, 2);
  respond = () => ({ status: 200, body: { unexpected: true } });
  r = await runMetaFetch(store, [41, 42, 43], {}, deps);
  assert.equal(r.stopped, "unexpected response", "形が違えば止める");

  // ---- 状態への合わせ ----
  store.setMeta(7001, { at: 1, status: "ok", added: true, ...f });
  store.setMeta(7002, { at: 0, status: "pending", added: true });
  const snap = { at: 1, items: [{ id: 5, name: "控えの品", shop: "s", url: "https://booth.pm/ja/items/5", thumbnail: "", files: [] }] };
  store.setMeta(5, { at: 1, status: "ok", added: true, ...f, tags: ["VRChat"] });
  const st = buildLibraryState({ snapshot: snap, user: { items: {} }, links: { files: {} }, installs: {}, downloads: [], meta: store.meta() });
  const added = st.items.find((i) => i.id === 7001)!;
  assert.equal(added.added, true);
  assert.equal(added.name, "衣装X");
  assert.equal(added.url, "https://booth.pm/ja/items/7001");
  assert.equal(st.items.find((i) => i.id === 7002)!.name, "#7002", "まだ取れていない品");
  assert.equal(st.items.find((i) => i.id === 5)!.booth?.status, "ok", "控えの品にも情報が付く");
  assert.equal(st.items.find((i) => i.id === 5)!.added, undefined, "控えにもある品は「足した品」にしない");
  assert.ok(st.categories.some((c) => c.name === "3D衣装" && c.parent === "3Dモデル" && c.count >= 2));
  assert.equal(st.boothTags.find((t) => t.name === "VRChat")!.count, 2);

  // 待ち（情報がまだ無い品）
  const s2 = new LibraryStore(path.join(dir, "lib2"));
  assert.equal(s2.addPending([5, 6, 7], true), 3);
  assert.equal(s2.addPending([6, 8], false), 1, "もうある品は足さない");
  assert.deepEqual(s2.pendingIds(), [5, 6, 7, 8]);
  assert.equal(s2.meta()["5"].added, true);
  assert.equal(s2.meta()["8"].added, undefined);
  s2.setMeta(6, { at: 1, status: "ok", name: "x" });
  assert.deepEqual(s2.pendingIds(), [5, 7, 8], "取れた品は待ちから外れる");

  // ---- backend の受け口（検証だけ。BOOTH には行かない） ----
  const home = path.join(dir, "home");
  fs.mkdirSync(path.join(home, ".unibridge", "library"), { recursive: true });
  fs.writeFileSync(path.join(home, ".unibridge", "library", "snapshot.json"), JSON.stringify({ at: 1, items: [
    { id: 601, name: "過去 A", shop: "s", url: "https://booth.pm/ja/items/601", thumbnail: "", files: [] },
    { id: 602, name: "過去 B", shop: "s", url: "https://booth.pm/ja/items/602", thumbnail: "", files: [] },
  ] }));
  const port = 3200 + Math.floor(Math.random() * 9);
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, USERPROFILE: home, PORT: String(port), PROJECTS_ROOT: path.join(dir, "proj"), REDIS_PORT: "6399" };
  delete env.UNIBRIDGE_CONFIG_DIR;
  delete env.BROWSER_DIR;
  fs.mkdirSync(path.join(dir, "proj"));
  const child = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], { cwd: path.resolve("."), env, stdio: "ignore" });
  try {
    for (let i = 0; i < 60; i++) { try { if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) break; } catch { /* 起きるまで */ } await new Promise((r2) => setTimeout(r2, 500)); }
    const base = `http://127.0.0.1:${port}/api/booth/library`;
    const json = { "Content-Type": "application/json" };
    const bad = await (await fetch(`${base}/items`, { method: "POST", headers: json, body: JSON.stringify({ inputs: ["https://example.com/x", "abc"] }) })).json() as { added: number; invalid: string[]; taskId: string | null };
    assert.equal(bad.added, 0);
    assert.equal(bad.invalid.length, 2, "BOOTH の品でないものは断る");
    assert.equal(bad.taskId, null, "足す物が無ければ何も取らない");
    assert.equal((await fetch(`${base}/items`, { method: "POST", headers: json, body: JSON.stringify({ inputs: [] }) })).status, 400);
    // 過去の控え（snapshot.json）の品を「待ち」に足す（BOOTH には行かない）。2 回押しても増えない
    const st0 = await (await fetch(`${base}/state`)).json() as { legacyCount: number; pendingCount: number };
    assert.deepEqual([st0.legacyCount, st0.pendingCount], [2, 0], "控えの 2 品は、まだ待ちに足していない");
    const lg = await (await fetch(`${base}/legacy`, { method: "POST" })).json() as { registered: number; pending: number };
    assert.deepEqual([lg.registered, lg.pending], [2, 2]);
    assert.equal(((await (await fetch(`${base}/legacy`, { method: "POST" })).json()) as { registered: number }).registered, 0);
    const st1 = await (await fetch(`${base}/state`)).json() as { legacyCount: number; pendingCount: number; items: { id: number; added?: boolean }[] };
    assert.deepEqual([st1.legacyCount, st1.pendingCount], [0, 2]);
    assert.equal(st1.items.some((i) => i.added), false, "控えの品は「足した品」にならない");
    assert.equal((await fetch(`${base}/download`, { method: "POST", headers: json, body: JSON.stringify({ downloadableId: 1 }) })).status, 404, "落とす口はもう無い");
    assert.equal((await fetch(`${base}/blm`)).status, 200);
    assert.equal((await fetch(`${base}/added/999`, { method: "DELETE" })).status, 404, "足していない品は外せない");
    assert.equal((await fetch(`${base}/added/abc`, { method: "DELETE" })).status, 400);
  } finally {
    child.kill();
  }
  console.log("booth-meta: ok");
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
