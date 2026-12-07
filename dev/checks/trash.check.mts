// ゴミ箱に移せないときは消さずに失敗する。 pnpm --filter backend exec tsx ../../dev/checks/trash.check.mts
// （Windows のごみ箱に入ることは、ログオン中のセッションで削除して $Recycle.Bin を見る。ssh のセッション 0 では失敗するのが正しい）
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { moveToTrash } from "../../packages/backend/src/files/trash.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ub-trash-"));
const file = path.join(dir, "a.txt");
fs.writeFileSync(file, "x");
const PATH = process.env.PATH;
process.env.PATH = dir; // gio の無い環境
await assert.rejects(moveToTrash(file), { code: "trash_failed" });
assert.ok(fs.existsSync(file), "移せないときは残る");
process.env.PATH = PATH;
fs.rmSync(dir, { recursive: true, force: true });
console.log("ok trash");
