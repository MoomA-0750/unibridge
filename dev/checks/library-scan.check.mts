// ライブラリ 段階2a（プロジェクトの中を品ごとに整理して見せる。packages/backend/src/booth/library-scan.ts）を確かめる。
//   cd packages/backend && npx tsx ../../dev/checks/library-scan.check.mts
// 前半は突き合わせの関数だけ。後半は別の口・空の HOME で backend を起こし、偽の包み（tar.gz・zip の中）と
// 偽の Assets（.meta だけ）で API を叩く。BOOTH には取りに行かず、本物のデータには触れない。落ちれば例外で止まる
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { matchProject, type PackageIndex } from "../../packages/backend/src/booth/library-scan.ts";

const g = (n: number) => n.toString(16).padStart(32, "0");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ub-libscan-"));

// ---- 関数 ----
{
  const mk = (source: string, name: string, files: [number, string][]): PackageIndex => ({
    source,
    name,
    items: [{ guid: g(900), path: "Assets/A", folder: true }, ...files.map(([n, p]) => ({ guid: g(n), path: p, folder: false }))],
  });
  const packages = [
    mk("A.zip", "A_v1.unitypackage", [[1, "Assets/A/a.png"], [2, "Assets/A/b.mat"], [3, "Assets/Shared/lil.shader"], [4, "Assets/A/c.fbx"]]),
    mk("A.zip", "A_v2.unitypackage", [[1, "Assets/A/a.png"], [2, "Assets/A/b.mat"], [3, "Assets/Shared/lil.shader"], [5, "Assets/A/d.fbx"]]),
    mk("Hair.unitypackage", "Hair.unitypackage", [[3, "Assets/Shared/lil.shader"], [6, "Assets/Hair/h.fbx"], [7, "Assets/Hair/h.mat"]]),
    mk("Loose.unitypackage", "Loose.unitypackage", [[8, "Assets/Loose/x.png"]]),
  ];
  const project = new Map<string, string>([
    [g(1), "Assets/Moved/a.png"], // 動かした
    [g(2), "Assets/A/b.mat"],
    [g(3), "Assets/Shared/lil.shader"], // 品 A と髪で共有
    [g(5), "Assets/A/d.fbx"], // v2 だけにある
    [g(6), "Assets/Hair/h.fbx"],
    [g(500), "Assets/Mine/own.cs"], // どの品でもない
    [g(900), "Assets/A"], // フォルダ
  ]);
  const r = matchProject({
    project: "p",
    packages,
    groupOf: (s) => ({ "A.zip": "111", "Hair.unitypackage": "222" })[s] ?? null,
    project_guids: project,
    folders: new Set([g(900)]),
    now: 1,
  });
  const by = Object.fromEntries(r.summary.groups.map((x) => [x.key, x]));
  assert.deepEqual(Object.keys(by).sort(), ["111", "222"], "当たらない包み（Loose）は出さない");
  assert.equal(by["111"].bestPackage, "A_v2.unitypackage", "一番近い版");
  assert.equal(by["111"].present, 4);
  assert.equal(by["111"].total, 4);
  assert.equal(by["111"].status, "installed");
  assert.equal(by["111"].moved, 1);
  assert.equal(by["111"].shared, 1, "lil.shader は髪とも共有");
  assert.equal(by["222"].present, 2, "共有の GUID も数える");
  assert.equal(by["222"].status, "installed"); // 2/3
  assert.equal(by["222"].missing, 1);
  assert.deepEqual(r.detail.other, ["Assets/Mine/own.cs"], "どの品にも当たらない物だけ。フォルダは数えない");
  assert.equal(r.detail.groups["111"].assets.find((a) => a.guid === g(1))?.moved, true);
  assert.equal(r.detail.groups["111"].assets.find((a) => a.guid === g(3))?.shared, true, "共有は両方の木に出る");
  assert.ok(r.detail.groups["222"].assets.some((a) => a.guid === g(3)));
  // 一部
  const part = matchProject({ project: "p", packages: [packages[3]], groupOf: () => null, project_guids: new Map([[g(8), "Assets/x.png"]]), folders: new Set() });
  assert.equal(part.summary.groups[0].kind, "file");
  const low = matchProject({ project: "p", packages: [packages[0]], groupOf: () => "1", project_guids: new Map([[g(1), "Assets/a.png"]]), folders: new Set() });
  assert.equal(low.summary.groups[0].status, "partial", "1/4 は一部");
}

