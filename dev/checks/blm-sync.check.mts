// ライブラリ 段階3b（BOOTH Library Manager（BLM）のデータの読み取り専用の同期。packages/backend/src/booth/blm-reader.ts）を確かめる。
//   cd packages/backend && npx tsx ../../dev/checks/blm-sync.check.mts
// 偽の BLM（node:sqlite で作った DB と b<品 id> のフォルダ）で、次を確かめる:
//   - **BLM のデータが変わらない**（DB の sha256・更新時刻・フォルダの中のファイル一覧と各ファイルの sha256。DB の隣に何も増えない）
//   - 品・カテゴリ・タグ・リスト・フォルダ・ファイルが読めて、状態に合わさる（BLM だけの品・控えの品に付く・タグの優先順位）
//   - 表や列が違えば同期だけ止まる・未確認の版は許したときだけ読む
//   - `blm:` のパスは BLM の保存先の b<数字> の下だけ読め、`..` や別のフォルダは断る。削除は BLM のフォルダに届かない
//   - 別の口で backend を起こして、同期・状態・中身の表示・品ごとの整理（走査）・削除の拒否を API で確かめる
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { DatabaseSync } from "node:sqlite";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ub-blm-"));
const g = (n: number) => n.toString(16).padStart(32, "0");

// ---- 偽の BLM ----
const blmData = path.join(dir, "blm-appdata");
const blmFiles = path.join(dir, "blm-files");
fs.mkdirSync(blmData, { recursive: true });
fs.mkdirSync(path.join(blmFiles, "b111", "Costume_v1"), { recursive: true });
fs.mkdirSync(path.join(blmFiles, "b222"), { recursive: true });
fs.mkdirSync(path.join(dir, "other-folder"), { recursive: true });

function tarEntry(name: string, body: Buffer): Buffer {
  const h = Buffer.alloc(512);
  h.write(name, 0, "utf8");
  h.write("0000644\0", 100); h.write("0000000\0", 108); h.write("0000000\0", 116);
  h.write(body.length.toString(8).padStart(11, "0") + "\0", 124);
  h.write("00000000000\0", 136); h.write("        ", 148); h.write("0", 156); h.write("ustar\0" + "00", 257);
  let sum = 0;
  for (const b of h) sum += b;
  h.write(sum.toString(8).padStart(6, "0") + "\0 ", 148);
  return Buffer.concat([h, body, Buffer.alloc((512 - (body.length % 512)) % 512)]);
}
function unityPackage(items: [number, string][]): Buffer {
  const parts: Buffer[] = [];
  for (const [n, p] of items) {
    parts.push(tarEntry(`${g(n)}/pathname`, Buffer.from(p + "\n00")), tarEntry(`${g(n)}/asset`, Buffer.from("data" + n)), tarEntry(`${g(n)}/asset.meta`, Buffer.from(`guid: ${g(n)}\n`)));
  }
  parts.push(Buffer.alloc(1024));
  return zlib.gzipSync(Buffer.concat(parts));
}
fs.writeFileSync(path.join(blmFiles, "b111", "Costume_v1", "Costume.unitypackage"), unityPackage([[1, "Assets/Costume/a.png"], [2, "Assets/Costume/b.mat"]]));
fs.writeFileSync(path.join(blmFiles, "b111", "Costume_v1", "Readme.txt"), "read me");
fs.writeFileSync(path.join(blmFiles, "b222", "Hair.unitypackage"), unityPackage([[3, "Assets/Hair/h.fbx"]]));
fs.writeFileSync(path.join(dir, "other-folder", "Secret.unitypackage"), unityPackage([[9, "Assets/Secret.png"]]));

