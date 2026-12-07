import { CodedError } from "../api-errors.js";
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
import { JpegH264Encoder, jpegSize, maxBitrateFor, probeVideoEncoder, type EncodedFrame } from "../unity/video-encoder.js";
import { RateController } from "../unity/rate-control.js";
import { reportLog } from "../logs/bus.js";
import {
  browserSession,
  downloadsDir,
  BrowserNotRunningError,
  BrowserUrlError,
  type BrowserInputEvent,
  currentBrowserTab,
  runInBrowserTab,
} from "../browser/session.js";
import { requireCurrentProjectPath, ProjectNotOpenError, projectPathFor } from "../projects/manager.js";
import { isValidProjectId } from "../projects/scope.js";
import { createDaemonKeys, peekDaemonRunning } from "../unity/daemon.js";
import { isInside, samePath } from "../files/paths.js";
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
import { HumanOnlyError, clickRef, readPage, scrollPage, typeRef } from "../browser/page-tools.js";
import { isBlmRel, resolveBlmPath } from "../booth/blm-reader.js";
import { compress } from "hono/compress";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { fetchFonts, isPublicHost, MAX_SERVED_IMAGE_BYTES, toReadable } from "../browser/readable.js";
import { getResource, isServable, putResource, registerUrl, urlRef, type StoredResource } from "../browser/resource-store.js";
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

// どのタブの要求か（ブラウザのパネルごとのタブ。browser/session.ts）。名乗らなければ main
browserRouter.use("*", async (c, next) => {
  const tab = c.req.query("tab") ?? c.req.header("X-Unibridge-Tab") ?? "";
  if (!tab || !/^[A-Za-z0-9_-]{1,40}$/.test(tab)) return next();
  return runInBrowserTab(tab, () => next());
});