// ---- 偽の包み ----
function tarEntry(name: string, body: Buffer): Buffer {
  const h = Buffer.alloc(512);
  h.write(name, 0, "utf8");
  h.write("0000644\0", 100);
  h.write("0000000\0", 108);
  h.write("0000000\0", 116);
  h.write(body.length.toString(8).padStart(11, "0") + "\0", 124);
  h.write("00000000000\0", 136);
  h.write("        ", 148);
  h.write("0", 156);
  h.write("ustar\0" + "00", 257);
  let sum = 0;
  for (const b of h) sum += b;
  h.write(sum.toString(8).padStart(6, "0") + "\0 ", 148);
  const pad = Buffer.alloc((512 - (body.length % 512)) % 512);
  return Buffer.concat([h, body, pad]);
}
function unityPackage(items: [number, string, boolean][]): Buffer {
  const parts: Buffer[] = [];
  for (const [n, p, folder] of items) {
    parts.push(tarEntry(`${g(n)}/pathname`, Buffer.from(p + "\n00")));
    if (!folder) parts.push(tarEntry(`${g(n)}/asset`, Buffer.from("data" + n)));
    parts.push(tarEntry(`${g(n)}/asset.meta`, Buffer.from(`guid: ${g(n)}\n`)));
  }
  parts.push(Buffer.alloc(1024));
  return zlib.gzipSync(Buffer.concat(parts));
}

