// ライブラリ（BOOTH の買った物の管理。packages/backend/src/booth/library*.ts と routes/booth.ts）を確かめる。
//   cd packages/backend && npx tsx ../../dev/checks/booth-library.check.mts
// 前半は控えの関数だけ。後半は別の口・空の HOME で backend を起こし、控えを置いて API を叩く
// （BOOTH には取りに行かない。本物のデータ・今動いている backend には触れない）。落ちれば例外で止まる
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { LibraryStore, baseName, buildLibraryState, sourceDownload, type Snapshot } from "../../packages/backend/src/booth/library-store.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ub-library-"));

const snapshot: Snapshot = {
  at: 1700000000000,
  items: [
    {
      id: 111,
      name: "衣装A",
      shop: "店",
      url: "https://booth.pm/ja/items/111",
      thumbnail: "",
      files: [
        { name: "IshouA_v1.zip", url: "https://booth.pm/downloadables/9001" },
        { name: "IshouA_tex.zip", url: "https://booth.pm/downloadables/9002" },
      ],
    },
    { id: 222, name: "髪", shop: "店2", url: "https://booth.pm/ja/items/222", thumbnail: "", files: [{ name: "Hair.unitypackage", url: "https://booth.pm/downloadables/9003" }], gift: true },
  ],
};

try {
  // ---- 関数 ----
  assert.equal(baseName("a (2).zip"), "a.zip");
  assert.equal(baseName("a.zip"), "a.zip");
  assert.equal(baseName("a (1)"), "a");
  const dl = [{ path: "IshouA_v1.zip", size: 10 }, { path: "IshouA_v1", size: 0, dir: true }, { path: "Hair (1).unitypackage", size: 5 }];
  assert.equal(sourceDownload("IshouA_v1/sub/x.unitypackage", dl), "IshouA_v1.zip", "展開したフォルダの中は元の zip");
  assert.equal(sourceDownload("Hair (1).unitypackage", dl), "Hair (1).unitypackage");

  const st = buildLibraryState({
    snapshot,
    user: { items: { "111": { tags: ["衣装", "夏"] } } },
    links: { files: { "IshouA_v1.zip": { itemId: 111, downloadableId: 9001, at: 1 } } },
    installs: { "salt-avatar": { "IshouA_v1/sub/x.unitypackage": { at: 5, source: "import" } } },
    downloads: dl,
  });
  const a = st.items[0];
  assert.deepEqual(a.tags, ["衣装", "夏"]);
  assert.equal(a.fileStates[0].downloads[0].how, "recorded", "記録した紐付け");
  assert.deepEqual(a.fileStates[0].installedIn.map((x) => x.project), ["salt-avatar"], "展開したフォルダから取り込んでも品に付く");
  assert.equal(a.fileStates[1].downloads.length, 0, "落としていないファイル");
  const h = st.items[1];
  assert.equal(h.gift, true);
  assert.equal(h.fileStates[0].downloads[0]?.how, "guessed", "番号付きの同じ名前は推定");
  assert.deepEqual(st.tags.map((t) => t.name).sort(), ["夏", "衣装"]);

  // zip を消して展開したフォルダだけ残っているものも推定で結ぶ。取り込みはフォルダの中から
  const onlyDir = buildLibraryState({
    snapshot, user: { items: {} }, links: { files: {} },
    installs: { p1: { "IshouA_v1/x.unitypackage": { at: 9, source: "import" } } },
    downloads: [{ path: "IshouA_v1", size: 0, dir: true }],
  });
  assert.deepEqual(onlyDir.items[0].fileStates[0].downloads, [{ path: "IshouA_v1", size: 0, how: "guessed", dir: true }]);
  assert.deepEqual(onlyDir.items[0].fileStates[0].installedIn.map((x) => x.project), ["p1"]);

  // 記録した紐付けのファイルを消したら、落としていない扱い
  const gone = buildLibraryState({ snapshot, user: { items: {} }, links: { files: { "IshouA_v1.zip": { itemId: 111, downloadableId: 9001, at: 1 } } }, installs: {}, downloads: [] });
  assert.equal(gone.items[0].fileStates[0].downloads.length, 0);

  // 控え: タグの重複と空を落とす・空になったら消す
  const s = new LibraryStore(path.join(dir, "store"));
  assert.deepEqual(s.setItemUser("111", { tags: [" 衣装 ", "衣装", ""] }), { tags: ["衣装"] });
  assert.deepEqual(s.setItemUser("111", { tags: [] }), {});
  assert.deepEqual(s.user().items, {});
  s.saveSnapshot(snapshot);
  s.saveSnapshot({ ...snapshot, at: 2 });
  assert.ok(fs.existsSync(path.join(dir, "store", "snapshot.prev.json")), "前の版を残す");
  assert.equal(s.snapshot()?.at, 2);

  // ---- backend ----
  const home = path.join(dir, "home");
  const lib = path.join(home, ".unibridge", "library");
  const downloads = path.join(home, ".unibridge", "browser", "downloads");
  fs.mkdirSync(lib, { recursive: true });
  fs.mkdirSync(downloads, { recursive: true });
  fs.mkdirSync(path.join(dir, "proj"));
  fs.writeFileSync(path.join(lib, "snapshot.json"), JSON.stringify(snapshot));
  fs.writeFileSync(path.join(downloads, "Hair.unitypackage"), "x");
  const port = 3180 + Math.floor(Math.random() * 9);
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, USERPROFILE: home, PORT: String(port), PROJECTS_ROOT: path.join(dir, "proj"), REDIS_PORT: "6399" };
  delete env.UNIBRIDGE_CONFIG_DIR;
  delete env.BROWSER_DIR;
  const child = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
    cwd: path.resolve("."),
    env,
    stdio: "ignore",
  });
  try {
    const base = `http://127.0.0.1:${port}/api/booth/library`;
    for (let i = 0; i < 60; i++) { try { if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) break; } catch { /* 起きるまで */ } await new Promise((r) => setTimeout(r, 500)); }
    const put = await fetch(`${base}/items/222`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ tags: ["髪型"], memo: "メモ" }) });
    assert.equal(put.status, 200);
    assert.equal((await fetch(`${base}/items/..%2Fx`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: "{}" })).status, 400, "変な鍵は断る");
    const state = await (await fetch(`${base}/state`)).json() as { items: { id: number; tags: string[]; memo: string; fileStates: { downloads: { path: string; how: string }[] }[] }[]; tags: { name: string }[] };
    assert.equal(state.items.length, 2, "控えから返す（BOOTH に行かない）");
    const hair = state.items.find((i) => i.id === 222)!;
    assert.deepEqual(hair.tags, ["髪型"]);
    assert.equal(hair.memo, "メモ");
    assert.deepEqual(hair.fileStates[0].downloads.map((d) => [d.path, d.how]), [["Hair.unitypackage", "guessed"]]);
    assert.equal((await fetch(`${base}/download`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ downloadableId: 1 }) })).status, 404, "控えに無いファイルは落とさない");
  } finally {
    child.kill();
  }
  console.log("booth-library: ok");
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
