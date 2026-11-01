import fs from "fs";
// =============================================================================
// 画面の中のブラウザ（browser/session.ts）の口
//
// GET  /api/browser/state              動いているか・今のページ・落としたもの
// POST /api/browser/start | stop
// GET  /api/browser/stream             絵を押し出しで流す（形式は routes/preview.ts の /stream と同じ）
// POST /api/browser/stream/:sid        受け取った番号（ack）
// POST /api/browser/navigate { url }   back / forward / reload
// POST /api/browser/resize { width, height }
// POST /api/browser/input { events }
// GET  /api/browser/files?path=         落としたものを見て回る（zip の中も）
// POST /api/browser/files/extract | delete { path }
// POST /api/browser/files/place { path, project?, dest? }  プロジェクトの中のフォルダへ写す
// POST /api/browser/files/import { path }   開いているプロジェクトに取り込む（写さない）
// GET  /api/browser/project-files?project=&path=   プロジェクトの中を見る（追加先を選ぶ）
// =============================================================================

import { readBrowserSettings, writeBrowserSettings, type BrowserSettings } from "../browser/settings.js";
import { Hono } from "hono";
import crypto from "crypto";
import path from "path";
import { unityQueue } from "../jobs/queue.js";
import {
  browserSession,
  downloadsDir,
  BrowserNotRunningError,
  BrowserUrlError,
  type BrowserInputEvent,
} from "../browser/session.js";
import { requireCurrentProjectPath, ProjectNotOpenError, scanProjects } from "../projects/manager.js";
import { queuePackageImport } from "../files/package-import.js";
import { packageContentsResponse, parseSelection } from "../files/package-contents.js";
import { searchByName } from "../files/search.js";
import { packMessage } from "../stream-pack.js";
import {
  FsOpError,
  mkdir as fsMkdir,
  remove as fsRemove,
  rename as fsRename,
  transfer as fsTransfer,
  type FsLoc,
} from "../browser/fs-ops.js";
import { clickRef, readPage, scrollPage, typeRef } from "../browser/page-tools.js";
import {
  DownloadPathError,
  extractZip,
  resolveInProject,
  listUnityPackageDir,
  listDownloadDir,
  listProjectDir,
  listZip,
  placeInProject,
  resolveDownload,
  removeDownload,
  copyBetweenProjects,
  containsScripts,
} from "../browser/downloads-fs.js";

export const browserRouter = new Hono();

function fail(e: unknown) {
  if (e instanceof BrowserNotRunningError) return { status: 409 as const, body: { error: e.message, code: "browser_not_running" } };
  if (e instanceof BrowserUrlError) return { status: 400 as const, body: { error: e.message, code: "browser_bad_url", protocol: e.protocol } };
  return { status: 500 as const, body: { error: e instanceof Error ? e.message : String(e) } };
}

// 設定（落とした zip を自動で展開する、など）。サーバーに1つ（`browser/settings.ts`）
browserRouter.get("/settings", (c) => c.json(readBrowserSettings()));
browserRouter.put("/settings", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { autoExtractZip?: unknown };
  const patch: Partial<BrowserSettings> = {};
  if (typeof body.autoExtractZip === "boolean") patch.autoExtractZip = body.autoExtractZip;
  return c.json(writeBrowserSettings(patch));
});

// 落としている途中のものを止める
browserRouter.post("/downloads/:id/cancel", (c) =>
  c.json({ cancelled: browserSession.cancelDownload(c.req.param("id")) }),
);

browserRouter.get("/state", (c) =>
  c.json({
    running: browserSession.running,
    url: browserSession.url,
    title: browserSession.title,
    downloads: browserSession.listDownloads(),
  }),
);

browserRouter.post("/start", async (c) => {
  try {
    await browserSession.start();
    return c.json({ ok: true });
  } catch (e) {
    const f = fail(e);
    return c.json(f.body, f.status);
  }
});

