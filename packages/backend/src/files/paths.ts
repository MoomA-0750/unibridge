// =============================================================================
// パスの包含と Assets のパスの整え（あちこちに同じ判定があったのを 1 つにした）
//
// ★ 2026-11-15: 前方一致の判定が 5 か所に分かれ、Windows で大文字小文字を区別するもの・しないものが混ざっていた
// =============================================================================

import path from "path";

/** Windows はパスの大文字小文字を区別しない */
const caseInsensitive = process.platform === "win32";

function norm(p: string): string {
  const r = path.resolve(p);
  return caseInsensitive ? r.toLowerCase() : r;
}

/** child が root そのものか root の下にあるか（allowRoot=false なら root そのものは含めない） */
export function isInside(root: string, child: string, allowRoot = true): boolean {
  const r = norm(root);
  const c = norm(child);
  if (c === r) return allowRoot;
  return c.startsWith(r.endsWith(path.sep) ? r : r + path.sep);
}

/** 同じパスか（Windows は大文字小文字を見ない） */
export function samePath(a: string, b: string): boolean {
  return norm(a) === norm(b);
}

/** root 基準で rel を解決する。root の外を指したら投げる */
export function resolveInside(root: string, rel: string, allowRoot = true): string {
  const base = path.resolve(root);
  const abs = path.resolve(base, rel.replace(/^[/\\]+/, ""));
  if (!isInside(base, abs, allowRoot)) throw new Error("Path traversal detected");
  return abs;
}

/**
 * `Assets/...` に整える（区切りは /、末尾の / は落とす）。Assets の外・.meta・.. を含むものは null。
 * `Assets` そのものは返す（要らない呼び手は自分で弾く）
 */
export function normalizeAssetPath(p: string): string | null {
  const n = path.posix.normalize(p.replace(/\\/g, "/")).replace(/\/+$/, "");
  if (!(n === "Assets" || n.startsWith("Assets/")) || n.split("/").includes("..") || n.endsWith(".meta")) return null;
  return n;
}