function fail(e: unknown) {
  if (e instanceof HumanOnlyError) return { status: 403 as const, body: { error: e.message, code: "browser_human_only" } };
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

// `?load=<n>&dom=<n>` を付けると長いポーリング: その値と同じ間は、変わるか約 20 秒経つまで待って返す（読むモードが
// 変化にすぐ気づくため。前は 1.5 秒ごとに聞いていた）
browserRouter.get("/state", async (c) => {
  const load = Number(c.req.query("load"));
  const dom = Number(c.req.query("dom"));
  if (Number.isInteger(load) && Number.isInteger(dom) && browserSession.running) await browserSession.waitChange(load, dom, 20_000);
  return c.json({
    running: browserSession.running,
    url: browserSession.url,
    title: browserSession.title,
    loadSeq: browserSession.loadSeq,
    docSeq: browserSession.docSeq,
    domSeq: browserSession.domSeq,
    openLink: browserSession.openLink,
    downloads: browserSession.listDownloads(),
  });
});

// 読むモード: 読み込み後のページを 1 枚の HTML にして返す（画面が sandbox の iframe で描く）。
// 動画・canvas・動きは出ない静的なコピー。外へは何も取りに行かない。
// 画像・フォントは `ub-res://<内容の印>` で参照し、中身は GET /api/browser/res/:id で配る（画面のブラウザが近づいた画像だけ読む）。
// ページの DOM が変わったら domSeq が進む（見張りはここで入れる）ので、画面は取り直す時が分かる
// 読むモードで画面から押された要素（印 data-ubn）を、サーバーのページで押す。変わった結果は取り直しで届く
browserRouter.post("/readable/click", async (c) => {
  try {
    const body = (await c.req.json().catch(() => ({}))) as { id?: unknown };
    if (typeof body.id !== "number") return c.json({ ok: false }, 400);
    await browserSession.start();
    return c.json({ ok: await browserSession.clickAnnotated(body.id) });
  } catch (e) {
    const f = fail(e);
    return c.json(f.body, f.status);
  }
});

// 読むモードで画面（静的なコピー）に起きた操作（hover・入力・キー・フォーカス・スクロール・チェック・フォームの送信）を、
// サーバーのページの同じ要素へ送る（まとめて 1 回）。入力の値は記録せず、そのままページへ渡す
const idNum = z.number().int().min(0).max(5_000_000);
const readEvent = z.discriminatedUnion("t", [
  z.object({ t: z.literal("hover"), id: idNum.nullable() }),
  z.object({ t: z.literal("input"), id: idNum, value: z.string().max(200_000) }),
  z.object({ t: z.literal("change"), id: idNum, value: z.string().max(200_000).optional(), checked: z.boolean().optional() }),
  z.object({
    t: z.literal("key"),
    id: idNum,
    type: z.enum(["keydown", "keyup"]),
    key: z.string().min(1).max(32),
    code: z.string().max(32),
    shift: z.boolean().optional(),
    ctrl: z.boolean().optional(),
    alt: z.boolean().optional(),
    meta: z.boolean().optional(),
  }),
  z.object({ t: z.literal("focus"), id: idNum }),
  z.object({ t: z.literal("scroll"), x: z.number().min(0).max(1_000_000), y: z.number().min(0).max(10_000_000) }),
  z.object({
    t: z.literal("submit"),
    formId: idNum,
    submitterId: idNum.optional(),
    fields: z.array(z.object({ id: idNum, value: z.string().max(200_000).optional(), checked: z.boolean().optional() })).max(500),
  }),
]);
browserRouter.post("/readable/events", zValidator("json", z.object({ events: z.array(readEvent).min(1).max(60) })), async (c) => {
  try {
    await browserSession.start();
    await browserSession.readEvents(c.req.valid("json").events);
    return c.json({ ok: true });
  } catch (e) {
    const f = fail(e);
    return c.json(f.body, f.status);
  }
});

// 読むモードの画像・フォント（内容の印で配る。長期キャッシュ）
// URL の印（`u…`）は、まだ取っていなければここで取る（画面が近づいた画像だけ。同じ印は 1 回だけ取りに行く）
const urlFetches = new Map<string, Promise<StoredResource | null>>();
/**
 * 公開の URL から画像を取る（Cookie なし）。リダイレクトは自分でたどり、行き先も公開のホストか確かめる（3 回まで）。
 * 本文は読みながら数え、上限を超えたら止める（content-length が無いときも）
 */
async function fetchPublicImage(url: string, referer: string): Promise<StoredResource | null> {
  try {
    let cur = new URL(url);
    for (let hop = 0; hop < 4; hop++) {
      if (!/^https?:$/.test(cur.protocol) || !isPublicHost(cur.hostname)) return null;
      const res = await fetch(cur.href, { headers: { Referer: referer, Accept: "image/*,*/*;q=0.5" }, redirect: "manual", signal: AbortSignal.timeout(15_000) });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get("location");
        await res.body?.cancel().catch(() => undefined);
        if (!loc) return null;
        cur = new URL(loc, cur);
        continue;
      }
      const type = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
      const len = Number(res.headers.get("content-length") ?? 0);
      if (!res.ok || !isServable(type) || len > MAX_SERVED_IMAGE_BYTES || !res.body) {
        await res.body?.cancel().catch(() => undefined);
        return null;
      }
      const chunks: Buffer[] = [];
      let total = 0;
      for await (const c of res.body as unknown as AsyncIterable<Uint8Array>) {
        total += c.length;
        if (total > MAX_SERVED_IMAGE_BYTES) return null;
        chunks.push(Buffer.from(c));
      }
      return { type, body: Buffer.concat(chunks) };
    }
  } catch {
    /* 取れなかった */
  }
  return null;
}

