import { Hono } from "hono";
import { z } from "zod";
import fs from "fs";
import path from "path";
import crypto from "crypto";
import { requireCurrentProjectPath, ProjectNotOpenError } from "../projects/manager.js";
import { config } from "../config.js";
import { runUnityJob, isUnityRunning } from "../unity/process.js";
import { apiError, CodedError } from "../api-errors.js";
import { unityQueue } from "../jobs/queue.js";
import { queuePackageImport } from "../files/package-import.js";
import { containsScripts } from "../browser/downloads-fs.js";
import { packageContentsResponse, parseSelection } from "../files/package-contents.js";
import { searchByName } from "../files/search.js";
import { planCopy, writeCopyPackage } from "../files/cross-project.js";
import { isInside, normalizeAssetPath, resolveInside } from "../files/paths.js";
import { Readable } from "stream";
import { isValidProjectId } from "../projects/scope.js";

// ---------------------------------------------------------------------------
// /api/files  — 現在のプロジェクトのファイルブラウザ API
// ---------------------------------------------------------------------------

export const filesRouter = new Hono();

/** 拡張子からのContent-Type簡易マッピング（分からなければoctet-stream） */
const MIME_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".txt": "text/plain",
  ".json": "application/json",
  ".yaml": "text/yaml",
  ".yml": "text/yaml",
  ".cs": "text/plain",
  ".shader": "text/plain",
};

/** パスをプロジェクトルート基準に解決し、ディレクトリトラバーサルを防ぐ（files/paths.ts） */
const resolveSafe = resolveInside;

/**
 * 画面から書かせないところ（Git の中身・Unity の作業場所）。
 * ★ 2026-11-15: PUT /content で `.git/config` などを書き換えられた（hooks を仕込める）
 */
const PROTECTED_DIRS = [".git", "Library", "Temp"];
function isProtectedPath(projectRoot: string, abs: string): boolean {
  return PROTECTED_DIRS.some((d) => isInside(path.join(projectRoot, d), abs));
}

/** /content で開く大きさの上限（これより大きいものは文字の編集に向かない） */
const MAX_TEXT_BYTES = 10 * 1024 * 1024;

function currentProjectRootOrError(c: {
  json: (body: unknown, status: 409) => Response;
}): string | Response {
  try {
    return requireCurrentProjectPath();
  } catch (e) {
    if (e instanceof ProjectNotOpenError) return c.json({ error: e.message }, 409);
    throw e;
  }
}

