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

export type ContentsItem = PackageItem & { exists: boolean };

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
  return c.json({
    project: getCurrentProject()?.id ?? null,
    packages: packages.map((p) => ({
      name: p.name,
      items: p.items.map((it): ContentsItem => ({ ...it, exists: !!root && fs.existsSync(path.join(root, it.path)) })),
    })),
  });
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