browserRouter.post("/stop", async (c) => {
  await browserSession.stop();
  return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// 絵の押し出し。Chromium は絵が変わったときだけ次の絵を出すので、止まっている間は流れない。
// 受け取りが追いついていない枚数が ACK_WINDOW を超えたら待つ（古い絵が溜まって遅れるのを防ぐ）。
// ★4枚まで先に送っていたが、回線の細いスマホでは送った分だけ古い絵を見ることになる。
//   2枚にした（受け取りと次の絵の用意が重なる分だけ残す）。待っている間に出た絵は捨て、
//   空いたら最新の1枚を送る
// ---------------------------------------------------------------------------
const ACK_WINDOW = 2;
const streams = new Map<string, { ack: number; wake: (() => void) | null }>();

browserRouter.get("/stream", (c) => {
  // ★backend が読み直されるとブラウザも止まる。画面がつなぎ直してきたら起こし直す
  //   （ログインしたままの状態はプロファイルに残っているので、開き直せば続きから使える）
  void browserSession.start().catch(() => {});
  const sid = crypto.randomUUID();
  const s = { ack: 0, wake: null as (() => void) | null };
  streams.set(sid, s);
  const signal = c.req.raw.signal;
  let sent = 0;
  let lastFrame = 0;

  const waitAck = () =>
    new Promise<void>((resolve) => {
      const t = setTimeout(done, 1000);
      function done() {
        clearTimeout(t);
        s.wake = null;
        resolve();
      }
      s.wake = done;
      signal.addEventListener("abort", done, { once: true });
    });

  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(packMessage({ type: "hello", sid }));
    },
    async pull(controller) {
      while (!signal.aborted) {
        if (sent - s.ack >= ACK_WINDOW) {
          await waitAck();
          continue;
        }
        if (!browserSession.running) {
          await new Promise((r) => setTimeout(r, 500));
          continue;
        }
        const frame = await browserSession.nextFrame(lastFrame, 2000);
        if (!frame || frame.seq <= lastFrame) continue;
        lastFrame = frame.seq;
        sent += 1;
        controller.enqueue(
          packMessage(
            { type: "frame", seq: sent, width: frame.width, height: frame.height, url: browserSession.url, title: browserSession.title },
            frame.jpeg,
          ),
        );
        return;
      }
      controller.close();
    },
    cancel() {
      streams.delete(sid);
    },
  });
  signal.addEventListener("abort", () => streams.delete(sid));

  return new Response(body, {
    headers: {
      "Content-Type": "application/octet-stream",
      // 中継（Next.js）に圧縮・バッファさせない（routes/sse.ts と同じ理由）
      "Content-Encoding": "identity",
      "X-Accel-Buffering": "no",
      "Cache-Control": "no-cache, no-transform",
    },
  });
});

browserRouter.post("/stream/:sid", async (c) => {
  const s = streams.get(c.req.param("sid"));
  if (!s) return c.json({ error: "No such browser stream" }, 404);
  const body = (await c.req.json().catch(() => ({}))) as { ack?: unknown };
  if (typeof body.ack === "number") s.ack = Math.max(s.ack, body.ack);
  s.wake?.();
  return c.json({ ok: true });
});

browserRouter.post("/navigate", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { url?: unknown; action?: unknown; wait?: unknown };
  try {
    await browserSession.start();
    if (body.action === "back") await browserSession.history(-1);
    else if (body.action === "forward") await browserSession.history(1);
    else if (body.action === "reload") await browserSession.reload();
    else await browserSession.navigate(String(body.url ?? ""), body.wait === true);
    return c.json({ ok: true });
  } catch (e) {
    const f = fail(e);
    return c.json(f.body, f.status);
  }
});

browserRouter.post("/resize", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { width?: unknown; height?: unknown };
  try {
    await browserSession.resize(Number(body.width), Number(body.height));
    return c.json({ ok: true });
  } catch (e) {
    const f = fail(e);
    return c.json(f.body, f.status);
  }
});

browserRouter.post("/input", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { events?: unknown };
  if (!Array.isArray(body.events)) return c.json({ error: "events must be an array" }, 400);
  try {
    await browserSession.input(body.events as BrowserInputEvent[]);
    return c.json({ ok: true });
  } catch (e) {
    const f = fail(e);
    return c.json(f.body, f.status);
  }
});

// ---------------------------------------------------------------------------
// 落としたものを見て回る（ファイルブラウザ）。path は downloads からの相対パスで、
// zip の中は `a.zip!/中/の/パス`
// ---------------------------------------------------------------------------
function splitZip(p: string): { zip: string; inner: string } | null {
  const i = p.toLowerCase().indexOf(".zip!/");
  return i < 0 ? null : { zip: p.slice(0, i + 4), inner: p.slice(i + 6) };
}

function pathError(e: unknown) {
  if (e instanceof DownloadPathError) return { error: "No such file in downloads", code: "browser_download_not_found" };
  return { error: e instanceof Error ? e.message : String(e) };
}