try {
  const home = path.join(dir, "home");
  const lib = path.join(home, ".unibridge", "library");
  const downloads = path.join(home, ".unibridge", "browser", "downloads");
  const projects = path.join(dir, "proj");
  fs.mkdirSync(lib, { recursive: true });
  fs.mkdirSync(downloads, { recursive: true });
  const meta = (file: string, n: number, folder = false) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file + ".meta", `fileFormatVersion: 2\nguid: ${g(n)}\n${folder ? "folderAsset: yes\n" : ""}`);
  };
  const pa = path.join(projects, "pa");
  meta(path.join(pa, "Assets/Moved/a.png"), 1);
  meta(path.join(pa, "Assets/A/b.mat"), 2);
  meta(path.join(pa, "Assets/A"), 900, true);
  meta(path.join(pa, "Assets/Hair/h.fbx"), 6);
  meta(path.join(pa, "Assets/Mine/own.cs"), 500);
  meta(path.join(pa, "Packages/com.x/lil.shader"), 3); // 埋め込みパッケージ
  fs.mkdirSync(path.join(projects, "pb", "Assets"), { recursive: true });

  const work = path.join(dir, "work");
  fs.mkdirSync(work);
  fs.writeFileSync(path.join(work, "A_v1.unitypackage"), unityPackage([[900, "Assets/A", true], [1, "Assets/A/a.png", false], [2, "Assets/A/b.mat", false], [3, "Assets/Shared/lil.shader", false]]));
  const z = spawnSync("python3", ["-c", "import zipfile,sys;z=zipfile.ZipFile(sys.argv[1],'w');z.write(sys.argv[2],'sub/A_v1.unitypackage');z.close()", path.join(downloads, "A.zip"), path.join(work, "A_v1.unitypackage")]);
  assert.equal(z.status, 0, "zip を作れる");
  fs.writeFileSync(path.join(downloads, "Hair.unitypackage"), unityPackage([[6, "Assets/Hair/h.fbx", false], [7, "Assets/Hair/h.mat", false]]));
  fs.writeFileSync(path.join(downloads, "Loose.unitypackage"), unityPackage([[8, "Assets/Loose/x.png", false]]));
  fs.writeFileSync(
    path.join(lib, "snapshot.json"),
    JSON.stringify({
      at: 1,
      items: [
        { id: 111, name: "衣装A", shop: "店", url: "https://booth.pm/ja/items/111", thumbnail: "", files: [{ name: "A.zip", url: "https://booth.pm/downloadables/9001" }] },
        { id: 222, name: "髪", shop: "店2", url: "https://booth.pm/ja/items/222", thumbnail: "", files: [{ name: "Hair.unitypackage", url: "https://booth.pm/downloadables/9003" }] },
      ],
    }),
  );
  const before = fs.statSync(path.join(pa, "Assets/Mine/own.cs.meta")).mtimeMs;

  const port = 3190 + Math.floor(Math.random() * 9);
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, USERPROFILE: home, PORT: String(port), PROJECTS_ROOT: projects, REDIS_PORT: "6399" };
  delete env.UNIBRIDGE_CONFIG_DIR;
  delete env.BROWSER_DIR;
  const child = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], { cwd: path.resolve("."), env, stdio: "ignore" });
  try {
    const base = `http://127.0.0.1:${port}/api/booth/library`;
    for (let i = 0; i < 60; i++) { try { if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) break; } catch { /* 起きるまで */ } await new Promise((r) => setTimeout(r, 500)); }
    const json = { "Content-Type": "application/json" };
    assert.deepEqual(await (await fetch(`${base}/scan?project=pa`)).json(), { at: null }, "走らせる前は控え無し");
    assert.equal((await fetch(`${base}/scan`, { method: "POST", headers: json, body: JSON.stringify({ project: "../x" }) })).status, 400, "変なプロジェクト名は断る");
    const p1 = await (await fetch(`${base}/scan`, { method: "POST", headers: json, body: JSON.stringify({ project: "pa" }) })).json() as { taskId: string };
    const p2 = await (await fetch(`${base}/scan`, { method: "POST", headers: json, body: JSON.stringify({ project: "pa" }) })).json() as { taskId: string };
    assert.equal(p1.taskId, p2.taskId, "同じプロジェクトは同時に 1 つ");
    type Sum = { at: number | null; groups: { key: string; kind: string; present: number; total: number; status: string; moved: number }[]; otherCount: number; packageCount: number };
    let sum: Sum = { at: null, groups: [], otherCount: 0, packageCount: 0 };
    for (let i = 0; i < 60 && sum.at == null; i++) { await new Promise((r) => setTimeout(r, 300)); sum = await (await fetch(`${base}/scan?project=pa`)).json() as Sum; }
    assert.ok(sum.at, "走査が終わる");
    assert.equal(sum.packageCount, 3, "zip の中の包みも読む");
    const a = sum.groups.find((x) => x.key === "111")!;
    assert.deepEqual([a.present, a.total, a.status, a.moved], [3, 3, "installed", 2], "Packages の埋め込みも数える（a.png と lil.shader が動いている）");
    const hair = sum.groups.find((x) => x.key === "222")!;
    assert.deepEqual([hair.present, hair.total, hair.status], [1, 2, "installed"]);
    assert.equal(sum.groups.length, 2, "Loose はどこにも無いので出ない");
    assert.equal(sum.otherCount, 0 + 1, "その他は自分の物 1 件（フォルダは数えない）");
    const grp = await (await fetch(`${base}/scan/group?project=pa&key=111`)).json() as { assets: { path: string }[] };
    assert.deepEqual(grp.assets.map((x) => x.path).sort(), ["Assets/A/b.mat", "Assets/Moved/a.png", "Packages/com.x/lil.shader"]);
    const other = await (await fetch(`${base}/scan/group?project=pa&key=%00other`)).json() as { other: string[] };
    assert.deepEqual(other.other, ["Assets/Mine/own.cs"]);
    assert.equal((await fetch(`${base}/scan/group?project=pa&key=nope`)).status, 404);
    // 品の一覧に導入先（推定）が付く
    const state = await (await fetch(`${base}/state`)).json() as { items: { id: number; scannedIn: { project: string }[] }[] };
    assert.deepEqual(state.items.find((i) => i.id === 111)?.scannedIn.map((x) => x.project), ["pa"]);
    // 索引の控え: 2 回目は読み直さない（控えのファイルが増えない・変わらない）
    const idx = path.join(home, ".unibridge", "cache", "library-index");
    const names = fs.readdirSync(idx);
    assert.equal(names.length, 3);
    const mt = names.map((n) => fs.statSync(path.join(idx, n)).mtimeMs);
    await fetch(`${base}/scan`, { method: "POST", headers: json, body: JSON.stringify({ project: "pa" }) });
    await new Promise((r) => setTimeout(r, 1500));
    assert.deepEqual(names.map((n) => fs.statSync(path.join(idx, n)).mtimeMs), mt, "包みの索引は使い回す");
    // 読むだけ: プロジェクトの中は変わらない
    assert.equal(fs.statSync(path.join(pa, "Assets/Mine/own.cs.meta")).mtimeMs, before, "プロジェクトを書き換えない");
  } finally {
    child.kill();
  }
  console.log("library-scan: ok");
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
