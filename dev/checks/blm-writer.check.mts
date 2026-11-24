// BLM との連携の書き込み（packages/backend/src/booth/blm-writer.ts）を、BLM と同じ表の作りの空の DB で確かめる。
//   cd packages/backend && npx tsx ../../dev/checks/blm-writer.check.mts
// 確かめること: 動いている・版が未確認・表が違う・すでに登録済みなら書かず控えも作らない／書くと控えができ、
// 品・店・カテゴリ・タグ・登録が入って BLM の読み方（readBlmDb）で読める／途中で失敗したら何も残らない／
// 控えから戻せる／ファイルの移動は上書きしない
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BlmWriteRefused, addItemToBlmDb, moveIntoBlmItemDir, parseBlmItemInfo, restoreBlmDb } from "../../packages/backend/src/booth/blm-writer.ts";
import { readBlmDb } from "../../packages/backend/src/booth/blm-reader.ts";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ub-blmw-"));
const schema = fs.readFileSync(new URL("./fixtures/blm-schema.sql", import.meta.url), "utf8");
const mk = (name: string) => {
  const p = path.join(tmp, name);
  const db = new DatabaseSync(p);
  db.exec(schema);
  db.close();
  return p;
};
const json = {
  id: "7977491", name: "テスト品", description: "説明", is_adult: false, published_at: "2026-02-12T11:23:48.000+09:00",
  category: { id: 230, name: "3D髪型", parent: { name: "3Dモデル" } },
  shop: { subdomain: "li-ne", name: "Li-ne_Shop", thumbnail_url: "https://x/y.png" },
  images: [{ original: "https://x/o.jpg", resized: "https://x/r.jpg" }],
  tags: [{ name: "かわいい" }, { name: "髪" }, { name: "かわいい" }],
};
const info = parseBlmItemInfo(json)!;
assert.ok(info && info.tags.length === 2 && info.category.parent === "3Dモデル");
assert.equal(parseBlmItemInfo({ ...json, shop: null }), null);
const stopped = () => false;
const opts = (extra = {}) => ({ backupRoot: path.join(tmp, "backup"), running: stopped, ...extra });

// 動いているなら書かない・控えも作らない
let db = mk("a.db");
assert.throws(() => addItemToBlmDb(db, info, opts({ running: () => true })), (e) => e instanceof BlmWriteRefused && e.code === "running");
assert.ok(!fs.existsSync(path.join(tmp, "backup")));
// 未確認の版
const odd = mk("odd.db");
{ const d = new DatabaseSync(odd); d.exec("update schema_version set version = 99"); d.close(); }
assert.throws(() => addItemToBlmDb(odd, info, opts()), (e) => e instanceof BlmWriteRefused && e.code === "unknown_version");
assert.equal(addItemToBlmDb(odd, info, opts({ allowedVersions: [99] })).added, true); // 本人が許した版なら書く
// 表が違う
const bad = mk("bad.db");
{ const d = new DatabaseSync(bad); d.exec("drop table booth_item_update_history"); d.close(); }
assert.throws(() => addItemToBlmDb(bad, info, opts()), (e) => e instanceof BlmWriteRefused && e.code === "bad_schema");

// 書く
const before = fs.readFileSync(db);
const r = addItemToBlmDb(db, info, opts());
assert.ok(r.added && fs.existsSync(path.join(r.backup, "a.db")));
assert.deepEqual(fs.readFileSync(path.join(r.backup, "a.db")), before, "控えは書く前の DB そのもの");
const read = readBlmDb(db);
assert.equal(read.rows.length, 1);
assert.equal(String(read.rows[0].rid), "b7977491");
assert.equal(read.rows[0].name, "テスト品");
assert.equal(read.rows[0].cname, "3D髪型");
assert.equal(read.rows[0].pname, "3Dモデル");
assert.equal(read.tagRows.length, 2);
// 2 回目は断る（すでに登録済み）
assert.throws(() => addItemToBlmDb(db, info, opts()), (e) => e instanceof BlmWriteRefused && e.code === "exists");
// 控えから戻す
restoreBlmDb(db, r.backup);
assert.equal(readBlmDb(db).rows.length, 0);

// 途中で失敗したら何も残らない: カテゴリ名がぶつかる（別 id の同名）
const clash = mk("clash.db");
{ const d = new DatabaseSync(clash); d.exec("insert into sub_categories (id, name, parent_category_id) values (999, '3D髪型', 1)"); d.close(); }
assert.throws(() => addItemToBlmDb(clash, info, opts()), (e) => e instanceof BlmWriteRefused && e.code === "conflict");
{ const d = new DatabaseSync(clash, { readOnly: true }); assert.equal((d.prepare("select count(*) c from shops").get() as { c: number }).c, 0, "shops も戻る"); d.close(); }

// ファイルの移動: 上書きしない
const dl = path.join(tmp, "dl"); fs.mkdirSync(dl);
fs.writeFileSync(path.join(dl, "x.zip"), "zip");
fs.mkdirSync(path.join(dl, "dir")); fs.writeFileSync(path.join(dl, "dir", "a.txt"), "a");
const blm = path.join(tmp, "blm"); fs.mkdirSync(path.join(blm, "b1"), { recursive: true });
fs.writeFileSync(path.join(blm, "b1", "x.zip"), "old");
assert.throws(() => moveIntoBlmItemDir(blm, 1, [path.join(dl, "x.zip")]), (e) => e instanceof BlmWriteRefused && e.code === "conflict");
assert.equal(fs.readFileSync(path.join(blm, "b1", "x.zip"), "utf8"), "old");
assert.ok(fs.existsSync(path.join(dl, "x.zip")));
const moved = moveIntoBlmItemDir(blm, 2, [path.join(dl, "x.zip"), path.join(dl, "dir")]);
assert.equal(moved.length, 2);
assert.ok(!fs.existsSync(path.join(dl, "x.zip")) && fs.existsSync(path.join(blm, "b2", "dir", "a.txt")));
fs.rmSync(tmp, { recursive: true, force: true });
console.log("blm-writer ok");