async function fetchUrlResource(id: string): Promise<StoredResource | null> {
  const ref = urlRef(id);
  if (!ref) return null;
  let p = urlFetches.get(id);
  if (!p) {
    p = (async () => {
      // まずサーバーのブラウザの中で（ページと同じ Cookie）。取れなければ公開の URL として（Cookie なし・公開のホストだけ）。
      // 内側のアドレス（家の LAN・127.0.0.1）へは、ページ自体がそのホストにあるときだけ取りに行く（ページの書いた URL で
      // 内側の機械へ Cookie 付きの GET を飛ばさない）
      let host = "", pageHost = "";
      try {
        host = new URL(ref.url).hostname;
        pageHost = new URL(ref.referer).hostname;
      } catch {
        return null;
      }
      if (!isPublicHost(host) && host !== pageHost) return null;
      let got = await runInBrowserTab(ref.tab, () => browserSession.loadResource(ref.url, MAX_SERVED_IMAGE_BYTES)).catch(() => null);
      if ((!got || !isServable(got.type)) && isPublicHost(host)) got = await fetchPublicImage(ref.url, ref.referer);
      if (!got || !isServable(got.type) || got.body.length === 0) return null;
      putResource(id, got);
      return got;
    })().finally(() => urlFetches.delete(id));
    urlFetches.set(id, p);
  }
  return p;
}

browserRouter.get("/res/:id", async (c) => {
  const id = c.req.param("id");
  const r = getResource(id) ?? (id.startsWith("u") ? await fetchUrlResource(id) : null);
  if (!r) return c.body(null, 404, { "Cache-Control": "no-store" });
  return new Response(r.body, {
    headers: {
      "Content-Type": r.type,
      // 内容の印は中身で決まるので永く持ってよい。URL の印は起動ごとに変わるので、この起動の間だけ
      "Cache-Control": id.startsWith("u") ? "private, max-age=86400" : "public, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
      // 画像として以外で開かれても動かない
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    },
  });
});

/**
 * 読むモードの 1 回分を作る。同じタブ・同じ状態（loadSeq・domSeq・大きさ）の依頼が重なったら（押したあとの取り直し・
 * 操作のあとの取り直し・変化の知らせが重なる）、作っている途中のものか、1.5 秒以内に作ったものに合流させる
 */
type ReadableBuilt = { body: Record<string, unknown>; timing: string };
const readableFlights = new Map<string, { key: string; at: number; p: Promise<ReadableBuilt> }>();
async function buildReadable(prep: boolean, size: { width: number; height: number; scrollbars?: boolean } | null): Promise<ReadableBuilt> {
  const timing: string[] = [];
  let t0 = performance.now();
  const lap = (name: string) => {
    const t1 = performance.now();
    timing.push(`${name};dur=${(t1 - t0).toFixed(1)}`);
    t0 = t1;
  };
  if (size) await browserSession.setReadViewport(size.width, size.height, size.scrollbars);
  lap("viewport");
  const domSeq = browserSession.domSeq;
  const loadSeq = browserSession.loadSeq;
  const docSeq = browserSession.docSeq;
  const { mhtml, fonts, shots, shadowCss, form } = await browserSession.snapshotMhtml(prep, lap);
  const url = browserSession.url;
  const extra = await fetchFonts(fonts, url);
  lap("fonts");
  const tab = currentBrowserTab();
  // canvas・video の今の絵は、内容の印で配る
  const shotIds = new Map<string, string>();
  for (const [ubn, img] of shots) {
    const id = crypto.createHash("sha1").update(img.type).update(img.body).digest("hex").slice(0, 16);
    putResource(id, img);
    shotIds.set(ubn, `ub-res://${id}`);
  }
  const out = toReadable(mhtml, url, browserSession.title, extra, {
    shots: shotIds,
    shadowCss,
    form,
    split: true,
    onResource: (id, type, buf) => putResource(id, { type, body: buf }),
    onUrl: (u) => registerUrl(tab, u, url),
  });
  lap("convert");
  // 中身の印。画面が前の印を送ってきて同じなら、本文を送らない（変化の知らせで取り直しても、見た目が同じことが多い）
  const hash = crypto.createHash("sha1").update(out.html).digest("hex").slice(0, 16);
  return { body: { ...out, hash, loadSeq, docSeq, domSeq }, timing: timing.join(", ") };
}

