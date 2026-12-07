// コンパイルエラーで Unity が起きないときの削除。 pnpm --filter backend exec tsx ../../dev/checks/compile-blocked-delete.check.mts
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isCompileBlocked, trashAssetWithoutUnity } from "../../packages/backend/src/files/compile-blocked.ts";
import { CodedError } from "../../packages/backend/src/api-errors.ts";
import { UnityCompileError } from "../../packages/backend/src/unity/process.ts";

assert.ok(isCompileBlocked(new CodedError("unity_compile_error", { detail: "x" })));
assert.ok(isCompileBlocked(new UnityCompileError(["a.cs(1,1): error CS0101: x"])));
assert.ok(!isCompileBlocked(new CodedError("unity_license_unbound")));
assert.ok(isCompileBlocked(new Error("Unity exited with code 1: Assets/a.cs(1,1): error CS0101: x")));
assert.ok(!isCompileBlocked(new Error("timeout")));

// 偽の gio でゴミ箱をまねて、アセットと .meta の両方が移り、Assets の外は断ることを見る
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ub-blocked-"));
const bin = path.join(dir, "bin");
const trash = path.join(dir, "trash");
fs.mkdirSync(bin);
fs.mkdirSync(trash);
fs.writeFileSync(path.join(bin, "gio"), `#!/bin/sh\nmv "$2" "${trash}/"\n`, { mode: 0o755 });
process.env.PATH = `${bin}:${process.env.PATH}`;
fs.mkdirSync(path.join(dir, "Assets", "Editor 1"), { recursive: true });
fs.writeFileSync(path.join(dir, "Assets", "Editor 1.meta"), "m");
await trashAssetWithoutUnity(dir, "Assets/Editor 1");
assert.deepEqual(fs.readdirSync(trash).sort(), ["Editor 1", "Editor 1.meta"]);
await assert.rejects(trashAssetWithoutUnity(dir, "Assets"));
await assert.rejects(trashAssetWithoutUnity(dir, "Assets/../bin"));
assert.ok(fs.existsSync(bin) && fs.existsSync(path.join(dir, "Assets")));
fs.rmSync(dir, { recursive: true, force: true });
console.log("ok compile-blocked-delete");
process.exit(0);