/** ファイル/ディレクトリ一覧 */
filesRouter.get("/", (c) => {
  const projectRoot = currentProjectRootOrError(c);
  if (projectRoot instanceof Response) return projectRoot;

  const rel = c.req.query("path") ?? "";

  let target: string;
  try {
    target = resolveSafe(projectRoot, rel);
  } catch {
    return c.json({ error: "Invalid path" }, 400);
  }

  if (!fs.existsSync(target)) return c.json({ error: "Path not found" }, 404);
  if (!fs.statSync(target).isDirectory()) return c.json({ error: "Not a directory" }, 400);

  const entries = fs
    .readdirSync(target, { withFileTypes: true })
    .map((e) => {
      const entryPath = path.join(target, e.name);
      const stat = fs.statSync(entryPath);
      return {
        name: e.name,
        type: e.isDirectory() ? ("directory" as const) : ("file" as const),
        path: path.relative(projectRoot, entryPath).replace(/\\/g, "/"),
        ext: e.isFile() ? path.extname(e.name) : null,
        size: e.isFile() ? stat.size : null,
        lastModified: stat.mtime.toISOString(),
      };
    })
    // ディレクトリ→ファイルの順、それぞれ名前順
    .sort((a, b) => {
      if (a.type !== b.type) return a.type === "directory" ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

  return c.json({ path: rel || "/", entries });
});

/** 名前で探す（path の下を全部。「ファイル」パネルの検索欄） */
filesRouter.get("/search", async (c) => {
  const projectRoot = currentProjectRootOrError(c);
  if (projectRoot instanceof Response) return projectRoot;
  try {
    return c.json(await searchByName(projectRoot, c.req.query("path") ?? "", c.req.query("q") ?? ""));
  } catch {
    return c.json({ error: "Invalid path" }, 400);
  }
});

/** ファイル内容取得（テキスト編集用。UTF-8前提） */
filesRouter.get("/content", (c) => {
  const projectRoot = currentProjectRootOrError(c);
  if (projectRoot instanceof Response) return projectRoot;

  const rel = c.req.query("path") ?? "";
  if (!rel) return c.json({ error: "path is required" }, 400);

  let target: string;
  try {
    target = resolveSafe(projectRoot, rel);
  } catch {
    return c.json({ error: "Invalid path" }, 400);
  }

  const st = fs.statSync(target, { throwIfNoEntry: false });
  if (!st || !st.isFile()) {
    return c.json({ error: "File not found" }, 404);
  }
  // ★ 2026-11-15: 文字かどうかを見る前にファイルを丸ごと読んでいた（数 GB の .unitypackage でも）。
  //   大きさを先に見て、先頭の 8KB だけで文字かどうかを決める
  if (st.size > MAX_TEXT_BYTES) return c.json({ error: `File too large to edit (${st.size} bytes)` }, 413);
  {
    const fd = fs.openSync(target, "r");
    try {
      const head = Buffer.alloc(Math.min(8000, st.size));
      const n = fs.readSync(fd, head, 0, head.length, 0);
      // 文字（UTF-8）でないものは開かない（画像などを壊して保存しないため）
      if (head.subarray(0, n).includes(0)) return c.json(apiError("not_text_file", { path: rel }), 415);
    } finally {
      fs.closeSync(fd);
    }
  }
  const raw = fs.readFileSync(target);
  const content = raw.toString("utf-8");
  // hash は保存のときに「読んだあとで書き換わっていないか」を確かめるのに使う
  return c.json({ path: rel, content, hash: crypto.createHash("sha1").update(raw).digest("hex") });
});

/**
 * 書き足したファイルを Unity に読み込ませる。起こし直すのはスクリプトを含むときだけで、
 * 起こし直す前に未保存のシーンは保存される（worker の asset-refresh）。止まっていれば起こさない
 * （次に起きたとき Unity が自分で読み込む）。書き込みは済んでいるので、積めなくても失敗にしない
 */
async function queueRefresh(abs: string): Promise<void> {
  if (!isUnityRunning()) return;
  const scripts = containsScripts(abs);
  try {
    // ★まとめて送るとファイルごとに呼ばれる。まだ始まっていない読み込みがあれば相乗りする
    //   （スクリプトを数だけ積むと、その数だけ Unity が起き直した）
    const waiting = (await unityQueue.getWaiting()).find((j) => j.name === "asset-refresh");
    if (waiting) {
      if (scripts) await waiting.updateData({ ...waiting.data, scripts: true } as never);
      // 見ている間に走り始めていたら、この分は読まれないかもしれないので積み直す
      if (await waiting.isWaiting()) return;
    }
    await unityQueue.add("asset-refresh", { name: "asset-refresh" as never, scripts } as never);
  } catch {
    // 積めなくても書き込みは済んでいる
  }
}

/** ファイル書き込み（テキストの上書き保存） */
filesRouter.put("/content", async (c) => {
  const projectRoot = currentProjectRootOrError(c);
  if (projectRoot instanceof Response) return projectRoot;

  const body = await c.req.json<{ path: string; content: string; baseHash?: string }>();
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
  if (isProtectedPath(projectRoot, target)) return c.json({ error: "This location cannot be written from here" }, 403);

  // ★読んだあとでほかから書き換わっていたら（Unity・Git・ほかの端末）、黙って上書きしない
  if (body.baseHash) {
    const now = crypto.createHash("sha1").update(fs.readFileSync(target)).digest("hex");
    if (now !== body.baseHash) return c.json(apiError("file_changed_on_disk", { path: rel }), 409);
  }
  fs.writeFileSync(target, content, "utf-8");
  const hash = crypto.createHash("sha1").update(fs.readFileSync(target)).digest("hex");
  // スクリプト（コンパイルが要るもの）は常駐を起こし直して読み込ませる。ほかは読み込み直しだけ
  const rel2 = rel.replace(/\\/g, "/");
  if (/\.(cs|asmdef|asmref|dll)$/i.test(rel2)) await queueRefresh(target);
  // 止まっていれば起こさない（次に起きたとき Unity が自分で読み込む）
  else if ((rel2.startsWith("Assets/") || rel2.startsWith("Packages/")) && isUnityRunning()) {
    void runUnityJob({ executeMethod: "UnibridgeTools.RefreshAssets" }, () => {}).catch(() => {
      // 読み込み直せなくても保存は済んでいる（次に Unity を起こしたときに読み込む）
    });
  }
  return c.json({ path: rel, saved: true, hash });
});

/**
 * バイナリ安全なダウンロード。
 * `/content`とは違いencodingを指定せずBufferのまま読むため、
 * PNG等のマジックバイトを破損させない（Phase 0で実証されたバグの修正）。
 */
filesRouter.get("/download", (c) => {
  const projectRoot = currentProjectRootOrError(c);
  if (projectRoot instanceof Response) return projectRoot;

  const rel = c.req.query("path") ?? "";
  if (!rel) return c.json({ error: "path is required" }, 400);

  let target: string;
  try {
    target = resolveSafe(projectRoot, rel);
  } catch {
    return c.json({ error: "Invalid path" }, 400);
  }

  const st = fs.statSync(target, { throwIfNoEntry: false });
  if (!st || !st.isFile()) {
    return c.json({ error: "File not found" }, 404);
  }

  const ext = path.extname(target).toLowerCase();
  const filename = path.basename(target);

  // ★ 2026-11-15: 丸ごとメモリに読んでから返していた（大きなファイルでメモリが膨らむ）。流して返す
  const body = Readable.toWeb(fs.createReadStream(target)) as ReadableStream<Uint8Array>;
  return new Response(body, {
    headers: {
      "Content-Type": MIME_TYPES[ext] ?? "application/octet-stream",
      "Content-Length": String(st.size),
      "Content-Disposition": `attachment; filename="${encodeURIComponent(filename)}"`,
    },
  });
});

// ---------------------------------------------------------------------------
// チャンクアップロード
//
// 中断時に「不完全なファイルを最終配置先に残さない」ため、
// チャンクは一旦PROJECTS_ROOT外の一時ディレクトリ（config.uploadsTempDir）に
// 追記していき、完了確認できてから最終配置先へrenameする。
// アップロードの状態はメモリ上のMapで管理する（サーバー再起動をまたぐ
// レジュームはPhase 1のEARS要件に含まれないため作らない）。
// ---------------------------------------------------------------------------

//
// ★ 2026-11-15: 途中で止まったアップロードの一時ファイルが消えずに残り、宣言した大きさを超えて送っても
//   受け取り、complete は POST に無い ?path= を返していた（いつも undefined）。
//   しばらく動きの無いものを消し、大きさを超えたら断り、置いた場所を返す
// ---------------------------------------------------------------------------

type UploadState = {
  tempPath: string;
  finalPath: string;
  /** 返すパス（プロジェクトからの相対） */
  rel: string;
  size: number;
  received: number;
  /** 最後にチャンクを受けた時刻 */
  touchedAt: number;
  /** 書き込み中（チャンクを並べて書かないため） */
  writing: Promise<void>;
};

const uploads = new Map<string, UploadState>();
/** 1 回のアップロードの上限 */
const MAX_UPLOAD_BYTES = 50 * 1024 * 1024 * 1024;
/** この間チャンクが来なければ捨てる */
const UPLOAD_IDLE_MS = 60 * 60 * 1000;

function dropUpload(uploadId: string): void {
  const state = uploads.get(uploadId);
  if (!state) return;
  uploads.delete(uploadId);
  fs.promises.rm(state.tempPath, { force: true }).catch(() => {});
}

let sweeper: NodeJS.Timeout | null = null;
function ensureUploadsDir(): void {
  fs.mkdirSync(config.uploadsTempDir, { recursive: true });
  if (sweeper) return;
  // 前に動いていた backend が残した一時ファイル（メモリの記録は消えているので続けられない）
  for (const f of fs.readdirSync(config.uploadsTempDir)) {
    if (f.endsWith(".part")) fs.rmSync(path.join(config.uploadsTempDir, f), { force: true });
  }
  sweeper = setInterval(() => {
    const now = Date.now();
    for (const [id, st] of uploads) if (now - st.touchedAt > UPLOAD_IDLE_MS) dropUpload(id);
  }, 10 * 60 * 1000);
  sweeper.unref();
}

filesRouter.post("/upload/start", async (c) => {
  const projectRoot = currentProjectRootOrError(c);
  if (projectRoot instanceof Response) return projectRoot;

  const body = await c.req.json<{ path: string; size: number }>();
  const { path: rel, size } = body;

  if (!rel || typeof size !== "number" || !Number.isInteger(size) || size < 0) {
    return c.json({ error: "path and size are required" }, 400);
  }
  if (size > MAX_UPLOAD_BYTES) return c.json({ error: `File too large (${size} bytes)` }, 413);

  let finalPath: string;
  try {
    finalPath = resolveSafe(projectRoot, rel);
  } catch {
    return c.json({ error: "Invalid path" }, 400);
  }
  if (isProtectedPath(projectRoot, finalPath)) return c.json({ error: "This location cannot be written from here" }, 403);

  ensureUploadsDir();
  const uploadId = crypto.randomUUID();
  const tempPath = path.join(config.uploadsTempDir, `${uploadId}.part`);
  await fs.promises.writeFile(tempPath, Buffer.alloc(0));

  uploads.set(uploadId, {
    tempPath,
    finalPath,
    rel: path.relative(projectRoot, finalPath).replace(/\\/g, "/"),
    size,
    received: 0,
    touchedAt: Date.now(),
    writing: Promise.resolve(),
  });

  return c.json({ uploadId });
});

filesRouter.put("/upload/:uploadId/chunk", async (c) => {
  const uploadId = c.req.param("uploadId");
  const state = uploads.get(uploadId);
  if (!state) return c.json({ error: "Unknown uploadId" }, 404);

  const chunk = new Uint8Array(await c.req.arrayBuffer());
  state.touchedAt = Date.now();
  // 書き込みは順に（同じアップロードのチャンクが並んで来ても混ざらないように）
  const write = state.writing.then(async () => {
    if (state.received + chunk.byteLength > state.size) throw new Error("oversize");
    await fs.promises.appendFile(state.tempPath, chunk);
    state.received += chunk.byteLength;
  });
  state.writing = write.catch(() => {});
  try {
    await write;
  } catch (e) {
    if (e instanceof Error && e.message === "oversize") {
      dropUpload(uploadId);
      return c.json({ error: `Upload exceeds declared size (${state.size} bytes)` }, 413);
    }
    throw e;
  }

  return c.json({ received: state.received, size: state.size });
});

filesRouter.post("/upload/:uploadId/complete", async (c) => {
  const uploadId = c.req.param("uploadId");
  const state = uploads.get(uploadId);
  if (!state) return c.json({ error: "Unknown uploadId" }, 404);
  await state.writing;

  if (state.received !== state.size) {
    return c.json(
      { error: `Incomplete upload: received ${state.received} of ${state.size} bytes` },
      400,
    );
  }

  fs.mkdirSync(path.dirname(state.finalPath), { recursive: true });
  try {
    fs.renameSync(state.tempPath, state.finalPath);
  } catch (e) {
    // uploadsTempDir（既定: OS一時ディレクトリ）とプロジェクトディレクトリが
    // 別ファイルシステム上にある場合、renameは`EXDEV`で失敗する
    // （Linuxでは/tmpがtmpfsで他マウントと分かれているのがよくあるケース）。
    // その場合はコピー後に元ファイルを消すことで代替する
    if ((e as NodeJS.ErrnoException).code !== "EXDEV") throw e;
    fs.copyFileSync(state.tempPath, state.finalPath);
    fs.unlinkSync(state.tempPath);
  }
  uploads.delete(uploadId);

  await queueRefresh(state.finalPath);
  return c.json({ path: state.rel, saved: true });
});

filesRouter.delete("/upload/:uploadId", (c) => {
  const uploadId = c.req.param("uploadId");
  const state = uploads.get(uploadId);
  if (!state) return c.json({ error: "Unknown uploadId" }, 404);

  dropUpload(uploadId);

  return c.json({ aborted: true });
});

// ---------------------------------------------------------------------------
// POST /api/files/import-package
// プロジェクト内に置いた .unitypackage を取り込む。
//
// 改変は「アバター本体と衣装の unitypackage を取り込む」から始まる。
// ジョブ（`package-import`）は前からあったが、**画面から投げる口が無かった**ので、
// アップロードしたファイルがプロジェクト直下に置かれたまま先へ進めなかった
// （`dev/active/avatar-kaihen-e2e/findings.md`）。
//
// `/api/jobs` に直接投げさせないのはシーン作成と同じ理由で、
// Unityを起動してから「そんなファイルは無い」と分かるのでは20秒待たせるため。
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// POST /api/files/duplicate   { path }
//
// アセットを同じ場所に複製する（Unity の AssetDatabase.CopyAsset。ファイルを写すだけだと
// GUID が重なる）。ツールがファイル保存の画面で新しいアセットを作らせる場面（FaceEmo の
// 「新規 Clip」など）の代わりに、既存を複製してから割り当てる。新しいファイルを作るだけで
// 既存のものは書き換えないので、操作履歴には載せない
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// アセットのサムネイル（Project のアイコン表示。Unity の AssetPreview）
//
// POST /api/files/previews { paths: string[] } → { previews: { [path]: url }, pending: string[] }
// pending はまだ Unity が作っている途中のもの（呼ぶ側が少し待って頼み直す）。読むだけなのでキューは
// 通さないが、常駐への呼び出しは runUnityJob を通す（起動し直す処理とすれ違わないため）
// ---------------------------------------------------------------------------
const PREVIEW_LINE = /\[UnibridgeTools\] asset-previews (\{.*\})/;

function previewDir(): string {
  // プロジェクトごとに分ける（GUID はプロジェクトの中でしか一意でない）
  const project = path.basename(requireCurrentProjectPath());
  return path.join(config.screenshotDir, "asset-previews", project);
}

/**
 * 作ってある絵の URL（無い・アセットの方が新しければ null）。
 * 絵の名前は GUID（`.meta` の `guid:` 行）。Packages の中はフォルダの場所が決まらないので見ない
 */
function cachedPreview(root: string, dir: string, assetPath: string): string | null {
  if (!assetPath.startsWith("Assets/")) return null;
  try {
    const full = path.join(root, assetPath);
    const guid = /^guid: ([0-9a-f]{32})$/m.exec(fs.readFileSync(full + ".meta", "utf-8"))?.[1];
    if (!guid) return null;
    const png = fs.statSync(path.join(dir, guid + ".png"), { throwIfNoEntry: false });
    if (!png) return null;
    const asset = fs.statSync(full);
    if (png.mtimeMs < asset.mtimeMs) return null;
    return `/api/files/previews/${guid}.png?v=${Math.round(png.mtimeMs)}`;
  } catch {
    return null;
  }
}

filesRouter.post("/previews", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { paths?: unknown };
  const paths = Array.isArray(body.paths)
    ? body.paths
        .filter((p): p is string => typeof p === "string")
        .filter((p) => (p.startsWith("Assets/") || p.startsWith("Packages/")) && !p.includes("..") && !p.endsWith(".meta"))
        .slice(0, 200)
    : [];
  if (paths.length === 0) return c.json({ previews: {}, pending: [] });
  try {
    const dir = previewDir();
    fs.mkdirSync(dir, { recursive: true });
    // ★作ってある絵は Unity に頼まずに返す（Unity 側と同じく、絵がアセットより新しければ使える）。
    //   フォルダを開くたび・アセットが増えるたびに全部を常駐へ頼み直し、編集とぶつかっていた
    const previews: Record<string, string> = {};
    const ask: string[] = [];
    const root = requireCurrentProjectPath();
    for (const p of paths) {
      const ready = cachedPreview(root, dir, p);
      if (ready) previews[p] = ready;
      else ask.push(p);
    }
    if (ask.length === 0) return c.json({ previews, pending: [] });
    // 止まっていれば起こさない（作ってある絵だけ返す。起きたら画面が残りを頼み直す）
    if (!isUnityRunning()) return c.json({ previews, pending: ask, unityStopped: true });
    paths.splice(0, paths.length, ...ask);
    // ★ 2026-11-15: 頼みのファイルの名前が決まっていたので、同時に来た頼みが互いの一覧を上書きした。
    //   頼みごとに名前を変え、終わったら消す
    const listFile = path.join(config.screenshotDir, `asset-previews-request-${crypto.randomUUID()}.json`);
    fs.writeFileSync(listFile, JSON.stringify(paths), "utf-8");
    let line: string | null = null;
    try {
      await runUnityJob(
        { executeMethod: "UnibridgeTools.MakeAssetPreviews", idempotent: true, failInModal: true, extraArgs: ["-pathsFile", listFile, "-outDir", dir] },
        (l) => {
          const m = PREVIEW_LINE.exec(l);
          if (m) line = m[1];
        }
      );
    } catch (e) {
      // ダイアログの間は作れないだけ（画面は残りをあとで頼み直す）
      if (!(e instanceof CodedError && e.body().code === "unity_in_modal")) throw e;
    } finally {
      fs.rmSync(listFile, { force: true });
    }
    if (!line) return c.json({ previews, pending: paths });
    const result = JSON.parse(line) as { done: { path: string; file: string }[]; pending: string[] };
    for (const d of result.done) {
      const stat = fs.statSync(path.join(dir, d.file), { throwIfNoEntry: false });
      // 作り直したら URL も変える（ブラウザが前の絵を出し続けないように）
      previews[d.path] = `/api/files/previews/${encodeURIComponent(d.file)}?v=${stat ? Math.round(stat.mtimeMs) : 0}`;
    }
    return c.json({ previews, pending: result.pending });
  } catch (e) {
    if (e instanceof ProjectNotOpenError) return c.json({ error: e.message }, 409);
    return c.json({ error: String(e instanceof Error ? e.message : e) }, 500);
  }
});

filesRouter.get("/previews/:file", (c) => {
  const file = c.req.param("file");
  if (!/^[0-9a-f]{32}\.png$/.test(file)) return c.body(null, 400);
  try {
    const full = path.join(previewDir(), file);
    if (!fs.existsSync(full)) return c.body(null, 404);
    c.header("Content-Type", "image/png");
    c.header("Cache-Control", "private, max-age=86400");
    return c.body(fs.readFileSync(full));
  } catch {
    return c.body(null, 404);
  }
});

/**
 * Project パネルのアセット操作（新規フォルダ・新規作成・名前変更・移動・コピー・削除）。
 * Unity の中で行うので GUID と参照が保たれる。削除は OS のゴミ箱へ（戻せる）
 */
const assetOpSchema = z.object({
  op: z.enum(["create-folder", "create", "rename", "move", "copy", "delete"]),
  path: z.string().min(1).max(1000),
  dest: z.string().max(1000).optional(),
  newName: z.string().min(1).max(200).optional(),
  kind: z.enum(["material", "animation-clip", "animator-controller", "avatar-mask", "script", "scriptable"]).optional(),
  /** kind が scriptable のとき、作る型（GET /creatable が返した type） */
  typeName: z.string().min(1).max(500).optional(),
});

filesRouter.post("/asset-op", async (c) => {
  const projectRoot = currentProjectRootOrError(c);
  if (projectRoot instanceof Response) return projectRoot;
  const parsed = assetOpSchema.safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success) return c.json({ error: parsed.error.message }, 400);
  const d = parsed.data;
  const p = normalizeAssetPath(d.path);
  const dest = d.dest !== undefined ? normalizeAssetPath(d.dest) : undefined;
  if (!p || dest === null) return c.json(apiError("bad_asset_path", { path: d.path }), 400);
  if (d.newName && /[\\/]/.test(d.newName)) return c.json(apiError("bad_asset_path", { path: d.newName }), 400);
  if (!fs.existsSync(path.join(projectRoot, p))) return c.json(apiError("asset_not_found", { path: p }), 404);
  // スクリプトを含むもの（.cs・.dll など）を動かす・消すとコンパイルが走り、常駐の待ち受けが飛ぶ。そのときは起動し直す方で行う
  const scripts = d.op !== "create" && d.op !== "create-folder" && containsScripts(path.join(projectRoot, p));
  const job = await unityQueue.add("asset-op", { name: "asset-op" as never, ...d, path: p, dest, scripts } as never);
  return c.json({ id: String(job.id), status: "queued" }, 202);
});