browserRouter.post("/readable", compress(), async (c) => {
  try {
    await browserSession.start();
    await browserSession.watchExternalLinks().catch(() => undefined);
    await browserSession.watchDom().catch((e) => reportLog("system", `[Browser] watchDom failed: ${e instanceof Error ? e.message : String(e)}`, "error"));
    const body = (await c.req.json().catch(() => ({}))) as { prep?: unknown; width?: unknown; height?: unknown; scrollbars?: unknown; since?: unknown };
    const size = typeof body.width === "number" && typeof body.height === "number"
      ? { width: body.width, height: body.height, ...(typeof body.scrollbars === "boolean" ? { scrollbars: body.scrollbars } : {}) }
      : null;
    const prep = body.prep === true;
    const tab = currentBrowserTab();
    const key = `${browserSession.loadSeq}:${browserSession.domSeq}:${size ? `${Math.round(size.width)}x${Math.round(size.height)}${size.scrollbars === false ? "o" : ""}` : "-"}:${prep}`;
    const cur = readableFlights.get(tab);
    let shared = false;
    let flight: { key: string; at: number; p: Promise<ReadableBuilt> };
    if (cur && cur.key === key && (cur.at === 0 || Date.now() - cur.at < 1500)) {
      flight = cur;
      shared = true;
    } else {
      flight = { key, at: 0, p: buildReadable(prep, size) };
      readableFlights.set(tab, flight);
      void flight.p.then(
        () => (flight.at = Date.now()),
        () => readableFlights.get(tab) === flight && readableFlights.delete(tab),
      );
    }
    const built = await flight.p;
    // 段階ごとの時間（Server-Timing。開発者ツールの Network で見える）。合流したときは shared を付ける
    c.header("Server-Timing", shared ? `shared, ${built.timing}` : built.timing);
    if (typeof body.since === "string" && body.since === built.body.hash) {
      const b = built.body;
      return c.json({ same: true, url: b.url, title: b.title, hash: b.hash, loadSeq: b.loadSeq, docSeq: b.docSeq, domSeq: b.domSeq, html: "" });
    }
    return c.json(built.body);
  } catch (e) {
    const f = fail(e);
    return c.json(f.body, f.status);
  }
});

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
/**
 * 動画のときの受け取り待ちの上限。1回の絵の変化で、足した同じ絵の分を含め2〜3件送るので、JPEG より多く持つ。
 * 1件あたりは小さい（変化した1枚で数 KB〜数十 KB、同じ絵は数百バイト）
 */
const ACK_WINDOW_VIDEO = 8;
/** 絵が止まってから、画質を詰めるために同じ絵を送り直す回数と間隔（Scene の REFINE と同じ考え） */
const REFINE_FRAMES = 3;
const REFINE_AFTER_MS = 250;
const streams = new Map<string, { ack: number; wake: (() => void) | null; rate: RateController | null }>();

// ---------------------------------------------------------------------------
// ★動画（H.264）で流す（?codec=h264）。JPEG は1枚約64KB で、動かしている間は毎秒約1.3MB になり、
//   スマホの回線（外から Tailscale 越し）で詰まった。Scene と同じく ffmpeg で H.264 にし、変わった
//   ところだけを送る（毎秒数十 KB）。回線が細ければ rate-control.ts がビットレートを下げる。
//   ffmpeg が無い・符号化に失敗したときは、その配信は JPEG のまま流す
// ---------------------------------------------------------------------------

