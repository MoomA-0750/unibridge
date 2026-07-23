import { Hono } from "hono";
import fs from "fs";
import path from "path";
import { requireCurrentProjectPath, ProjectNotOpenError } from "../projects/manager.js";

// ---------------------------------------------------------------------------
// /api/files  — 現在のプロジェクトのファイルブラウザ API
// ---------------------------------------------------------------------------

export const filesRouter = new Hono();

/** パスをプロジェクトルート基準に解決し、ディレクトリトラバーサルを防ぐ */
function resolveSafe(projectRoot: string, relativePath: string): string {
  const base = path.resolve(projectRoot);
  const resolved = path.resolve(base, relativePath.replace(/^\/+/, ""));
  if (!resolved.startsWith(base)) {
    throw new Error("Path traversal detected");
  }
  return resolved;
}

/** ファイル/ディレクトリ一覧 */
filesRouter.get("/", (c) => {
  let projectRoot: string;
  try {
    projectRoot = requireCurrentProjectPath();
  } catch (e) {
    if (e instanceof ProjectNotOpenError) return c.json({ error: e.message }, 409);
    throw e;
  }

  const rel = c.req.query("path") ?? "";

  let target: string;
  try {
    target = resolveSafe(projectRoot, rel);
  } catch {
    return c.json({ error: "Invalid path" }, 400);
  }

  if (!fs.existsSync(target)) return c.json({ error: "Path not found" }, 404);
  if (!fs.statSync(target).isDirectory()) return c.json({ error: "Not a directory" }, 400);

  const entries = fs.readdirSync(target, { withFileTypes: true }).map((e) => ({
    name: e.name,
    type: e.isDirectory() ? "directory" : "file",
    path: path.relative(projectRoot, path.join(target, e.name)).replace(/\\/g, "/"),
    ext: e.isFile() ? path.extname(e.name) : null,
  }));

  return c.json({ path: rel || "/", entries });
});

/** ファイル内容取得（テキスト） */
filesRouter.get("/content", (c) => {
  let projectRoot: string;
  try {
    projectRoot = requireCurrentProjectPath();
  } catch (e) {
    if (e instanceof ProjectNotOpenError) return c.json({ error: e.message }, 409);
    throw e;
  }

  const rel = c.req.query("path") ?? "";
  if (!rel) return c.json({ error: "path is required" }, 400);

  let target: string;
  try {
    target = resolveSafe(projectRoot, rel);
  } catch {
    return c.json({ error: "Invalid path" }, 400);
  }

  if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
    return c.json({ error: "File not found" }, 404);
  }

  const content = fs.readFileSync(target, "utf-8");
  return c.json({ path: rel, content });
});

/** ファイル書き込み（上書き保存） */
filesRouter.put("/content", async (c) => {
  let projectRoot: string;
  try {
    projectRoot = requireCurrentProjectPath();
  } catch (e) {
    if (e instanceof ProjectNotOpenError) return c.json({ error: e.message }, 409);
    throw e;
  }

  const body = await c.req.json<{ path: string; content: string }>();
  const { path: rel, content } = body;

  if (!rel || content === undefined) {
    return c.json({ error: "path and content are required" }, 400);
  }

  let target: string;
  try {
    target = resolveSafe(projectRoot, rel);
  } catch {
    return c.json({ error: "Invalid path" }, 400);
  }

  if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
    return c.json({ error: "File not found" }, 404);
  }

  fs.writeFileSync(target, content, "utf-8");
  return c.json({ path: rel, saved: true });
});