filesRouter.post("/duplicate", async (c) => {
  const projectRoot = currentProjectRootOrError(c);
  if (projectRoot instanceof Response) return projectRoot;
  const body = (await c.req.json().catch(() => ({}))) as { path?: unknown };
  const rel = typeof body.path === "string" ? body.path.replace(/\\/g, "/") : "";
  const normalized = normalizeAssetPath(rel);
  if (!normalized || normalized === "Assets") {
    return c.json(apiError("bad_asset_path", { path: rel }), 400);
  }
  let abs: string;
  try {
    abs = resolveSafe(projectRoot, normalized);
  } catch {
    return c.json(apiError("bad_asset_path", { path: rel }), 400);
  }
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
    return c.json(apiError("asset_not_found", { path: normalized }), 404);
  }
  const job = await unityQueue.add("asset-duplicate", {
    name: "asset-duplicate" as never,
    assetPath: normalized,
  } as never);
  return c.json({ id: job.id, status: "queued" }, 202);
});

/** プロジェクトの中の .unitypackage・zip の中身。取り込む前に選ぶため */
filesRouter.get("/package-contents", async (c) => {
  const projectRoot = currentProjectRootOrError(c);
  if (projectRoot instanceof Response) return projectRoot;
  const rel = c.req.query("path") ?? "";
  let target: string;
  try {
    target = resolveSafe(projectRoot, rel);
  } catch {
    return c.json(apiError("bad_package_path", { path: rel }), 400);
  }
  return packageContentsResponse(c, target, rel);
});