const dbFile = path.join(blmData, "data.db");
{
  const db = new DatabaseSync(dbFile);
  db.exec(`
    create table schema_version (version INTEGER);
    insert into schema_version values (20261112);
    create table preferences (id INTEGER PRIMARY KEY, theme TEXT, language TEXT, item_directory_path BLOB NOT NULL, auto_extract_archive BOOLEAN DEFAULT TRUE, show_hidden_files BOOLEAN DEFAULT FALSE);
    create table parent_categories (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
    create table sub_categories (id INTEGER PRIMARY KEY, name TEXT NOT NULL, parent_category_id INTEGER NOT NULL);
    create table shops (subdomain TEXT PRIMARY KEY, name TEXT NOT NULL, thumbnail_url TEXT);
    create table booth_items (id INTEGER PRIMARY KEY, name TEXT NOT NULL, shop_subdomain TEXT NOT NULL, thumbnail_url TEXT, sub_category INTEGER NOT NULL, description TEXT, adult BOOLEAN NOT NULL, published_at TEXT, updated_at TEXT);
    create table registered_items (id TEXT PRIMARY KEY, booth_item_id INTEGER, created_at TEXT, updated_at TEXT, user_item_info_id INTEGER, files_updated_at TEXT);
    create table booth_tags (name TEXT PRIMARY KEY);
    create table booth_item_tag_relations (booth_item_id INTEGER NOT NULL, tag TEXT NOT NULL);
    create table overwritten_booth_item_tags (booth_item_id INTEGER NOT NULL, tag TEXT NOT NULL);
    create table overwritten_booth_items (booth_item_id INTEGER PRIMARY KEY, name TEXT, description TEXT, adult BOOLEAN);
    create table lists (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL);
    create table list_items (id INTEGER PRIMARY KEY AUTOINCREMENT, list_id INTEGER NOT NULL, item_id TEXT NOT NULL);
    create table analytics_identity (id INTEGER PRIMARY KEY, ga_client_id TEXT NOT NULL, created_at TEXT);
    insert into analytics_identity values (1, 'SHOULD-NOT-BE-READ', 'x');
  `);
  const dirBlob = Buffer.from(blmFiles + "\0", "utf16le");
  db.prepare("insert into preferences (theme, language, item_directory_path) values (?, ?, ?)").run("system", "en-US", dirBlob);
  db.exec(`
    insert into parent_categories values (1, '3Dモデル');
    insert into sub_categories values (209, '3D衣装', 1), (230, '3D髪型', 1);
    insert into shops values ('shopa', '店A', null), ('shopb', '店B', null);
    insert into booth_items values (111, '衣装X', 'shopa', 'https://thumb/111.jpg', 209, 'd', 0, '2026-01-01', '2026-02-01'), (222, '髪Y', 'shopb', 'https://thumb/222.jpg', 230, 'd', 0, '2026-01-01', '2026-02-01'), (333, 'フォルダ無し', 'shopa', '', 209, 'd', 1, '2026-01-01', '2026-02-01');
    insert into registered_items values ('b111', 111, 'c', 'u', null, '2026-11-01T00:00:00Z'), ('b222', 222, 'c', 'u', null, '2026-11-02T00:00:00Z'), ('b333', 333, 'c', 'u', null, null);
    insert into booth_tags values ('VRChat'), ('衣装'), ('髪'), ('Hair');
    insert into booth_item_tag_relations values (111, 'VRChat'), (111, '衣装'), (222, 'VRChat'), (222, '髪'), (222, 'Hair');
    insert into overwritten_booth_item_tags values (222, '自分の髪タグ');
    insert into overwritten_booth_items values (222, '髪Y（自分の名前）', null, null);
    insert into lists (title) values ('お気に入り');
    insert into list_items (list_id, item_id) values (1, 'b111');
  `);
  db.close();
}

/** BLM のデータの全体の指紋（DB・フォルダの中の全ファイルの sha256・更新時刻と、DB の隣のファイル一覧） */
function fingerprint(): string {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { out.push(`D ${path.relative(dir, p)}`); walk(p); }
      else out.push(`F ${path.relative(dir, p)} ${fs.statSync(p).mtimeMs} ${crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex")}`);
    }
  };
  walk(blmData);
  walk(blmFiles);
  return out.join("\n");
}
const before = fingerprint();