browserRouter.get("/stream", async (c) => {
  // ★backend が読み直されるとブラウザも止まる。画面がつなぎ直してきたら起こし直す
  //   （ログインしたままの状態はプロファイルに残っているので、開き直せば続きから使える）
  void browserSession.start().catch(() => {});
  const sid = crypto.randomUUID();
  let encoderInfo = c.req.query("codec") === "h264" ? await probeVideoEncoder() : null;
  const s = { ack: 0, wake: null as (() => void) | null, rate: encoderInfo ? new RateController() : null };
  streams.set(sid, s);
  if (encoderInfo) {
    const sink = c.req.query("sink") === "mse" ? "MSE" : "WebCodecs";
    reportLog("system", `[Browser] 動画で流します（${encoderInfo.encoder}、${sink}）`);
  }
  const signal = c.req.raw.signal;
  let sent = 0;
  let lastFrame = 0;
  let encoder: JpegH264Encoder | null = null;
  /** 送る順に並べた、まだ送っていない分（動画は1枚の JPEG から数件出る） */
  const outbox: Uint8Array[] = [];
  let lastJpeg: { jpeg: Buffer; width: number; height: number } | null = null;
  let refine = 0;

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

  const closeEncoder = () => {
    encoder?.close();
    encoder = null;
  };

  /** JPEG を動画にして outbox に積む。失敗したら、この配信は以後 JPEG（false を返す） */
  const encodeInto = async (jpeg: Buffer, width: number, height: number): Promise<boolean> => {
    const info = encoderInfo;
    const rate = s.rate;
    if (!info || !rate) return false;
    try {
      const px = jpegSize(jpeg) ?? { width, height };
      const max = maxBitrateFor(px.width, px.height, 30);
      rate.update(Date.now(), max, sent + 1);
      const bitrate = rate.bitrate(max);
      if (!encoder || encoder.width !== px.width || encoder.height !== px.height || encoder.bitrate !== bitrate) {
        closeEncoder();
        encoder = new JpegH264Encoder(info, px.width, px.height, bitrate);
      }
      const encStarted = Date.now();
      const frames: EncodedFrame[] = await encoder.encode(jpeg);
      const encodeMs = Date.now() - encStarted;
      for (const f of frames) {
        // MSE は箱（fMP4）に絵の大きさを書くので、設定と一緒に渡す（偶数にそろえた大きさ）
        if (f.config) {
          outbox.push(
            packMessage({ type: "config", width: Math.ceil(px.width / 2) * 2, height: Math.ceil(px.height / 2) * 2 }, f.config),
          );
        }
        sent += 1;
        rate.onSent(sent, Date.now());
        outbox.push(
          packMessage(
            {
              type: "frame",
              seq: sent,
              codec: "h264",
              key: f.key,
              width,
              height,
              url: browserSession.url,
              title: browserSession.title,
              sentAt: Date.now(),
              // 測るため: 元の絵（Chromium の1枚）の番号と、符号化にかかった時間
              src: lastFrame,
              encodeMs,
            },
            f.data,
          ),
        );
      }
      return true;
    } catch (e) {
      if (signal.aborted) return true;
      reportLog(
        "system",
        `[Browser] 動画にできなかったので、この配信は JPEG に切り替えます: ${e instanceof Error ? e.message : String(e)}`,
        "warn",
      );
      closeEncoder();
      encoderInfo = null;
      return false;
    }
  };

  // ★pull は応答を書き出す側から呼ばれ、要求のタブが引き継がれない。作った時のタブで動かす
  const tabOfStream = currentBrowserTab();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(packMessage({ type: "hello", sid, codec: encoderInfo ? "h264" : "jpeg" }));
    },
    pull(controller) {
      return runInBrowserTab(tabOfStream, () => pullBrowserFrame(controller));
    },
    cancel() {
      streams.delete(sid);
      closeEncoder();
    },
  });
  async function pullBrowserFrame(controller: ReadableStreamDefaultController<Uint8Array>) {
    {
      while (!signal.aborted) {
        const next = outbox.shift();
        if (next) {
          controller.enqueue(next);
          return;
        }
        if (sent - s.ack >= (encoderInfo ? ACK_WINDOW_VIDEO : ACK_WINDOW)) {
          await waitAck();
          continue;
        }
        if (!browserSession.running || !browserSession.attached) {
          // 動いていない・このタブのページが無くなった。起こし直してページを付ける（同時に何度呼んでも1回）
          void browserSession.start().catch(() => {});
          await new Promise((r) => setTimeout(r, 500));
          continue;
        }
        const refining = encoderInfo !== null && refine > 0 && lastJpeg !== null;
        const frame = await browserSession.nextFrame(lastFrame, refining ? REFINE_AFTER_MS : 2000);
        if (!frame || frame.seq <= lastFrame) {
          // 止まった。動画なら同じ絵を送り直して細部を詰める
          if (refining && lastJpeg) {
            refine -= 1;
            await encodeInto(lastJpeg.jpeg, lastJpeg.width, lastJpeg.height);
          }
          continue;
        }
        lastFrame = frame.seq;
        if (encoderInfo) {
          lastJpeg = { jpeg: frame.jpeg, width: frame.width, height: frame.height };
          refine = REFINE_FRAMES;
          if (await encodeInto(frame.jpeg, frame.width, frame.height)) continue;
        }
        sent += 1;
        controller.enqueue(
          packMessage(
            { type: "frame", seq: sent, codec: "jpeg", width: frame.width, height: frame.height, url: browserSession.url, title: browserSession.title },
            frame.jpeg,
          ),
        );
        return;
      }
      controller.close();
    }
  }
  signal.addEventListener("abort", () => {
    streams.delete(sid);
    closeEncoder();
  });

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
  const body = (await c.req.json().catch(() => ({}))) as { ack?: unknown; delay?: unknown };
  if (typeof body.ack === "number") {
    s.ack = Math.max(s.ack, body.ack);
    s.rate?.onAck(body.ack, Date.now(), typeof body.delay === "number" ? body.delay : null);
  }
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