browserRouter.get("/files", async (c) => {
  const rel = c.req.query("path") ?? "";
  try {
    // .unitypackage の中（zip の中の包みも）は包みとして読む。zip の中だけなら zip として
    const pkgAt = rel.toLowerCase().lastIndexOf(".unitypackage!/");
    if (pkgAt >= 0) {
      const entries = await listUnityPackageDir(rel.slice(0, pkgAt + 13), rel.slice(pkgAt + 15));
      return c.json({ path: rel, entries });
    }
    const z = splitZip(rel);
    const entries = z ? await listZip(z.zip, z.inner) : listDownloadDir(rel);
    return c.json({ path: rel, entries });
  } catch (e) {
    return c.json(pathError(e), e instanceof DownloadPathError ? 404 : 500);
  }
});

async function pathBody(c: { req: { json: () => Promise<unknown> } }): Promise<string> {
  const body = (await c.req.json().catch(() => ({}))) as { path?: unknown };
  return typeof body.path === "string" ? body.path : "";
}

browserRouter.post("/files/extract", async (c) => {
  const rel = await pathBody(c);
  if (!/\.zip$/i.test(rel)) return c.json({ error: "Not a zip", code: "browser_download_not_found" }, 400);
  try {
    return c.json({ ok: true, path: await extractZip(rel) });
  } catch (e) {
    return c.json(pathError(e), e instanceof DownloadPathError ? 404 : 500);
  }
});

/** 名前（id）からプロジェクトの場所。無ければ null */
async function projectRoot(id: string): Promise<string | null> {
  const p = (await scanProjects()).find((x) => x.id === id);
  return p?.path ?? null;
}

browserRouter.get("/project-files", async (c) => {
  const root = await projectRoot(c.req.query("project") ?? "");
  if (!root) return c.json({ error: "No such project", code: "project_not_found" }, 404);
  const rel = c.req.query("path") ?? "";
  try {
    return c.json({ path: rel, entries: listProjectDir(root, rel) });
  } catch (e) {
    return c.json(pathError(e), e instanceof DownloadPathError ? 404 : 500);
  }
});

/** 名前で探す（落としたもの、または project のプロジェクトの、path の下を全部。zip の中は見ない） */
browserRouter.get("/files/search", async (c) => {
  const project = c.req.query("project");
  const root = project ? await projectRoot(project) : downloadsDir();
  if (!root) return c.json({ error: "No such project", code: "project_not_found" }, 404);
  try {
    return c.json(await searchByName(root, c.req.query("path") ?? "", c.req.query("q") ?? ""));
  } catch (e) {
    return c.json(pathError(e), 400);
  }
});

// ---------------------------------------------------------------------------
// GET /api/browser/files/thumb?path=[&project=] — 画像のファイルをそのまま返す（Project パネルの
// サムネイル。ダウンロードとほかのプロジェクトの中は Unity を通らないので、画像だけ絵を出す）
// ---------------------------------------------------------------------------
const THUMB_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
};
/** 大きすぎる画像は絵にしない（一覧が重くなる） */
const THUMB_MAX_BYTES = 20 * 1024 * 1024;

browserRouter.get("/files/thumb", async (c) => {
  const rel = c.req.query("path") ?? "";
  const type = THUMB_TYPES[path.extname(rel).toLowerCase()];
  if (!type || rel.includes("!/")) return c.body(null, 404);
  try {
    const project = c.req.query("project");
    let abs: string;
    if (project) {
      const root = await projectRoot(project);
      if (!root) return c.body(null, 404);
      abs = resolveInProject(root, rel);
    } else {
      abs = resolveDownload(rel);
    }
    const st = await fs.promises.stat(abs);
    if (!st.isFile() || st.size > THUMB_MAX_BYTES) return c.body(null, 404);
    c.header("Content-Type", type);
    c.header("Cache-Control", "private, max-age=300");
    return c.body(await fs.promises.readFile(abs));
  } catch {
    return c.body(null, 404);
  }
});

/**
 * プロジェクトの中のフォルダへ写す。project を省くと開いているプロジェクト、dest を省くと直下
 * （アップロードしたファイルと同じ置き場）。取り込みは /files/import
 */
browserRouter.post("/files/place", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { path?: unknown; project?: unknown; dest?: unknown };
  const rel = typeof body.path === "string" ? body.path : "";
  const dest = typeof body.dest === "string" ? body.dest : "";
  const target = await targetRoot(body.project);
  if ("error" in target) return c.json(target.error.body, target.error.status);
  try {
    const placed = await placeInProject(rel, target.root, dest);
    return c.json({ ok: true, path: placed, refreshJob: await refreshIfCurrent(target.root, placed) });
  } catch (e) {
    return c.json(pathError(e), e instanceof DownloadPathError ? 404 : 500);
  }
});