filesRouter.post("/import-package", async (c) => {
  const projectRoot = currentProjectRootOrError(c);
  if (projectRoot instanceof Response) return projectRoot;

  const body = (await c.req.json().catch(() => ({}))) as { path?: unknown; select?: unknown };
  const rel = typeof body.path === "string" ? body.path : "";

  let target: string;
  try {
    target = resolveSafe(projectRoot, rel);
  } catch {
    return c.json(apiError("bad_package_path", { path: rel }), 400);
  }
  const queued = await queuePackageImport(target, rel, parseSelection(body.select));
  if ("status" in queued) return c.json(queued.body, queued.status);
  const { jobs } = queued;

  // `id` は1つ目（.unitypackage を直接取り込む従来の呼び方の互換）
  return c.json({ id: jobs[0].id, jobs, status: "queued", path: rel }, 202);
});


// ---------------------------------------------------------------------------
// GET /api/files/creatable → { items: [{ menu, fileName, type, order }] }
//
// Project の右クリックの「新規作成」に足す、拡張が登録した作れるもの（Unity の Assets/Create の
// CreateAssetMenu。VRChat の Expressions Menu・Parameters など）。作るのは asset-op の kind: scriptable
// ---------------------------------------------------------------------------
const CREATABLE_LINE = /^\[UnibridgeCreatable\] (\{.*\})$/;

