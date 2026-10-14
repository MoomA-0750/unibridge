import crypto from "crypto";
import fs from "fs";
import path from "path";
import type { Context } from "hono";
import { apiError } from "../api-errors.js";
import { getCurrentProject } from "../projects/manager.js";
import { listUnityPackage, listUnityPackagesInZip, type PackageItem } from "./unitypackage.js";
import type { PackageSelection } from "./package-import.js";

// ---------------------------------------------------------------------------
// 取り込む前に見せる中身（Unity の取り込みの画面と同じ）。
// 包み（zip なら中の .unitypackage ごと）と、その中のアセットを並べ、
// 開いているプロジェクトに同じパスがもうあるか（exists）を付ける
// ---------------------------------------------------------------------------

/**
 * new: プロジェクトに無い / same: もうあって中身も同じ / changed: もうあるが中身が違う（更新）。
 * フォルダは new か same だけ
 */
export type ItemStatus = "new" | "same" | "changed";

export type ContentsItem = PackageItem & {
  /** 互換のため残す（status !== "new"） */
  exists: boolean;
  status: ItemStatus;
  /** プロジェクトの中で同じ GUID のものがある場所（包みのパスと違えば、Unity はそちらへ取り込む） */
  existingPath: string | null;
};

/** プロジェクトの .meta から GUID → パス。取り込みのたびに読むと重いので少しの間覚える */
const guidCache = new Map<string, { at: number; map: Map<string, string> }>();

async function guidMap(root: string): Promise<Map<string, string>> {
  const hit = guidCache.get(root);
  if (hit && Date.now() - hit.at < 15_000) return hit.map;
  const map = new Map<string, string>();
  const head = Buffer.alloc(256);
  const walk = async (dir: string) => {
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) await walk(abs);
      else if (e.name.endsWith(".meta")) {
        try {
          const fd = await fs.promises.open(abs, "r");
          const { bytesRead } = await fd.read(head, 0, 256, 0);
          await fd.close();
          const m = /guid: ([0-9a-f]{32})/.exec(head.toString("utf8", 0, bytesRead));
          if (m) map.set(m[1], path.relative(root, abs.slice(0, -5)).replace(/\\/g, "/"));
        } catch {
          // 読めない .meta は飛ばす
        }
      }
    }
  };
  await walk(path.join(root, "Assets"));
  guidCache.set(root, { at: Date.now(), map });
  return map;
}

function md5File(abs: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash("md5");
    fs.createReadStream(abs)
      .on("data", (d) => h.update(d))
      .on("end", () => resolve(h.digest("hex")))
      .on("error", reject);
  });
}

async function statusOf(root: string | null, guids: Map<string, string> | null, it: PackageItem) {
  if (!root || !guids) return { status: "new" as ItemStatus, existingPath: null };
  const existingPath = guids.get(it.guid) ?? (fs.existsSync(path.join(root, it.path)) ? it.path : null);
  if (!existingPath) return { status: "new" as ItemStatus, existingPath: null };
  if (it.folder) return { status: "same" as ItemStatus, existingPath };
  const abs = path.join(root, existingPath);
  try {
    const st = await fs.promises.stat(abs);
    if (!st.isFile() || st.size !== it.size) return { status: "changed" as ItemStatus, existingPath };
    return { status: (it.md5 && (await md5File(abs)) === it.md5 ? "same" : "changed") as ItemStatus, existingPath };
  } catch {
    return { status: "changed" as ItemStatus, existingPath };
  }
}

export async function packageContentsResponse(c: Context, abs: string, shownPath: string) {
  const lower = abs.toLowerCase();
  if (!lower.endsWith(".unitypackage") && !lower.endsWith(".zip")) {
    return c.json(apiError("bad_package_path", { path: shownPath }), 400);
  }
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
    return c.json(apiError("package_not_found", { path: shownPath }), 404);
  }
  let packages: { name: string; items: PackageItem[] }[];
  try {
    packages = lower.endsWith(".zip")
      ? await listUnityPackagesInZip(abs)
      : [{ name: path.basename(abs), items: await listUnityPackage(abs) }];
  } catch (e) {
    return c.json(apiError("zip_unreadable", { path: shownPath, reason: String(e) }), 400);
  }
  if (packages.length === 0) return c.json(apiError("zip_has_no_unitypackage", { path: shownPath }), 400);
  const root = getCurrentProject()?.path ?? null;
  const guids = root ? await guidMap(root) : null;
  const out = [];
  for (const p of packages) {
    const items: ContentsItem[] = [];
    for (const it of p.items) {
      const st = await statusOf(root, guids, it);
      items.push({ ...it, ...st, exists: st.status !== "new" });
    }
    out.push({ name: p.name, items });
  }
  return c.json({ project: getCurrentProject()?.id ?? null, packages: out });
}

/** 画面から来た選び方を確かめる（形が違えば「全部」として扱わず、無いものとする） */
export function parseSelection(v: unknown): PackageSelection | undefined {
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  const out: PackageSelection = {};
  for (const [k, list] of Object.entries(v as Record<string, unknown>)) {
    if (!/^\d+$/.test(k) || !Array.isArray(list)) continue;
    out[k] = list.filter((g): g is string => typeof g === "string" && /^[0-9a-f]{32}$/i.test(g));
  }
  return out;
}