// 設定（読み込む前に環境を決める）
process.env.UNIBRIDGE_CONFIG_DIR = path.join(dir, "ub-config");
process.env.UNIBRIDGE_BLM_DB = dbFile;
const { readBlmDb, assembleBlm, BlmUnavailable, resolveBlmPath, blmRelOf, syncBlm, allowBlmVersion } = await import("../../packages/backend/src/booth/blm-reader.ts");
const { LibraryStore, buildLibraryState } = await import("../../packages/backend/src/booth/library-store.ts");
const { libraryStore } = await import("../../packages/backend/src/booth/library.ts");

try {
  // ---- 読む ----
  const d = readBlmDb(dbFile);
  assert.equal(d.version, 20261112);
  assert.equal(d.directory, blmFiles, "保存先（UTF-16 の BLOB）を読める");
  const sync = assembleBlm(d, 1);
  assert.equal(sync.items.length, 3);
  const a = sync.items.find((i) => i.id === 111)!;
  assert.deepEqual(a.category, { id: 209, name: "3D衣装", parent: "3Dモデル" });
  assert.deepEqual(a.tags, ["VRChat", "衣装"]);
  assert.equal(a.shop?.name, "店A");
  assert.deepEqual(a.lists, ["お気に入り"]);
  assert.equal(a.dir, "b111");
  assert.deepEqual(a.files.map((f) => f.path), ["blm:b111/Costume_v1/Costume.unitypackage"], "Readme は拾わない");
  const h = sync.items.find((i) => i.id === 222)!;
  assert.deepEqual(h.overwrittenTags, ["自分の髪タグ"]);
  assert.equal(h.renamed, "髪Y（自分の名前）");
  assert.equal(sync.items.find((i) => i.id === 333)!.dir, null, "フォルダが無い品");
  assert.equal(JSON.stringify(sync).includes("SHOULD-NOT-BE-READ"), false, "analytics の id は読まない");
  assert.equal(fingerprint(), before, "読んでも BLM のデータは変わらない（DB・フォルダ・DB の隣）");

  // ---- 状態に合わせる ----
  const snap = { at: 1, items: [{ id: 111, name: "衣装X（控え）", shop: "店A", url: "https://booth.pm/ja/items/111", thumbnail: "", files: [{ name: "Costume.zip", url: "https://booth.pm/downloadables/9001" }] }] };
  const inst = { p1: { "blm:b111/Costume_v1/Costume.unitypackage": { at: 5, source: "import" as const } } };
  const st = buildLibraryState({ snapshot: snap, user: { items: {} }, links: { files: {} }, installs: inst, downloads: [], blm: sync });
  assert.equal(st.items.length, 3, "控えの品 1 + BLM だけの品 2");
  const s111 = st.items.find((i) => i.id === 111)!;
  assert.equal(s111.fromBlm, undefined, "控えにもある品は BLM だけの品ではない");
  assert.equal(s111.name, "衣装X（控え）");
  assert.equal(s111.booth?.category?.name, "3D衣装", "控えの品にも BLM の情報が付く");
  const blmFile = s111.fileStates.find((f) => f.source === "blm")!;
  assert.deepEqual(blmFile.downloads.map((x) => x.path), ["blm:b111/Costume_v1/Costume.unitypackage"]);
  assert.deepEqual(blmFile.installedIn.map((x) => x.project), ["p1"], "BLM のフォルダから取り込んだ記録が付く");
  assert.deepEqual(s111.blm?.lists, ["お気に入り"]);
  const s222 = st.items.find((i) => i.id === 222)!;
  assert.equal(s222.fromBlm, true);
  assert.equal(s222.name, "髪Y（自分の名前）", "BLM で付け直した名前");
  assert.deepEqual(s222.booth?.tags, ["自分の髪タグ"], "BLM で付け直したタグを優先");
  assert.equal(s222.blm?.tagsOverridden, true);
  assert.ok(st.categories.some((c) => c.name === "3D髪型"));

  // ---- 控えの zip の行と、BLM のフォルダ（zip を展開したもの）の中のファイルは同じ行に出る（引き渡し・BLM の自動展開のあと 2 行にならない）----
  {
    const blmZ = { ...sync, items: [{ ...sync.items[0], id: 444, dir: "b444", files: [
      { path: "blm:b444/Twin_v1/Twin.unitypackage", size: 10 },
      { path: "blm:b444/Twin_v1/Extra/Twin_extra.unitypackage", size: 5 },
      { path: "blm:b444/Other.zip", size: 7 },
      { path: "blm:b444/Loose/Loose.unitypackage", size: 3 },
    ] }] };
    const snapZ = { at: 1, items: [{ id: 444, name: "ツイン", shop: "店A", url: "https://booth.pm/ja/items/444", thumbnail: "", files: [
      { name: "Twin_v1.zip", url: "https://booth.pm/downloadables/7001" },
      { name: "Other.zip", url: "https://booth.pm/downloadables/7002" },
    ] }] };
    const instZ = { p2: { "blm:b444/Twin_v1/Extra/Twin_extra.unitypackage": { at: 9, source: "import" as const } } };
    const z = buildLibraryState({ snapshot: snapZ, user: { items: {} }, links: { files: {} }, installs: instZ, downloads: [], blm: blmZ }).items.find((i) => i.id === 444)!;
    const row = (n: string) => z.fileStates.filter((f) => f.name === n);
    assert.equal(row("Twin_v1.zip").length, 1);
    assert.deepEqual(row("Twin_v1.zip")[0].downloads.map((d) => d.path), ["blm:b444/Twin_v1/Twin.unitypackage", "blm:b444/Twin_v1/Extra/Twin_extra.unitypackage"], "展開したフォルダの中のファイルは元の zip の行にまとまる");
    assert.deepEqual(row("Twin_v1.zip")[0].installedIn.map((x) => x.project), ["p2"]);
    assert.equal(row("Other.zip")[0].downloads[0].path, "blm:b444/Other.zip", "同名のファイルはその行を埋める");
    assert.equal(row("Loose.unitypackage").length, 1, "控えに対応する行が無いものは BLM の行として足す");
    assert.equal(z.fileStates.length, 3, "Twin_v1.zip・Other.zip・Loose.unitypackage の 3 行");
    assert.ok(z.fileStates.every((f) => f.downloads.length > 0), "まだ落としていない行が残らない");
    // unibridge 側にも残っている（展開したフォルダ・zip）行には、BLM の物を並べて足す（同じ名前の行を 2 つにしない）
    const both = buildLibraryState({ snapshot: snapZ, user: { items: {} }, links: { files: {} }, installs: {}, blm: blmZ,
      downloads: [{ path: "Twin_v1.zip", size: 20, mtime: 1 }, { path: "Other", size: 0, mtime: 1, dir: true }] as never }).items.find((i) => i.id === 444)!;
    assert.equal(both.fileStates.length, 3, "行は増えない");
    assert.deepEqual(both.fileStates.find((f) => f.name === "Twin_v1.zip")!.downloads.map((d) => d.path), ["Twin_v1.zip", "blm:b444/Twin_v1/Twin.unitypackage", "blm:b444/Twin_v1/Extra/Twin_extra.unitypackage"]);
    assert.deepEqual(both.fileStates.find((f) => f.name === "Other.zip")!.downloads.map((d) => d.path), ["Other", "blm:b444/Other.zip"]);
  }

  // ---- 表・列が違う／版が未確認 ----
  const bad = path.join(dir, "bad.db");
  { const db = new DatabaseSync(bad); db.exec("create table schema_version (version INTEGER); insert into schema_version values (20261112);"); db.close(); }
  assert.throws(() => readBlmDb(bad), (e: unknown) => e instanceof BlmUnavailable && e.code === "bad_schema");
  const newer = path.join(dir, "newer.db");
  fs.copyFileSync(dbFile, newer);
  { const db = new DatabaseSync(newer); db.exec("update schema_version set version = 20270101"); db.close(); }
  assert.throws(() => readBlmDb(newer), (e: unknown) => e instanceof BlmUnavailable && e.code === "unknown_version" && e.version === 20270101);
  assert.equal(readBlmDb(newer, { allowedVersions: [20270101] }).version, 20270101, "許した版だけ読む");

  // ---- 20261119（BLM 0.7 系）: 付け直しの行に印が付き、付け直したタグは既定で元のタグに足す ----
  const v19 = path.join(dir, "v19.db");
  fs.copyFileSync(dbFile, v19);
  {
    const db = new DatabaseSync(v19);
    db.exec(`
      update schema_version set version = 20261119;
      alter table overwritten_booth_items add column sub_category INTEGER;
      alter table overwritten_booth_items add column category_overridden BOOLEAN NOT NULL DEFAULT FALSE;
      alter table overwritten_booth_items add column tags_overridden BOOLEAN NOT NULL DEFAULT FALSE;
      create table user_item_tags (user_item_info_id INTEGER NOT NULL, tag TEXT NOT NULL);
      insert into overwritten_booth_items (booth_item_id, name, sub_category, category_overridden, tags_overridden) values (111, null, 230, TRUE, TRUE);
      insert into overwritten_booth_item_tags values (333, '足したタグ');
    `);
    db.close();
  }
  const s19 = assembleBlm(readBlmDb(v19), 1);
  assert.equal(s19.version, 20261119, "20261119 は確認済みの版として読む");
  const v111 = s19.items.find((i) => i.id === 111)!;
  assert.deepEqual(v111.category, { id: 230, name: "3D髪型", parent: "3Dモデル" }, "付け直したカテゴリ");
  assert.deepEqual(v111.overwrittenTags, [], "タグを置き換えて全部外した品は空（元のタグに戻さない）");
  assert.deepEqual(s19.items.find((i) => i.id === 222)!.overwrittenTags?.sort(), ["Hair", "VRChat", "自分の髪タグ", "髪"].sort(), "置き換えの印が無ければ元のタグに足す");
  assert.deepEqual(s19.items.find((i) => i.id === 333)!.overwrittenTags, ["足したタグ"], "元のタグが無い品に足した");
  assert.equal(s19.items.find((i) => i.id === 333)!.category?.id, 209, "付け直しの行が無い品は元のカテゴリ");
  assert.throws(() => readBlmDb(path.join(dir, "none.db")), (e: unknown) => e instanceof BlmUnavailable && e.code === "no_db");

  // ---- 同期（控えに書く）と外の置き場の解決 ----
  const store = libraryStore();
  assert.equal(store.blm(), null);
  syncBlm();
  assert.equal(store.blm()?.items.length, 3);
  assert.equal(resolveBlmPath("blm:b111/Costume_v1/Costume.unitypackage"), path.join(blmFiles, "b111", "Costume_v1", "Costume.unitypackage"));
  for (const bad2 of ["blm:b111/../../other-folder/Secret.unitypackage", "blm:../other-folder/Secret.unitypackage", "blm:other/x", "blm:b111x/a", "blm:/etc/passwd", "blm:"]) {
    assert.throws(() => resolveBlmPath(bad2), `断る: ${bad2}`);
  }
  assert.equal(blmRelOf(path.join(blmFiles, "b222", "Hair.unitypackage")), "blm:b222/Hair.unitypackage");
  assert.equal(blmRelOf(path.join(dir, "other-folder", "Secret.unitypackage")), null, "BLM の保存先の外は BLM の物ではない");
  allowBlmVersion(20270101);
  assert.deepEqual(store.blmSettings().allowedVersions, [20270101]);
  assert.equal(fingerprint(), before, "同期しても BLM のデータは変わらない");
  void LibraryStore;

  // ---- backend（別の口・空の HOME）----
  const home = path.join(dir, "home");
  fs.mkdirSync(path.join(home, ".unibridge", "browser", "downloads"), { recursive: true });
  const projects = path.join(dir, "proj");
  const pa = path.join(projects, "pa");
  for (const [n, p] of [[1, "Assets/Moved/a.png"], [2, "Assets/Costume/b.mat"], [3, "Assets/Hair/h.fbx"]] as const) {
    fs.mkdirSync(path.dirname(path.join(pa, p)), { recursive: true });
    fs.writeFileSync(path.join(pa, p) + ".meta", `fileFormatVersion: 2\nguid: ${g(n)}\n`);
  }
  const port = 3210 + Math.floor(Math.random() * 9);
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, USERPROFILE: home, PORT: String(port), PROJECTS_ROOT: projects, REDIS_PORT: "6399", UNIBRIDGE_BLM_DB: dbFile };
  delete env.UNIBRIDGE_CONFIG_DIR;
  delete env.UNIBRIDGE_CONFIG_DIR;
  delete env.BROWSER_DIR;
  const child = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], { cwd: path.resolve("."), env, stdio: "ignore" });
  try {
    for (let i = 0; i < 60; i++) { try { if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) break; } catch { /* 起きるまで */ } await new Promise((r) => setTimeout(r, 500)); }
    const lib = `http://127.0.0.1:${port}/api/booth/library`;
    const json = { "Content-Type": "application/json" };
    const r1 = await (await fetch(`${lib}/blm/sync`, { method: "POST" })).json() as { synced: number; available: boolean; count: number };
    assert.equal(r1.synced, 3);
    const state = await (await fetch(`${lib}/state`)).json() as { blm: { available: boolean; count: number }; items: { id: number; fromBlm?: boolean; fileStates: { source?: string; downloads: { path: string }[] }[] }[] };
    assert.equal(state.blm.count, 3);
    assert.equal(state.items.length, 3, "BLM だけでも一覧に出る");
    const pkgPath = "blm:b111/Costume_v1/Costume.unitypackage";
    assert.ok(state.items.find((i) => i.id === 111)!.fileStates.some((f) => f.source === "blm" && f.downloads[0].path === pkgPath));
    // 取り込む前の中身の表示（読み取り専用の外の置き場から）
    const pc = await fetch(`http://127.0.0.1:${port}/api/browser/files/package-contents?path=${encodeURIComponent(pkgPath)}`);
    assert.equal(pc.status, 200, "BLM のフォルダの包みの中身を出せる");
    // BLM の外・.. は断る
    for (const bad3 of ["blm:b111/../../other-folder/Secret.unitypackage", "blm:../other-folder/Secret.unitypackage"]) {
      assert.equal((await fetch(`http://127.0.0.1:${port}/api/browser/files/package-contents?path=${encodeURIComponent(bad3)}`)).status, 404, `断る: ${bad3}`);
    }
    // 削除は BLM のフォルダに届かない
    const del = await fetch(`http://127.0.0.1:${port}/api/browser/files/delete`, { method: "POST", headers: json, body: JSON.stringify({ path: pkgPath }) });
    assert.equal(del.status, 404, "BLM のフォルダの物は消せない");
    assert.ok(fs.existsSync(path.join(blmFiles, "b111", "Costume_v1", "Costume.unitypackage")));
    // 品ごとの整理（走査）の入力に BLM のフォルダが入る
    await fetch(`${lib}/scan`, { method: "POST", headers: json, body: JSON.stringify({ project: "pa" }) });
    type Sum = { at: number | null; groups: { key: string; present: number; total: number; kind: string }[] };
    let sum: Sum = { at: null, groups: [] };
    for (let i = 0; i < 60 && sum.at == null; i++) { await new Promise((r) => setTimeout(r, 300)); sum = await (await fetch(`${lib}/scan?project=pa`)).json() as Sum; }
    assert.ok(sum.at);
    const k111 = sum.groups.find((x) => x.key === "111");
    assert.ok(k111, "BLM のフォルダの包みが品 111 に結ばれて当たる");
    assert.deepEqual([k111!.present, k111!.total, k111!.kind], [2, 2, "item"]);
    assert.ok(sum.groups.some((x) => x.key === "222"));
  } finally {
    child.kill();
    await new Promise((r) => setTimeout(r, 1500));
  }
  assert.equal(fingerprint(), before, "backend で同期・中身の表示・走査・削除の要求をしても BLM のデータは変わらない");
  console.log("blm-sync: ok");
} finally {
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 400 });
}