/** 作れるものの控え（プロジェクトごと）。★Unity が止まっていても、前に読んだ一覧を返す（ファイルパネルを開くたびに起こしていた） */
function creatableCachePath(): string {
  return path.join(config.screenshotDir, "creatable.json");
}

filesRouter.get("/creatable", async (c) => {
  if (!isUnityRunning()) {
    try {
      return c.json({ ...JSON.parse(fs.readFileSync(creatableCachePath(), "utf-8")), cached: true });
    } catch {
      return c.json({ items: [], unityStopped: true });
    }
  }
  let got: unknown = null;
  const lines: string[] = [];
  try {
    await runUnityJob({ executeMethod: "UnibridgeTools.ListCreatableAssets", idempotent: true, failInModal: true }, (line) => {
      lines.push(line);
      const m = CREATABLE_LINE.exec(line);
      if (m) got = JSON.parse(m[1]);
    });
  } catch (e) {
    if (e instanceof CodedError) return c.json(e.body(), 409);
    return c.json({ error: e instanceof Error ? e.message : String(e), logs: lines.slice(-10) }, 500);
  }
  if (got) {
    try {
      fs.mkdirSync(config.screenshotDir, { recursive: true });
      fs.writeFileSync(creatableCachePath(), JSON.stringify(got), "utf-8");
    } catch {
      // 控えられなくても返す
    }
  }
  return c.json(got ?? { items: [] });
});