/** ほかのプロジェクトのファイル・フォルダを、プロジェクトの中のフォルダへ写す（.meta も一緒に） */
browserRouter.post("/project-files/copy", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { from?: unknown; path?: unknown; project?: unknown; dest?: unknown };
  const fromRoot = typeof body.from === "string" ? await projectRoot(body.from) : null;
  if (!fromRoot) return c.json({ error: "No such project", code: "project_not_found" }, 404);
  const rel = typeof body.path === "string" ? body.path : "";
  const dest = typeof body.dest === "string" ? body.dest : "";
  const target = await targetRoot(body.project);
  if ("error" in target) return c.json(target.error.body, target.error.status);
  try {
    const placed = await copyBetweenProjects(fromRoot, rel, target.root, dest);
    return c.json({ ok: true, path: placed, refreshJob: await refreshIfCurrent(target.root, placed) });
  } catch (e) {
    return c.json(pathError(e), e instanceof DownloadPathError ? 404 : 500);
  }
});

// ---------------------------------------------------------------------------
// POST /api/browser/fs-op  ファイルパネルの操作（新規フォルダ・名前を変更・削除・コピー・移動）
// { op, loc, path, newName?, to?: { loc, dir } }。loc は { kind: "download" } か { kind: "project", project }。
// 開いているプロジェクトの Assets の中は Unity の中で操作する（/api/files/asset-op）ので断る
// ---------------------------------------------------------------------------
type LocBody = { kind?: unknown; project?: unknown };

async function locOf(b: LocBody | undefined): Promise<FsLoc | null> {
  if (b?.kind === "download") return { kind: "download" };
  if (b?.kind === "project" && typeof b.project === "string") {
    const root = await projectRoot(b.project);
    return root ? { kind: "project", project: b.project, root } : null;
  }
  return null;
}

/** 開いているプロジェクトの Assets の中か（Unity の中で操作するもの） */
function inOpenAssets(loc: FsLoc, rel: string): boolean {
  if (loc.kind !== "project") return false;
  let current: string;
  try {
    current = requireCurrentProjectPath();
  } catch {
    return false;
  }
  if (path.resolve(current) !== path.resolve(loc.root)) return false;
  const n = rel.replace(/\\/g, "/").replace(/^\/+/, "");
  return n === "Assets" || n.startsWith("Assets/");
}

browserRouter.post("/fs-op", async (c) => {
  const b = (await c.req.json().catch(() => ({}))) as {
    op?: unknown;
    loc?: LocBody;
    path?: unknown;
    newName?: unknown;
    to?: { loc?: LocBody; dir?: unknown };
  };
  const loc = await locOf(b.loc);
  if (!loc) return c.json({ error: "No such location", code: "project_not_found" }, 404);
  const rel = typeof b.path === "string" ? b.path : "";
  const name = typeof b.newName === "string" ? b.newName : "";
  try {
    switch (b.op) {
      case "mkdir":
        if (inOpenAssets(loc, rel)) return c.json({ error: "Use the Project panel", code: "use_asset_op" }, 409);
        return c.json({ ok: true, path: await fsMkdir(loc, rel, name) });
      case "rename":
        if (inOpenAssets(loc, rel)) return c.json({ error: "Use the Project panel", code: "use_asset_op" }, 409);
        return c.json({ ok: true, path: await fsRename(loc, rel, name) });
      case "delete":
        if (inOpenAssets(loc, rel)) return c.json({ error: "Use the Project panel", code: "use_asset_op" }, 409);
        await fsRemove(loc, rel);
        return c.json({ ok: true, path: rel });
      case "copy":
      case "move": {
        const to = await locOf(b.to?.loc);
        const dir = typeof b.to?.dir === "string" ? b.to.dir : "";
        if (!to) return c.json({ error: "No such location", code: "project_not_found" }, 404);
        if (b.op === "move" && inOpenAssets(loc, rel)) return c.json({ error: "Use the Project panel", code: "use_asset_op" }, 409);
        const out = await fsTransfer(b.op, loc, rel, to, dir);
        // 開いているプロジェクトへ入れたら、Unity に読み込ませる
        const refreshJob = to.kind === "project" ? await refreshIfCurrent(to.root, out) : null;
        return c.json({ ok: true, path: out, refreshJob });
      }
      default:
        return c.json({ error: "Unknown op" }, 400);
    }
  } catch (e) {
    if (e instanceof FsOpError) return c.json({ error: e.message, code: `fs_${e.code}` }, e.code === "not_found" ? 404 : 400);
    return c.json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
});

/** 写し先のプロジェクト。project を省くと開いているプロジェクト */
async function targetRoot(project: unknown): Promise<{ root: string } | { error: { status: 404 | 409; body: object } }> {
  if (typeof project === "string" && project) {
    const root = await projectRoot(project);
    return root ? { root } : { error: { status: 404, body: { error: "No such project", code: "project_not_found" } } };
  }
  try {
    return { root: requireCurrentProjectPath() };
  } catch (e) {
    if (e instanceof ProjectNotOpenError) return { error: { status: 409, body: { error: e.message } } };
    throw e;
  }
}

/**
 * 写した先が開いているプロジェクトなら、Unity に読み込ませる（写しただけでは Unity は気づかない）。
 * 積んだジョブの id（開いていないプロジェクトなら null。次に Unity で開いたときに読み込まれる）
 */
async function refreshIfCurrent(root: string, placedRel: string): Promise<string | null> {
  let current: string;
  try {
    current = requireCurrentProjectPath();
  } catch {
    return null;
  }
  if (path.resolve(current) !== path.resolve(root)) return null;
  const job = await unityQueue.add("asset-refresh", {
    name: "asset-refresh" as never,
    scripts: containsScripts(path.join(root, placedRel)),
  } as never);
  return String(job.id);
}

/** 落としたものを、プロジェクトに写さずに開いているプロジェクトへ取り込む（zip なら中の .unitypackage をすべて） */
browserRouter.post("/files/import", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { path?: unknown; select?: unknown };
  const rel = typeof body.path === "string" ? body.path : "";
  const select = parseSelection(body.select);
  try {
    requireCurrentProjectPath();
  } catch (e) {
    if (e instanceof ProjectNotOpenError) return c.json({ error: e.message }, 409);
    throw e;
  }
  let abs: string;
  try {
    abs = resolveDownload(rel);
  } catch (e) {
    return c.json(pathError(e), 404);
  }
  const queued = await queuePackageImport(abs, rel, select);
  if ("status" in queued) return c.json(queued.body, queued.status);
  return c.json({ ...queued, status: "queued", path: rel }, 202);
});