/**
 * 読むだけの操作（取り込み・中身の表示・サムネイル）で使うパスの解決。downloads の中に加えて、
 * BOOTH Library Manager のフォルダ（`blm:b<品 id>/...`）を**読み取り専用で**許可する。
 * 削除・名前の変更・移動などの書く操作は今までどおり resolveDownload（downloads の中だけ）
 */
function resolveReadable(rel: string): string {
  if (isBlmRel(rel)) {
    try {
      return resolveBlmPath(rel);
    } catch {
      throw new DownloadPathError(rel);
    }
  }
  return resolveDownload(rel);
}

function pathError(e: unknown) {
  if (e instanceof CodedError) return e.body();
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

/**
 * 名前（id）からプロジェクトの場所。無ければ null。
 * ★ 2026-11-15: サムネイル・検索・一覧のたびに scanProjects()（全プロジェクトを読む）を呼んでいた。
 *   id を確かめて場所を引き、Assets があるかだけ見る
 */
async function projectRoot(id: string): Promise<string | null> {
  if (!isValidProjectId(id)) return null;
  const root = projectPathFor(id);
  try {
    return (await fs.promises.stat(path.join(root, "Assets"))).isDirectory() ? root : null;
  } catch {
    return null;
  }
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
      abs = resolveReadable(rel);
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

/**
 * 開いているプロジェクトの Assets の中か（Unity の中で操作するもの）。
 * ★ 2026-11-15: rel を整えずに前方一致で見ていたので、`./Assets`・`Foo/../Assets`・（Windows の）`assets` で
 *   すり抜けた。見るのも頼んだタブのプロジェクトだけで、ほかのタブで Unity が開いているプロジェクトは素通りだった。
 *   絶対パスにして root/Assets と比べ（Windows は大文字小文字を見ない）、Unity が動いているプロジェクトも含める
 */
function inOpenAssets(loc: FsLoc, rel: string): boolean {
  if (loc.kind !== "project") return false;
  let open = false;
  try {
    open = samePath(requireCurrentProjectPath(), loc.root);
  } catch {
    // 開いているプロジェクトが無い
  }
  if (!open) open = createDaemonKeys().includes(loc.project) && peekDaemonRunning(loc.project);
  if (!open) return false;
  const abs = path.resolve(loc.root, rel.replace(/^[/\\]+/, ""));
  return isInside(path.join(loc.root, "Assets"), abs);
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
    if (e instanceof CodedError) return c.json(e.body(), 500);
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
    abs = resolveReadable(rel);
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
    abs = resolveReadable(rel);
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