// ---------------------------------------------------------------------------
// POST /api/files/copy-from-project { from, paths, withDependencies?, dryRun? }
//
// 別のプロジェクト（from）のアセットを、今のプロジェクトへ GUID ごと持ってくる（files/cross-project.ts）。
// dryRun なら、持ってくるもの・持ってこないもの（同じ GUID が既にある・同じパスに別のものがある）を返すだけ
// ---------------------------------------------------------------------------
const copyFromSchema = z.object({
  from: z.string().min(1).max(200),
  paths: z.array(z.string().min(1).max(1000)).min(1).max(100),
  withDependencies: z.boolean().optional(),
  dryRun: z.boolean().optional(),
});

filesRouter.post("/copy-from-project", async (c) => {
  const projectRoot = currentProjectRootOrError(c);
  if (projectRoot instanceof Response) return projectRoot;
  const parsed = copyFromSchema.safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success) return c.json({ error: parsed.error.message }, 400);
  const d = parsed.data;
  if (!isValidProjectId(d.from)) return c.json({ error: `bad project id: ${d.from}` }, 400);
  const fromRoot = path.join(config.projectsRoot, d.from);
  if (path.resolve(fromRoot) === path.resolve(projectRoot)) return c.json({ error: "from is the current project" }, 400);
  if (!fs.existsSync(path.join(fromRoot, "Assets"))) return c.json(apiError("project_not_found"), 404);
  const plan = await planCopy(fromRoot, projectRoot, d.paths, d.withDependencies !== false);
  const summary = {
    items: plan.items.map((i) => ({ path: i.path, folder: i.folder, size: i.size })),
    alreadyPresent: plan.alreadyPresent,
    conflicts: plan.conflicts,
    outsideRefs: plan.outsideRefs,
    missing: plan.missing,
    totalBytes: plan.totalBytes,
  };
  if (d.dryRun || plan.items.every((i) => i.folder)) return c.json({ ...summary, queued: false });
  const pkg = await writeCopyPackage(fromRoot, plan.items, `from-${d.from}`);
  const queued = await queuePackageImport(pkg, `${d.from}: ${d.paths.join(", ")}`);
  if ("status" in queued) return c.json(queued.body, queued.status);
  return c.json({ ...summary, queued: true, jobId: queued.id }, 202);
});