/** 落としたもの（.unitypackage か zip）の中身。取り込む前に選ぶため */
browserRouter.get("/files/package-contents", async (c) => {
  const rel = c.req.query("path") ?? "";
  let abs: string;
  try {
    abs = resolveDownload(rel);
  } catch (e) {
    return c.json(pathError(e), 404);
  }
  return packageContentsResponse(c, abs, rel);
});

browserRouter.post("/files/delete", async (c) => {
  const rel = await pathBody(c);
  try {
    await removeDownload(rel);
    return c.json({ ok: true });
  } catch (e) {
    return c.json(pathError(e), e instanceof DownloadPathError ? 404 : 500);
  }
});

// ---------------------------------------------------------------------------
// Claude（画面の「Claude」パネル）の道具が使う口。ページを本文と番号付きの部品で読み、
// 番号で押す・打つ。画面の絵も撮れる（読みにくいページを見て確かめる）
// ---------------------------------------------------------------------------
browserRouter.get("/page", async (c) => {
  try {
    await browserSession.start();
    return c.json(await readPage());
  } catch (e) {
    const f = fail(e);
    return c.json(f.body, f.status);
  }
});

browserRouter.post("/act", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    action?: unknown;
    ref?: unknown;
    text?: unknown;
    submit?: unknown;
    key?: unknown;
    deltaY?: unknown;
  };
  try {
    switch (body.action) {
      case "click":
        await clickRef(Number(body.ref));
        break;
      case "type":
        await typeRef(Number(body.ref), String(body.text ?? ""), body.submit === true);
        break;
      case "key":
        await browserSession.input([{ type: "key", key: String(body.key ?? "") }]);
        break;
      case "scroll":
        await scrollPage(Number(body.deltaY ?? 600));
        break;
      default:
        return c.json({ error: "action must be click, type, key or scroll" }, 400);
    }
    // 押した結果のページ移動・書き換えを少し待つ
    await Promise.race([browserSession.waitForLoad(3000), new Promise((r) => setTimeout(r, 800))]);
    return c.json({ ok: true, url: browserSession.url, title: browserSession.title });
  } catch (e) {
    const f = fail(e);
    return c.json(f.body, f.status);
  }
});

browserRouter.get("/screenshot", async (c) => {
  try {
    await browserSession.start();
    const jpeg = await browserSession.screenshot();
    return new Response(new Uint8Array(jpeg), { headers: { "Content-Type": "image/jpeg", "Cache-Control": "no-store" } });
  } catch (e) {
    const f = fail(e);
    return c.json(f.body, f.status);
  }
});
