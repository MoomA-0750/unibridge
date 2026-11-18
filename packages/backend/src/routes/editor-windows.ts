import { Hono } from "hono";
import fs from "fs";
import path from "path";
import { config } from "../config.js";
import { apiError, CodedError } from "../api-errors.js";
import { runUnityJob } from "../unity/process.js";
import { requireWindowsUsable, throwIfNeedsGui } from "../unity/window-gate.js";
import { isDaemonInModal } from "../unity/daemon.js";
import { runEditorWindowInput } from "../unity/editor-window-input.js";
import { beginHistoryEntry, finishHistoryEntry } from "../history/store.js";
import { editorWindowInputSchema as modalInputSchema } from "./jobs.js";
import type { EditorWindowInputJobData } from "../jobs/types.js";
import { unityQueue } from "../jobs/queue.js";
import { isReadOnlyJob } from "../jobs/quiet.js";
import { wakePreviewStreams } from "./preview.js";

// ---------------------------------------------------------------------------
// /api/editor-windows
//
// Unityの `EditorWindow` を開いて撮る（L3-b）。Unity側は `UnibridgeWindows.cs`。
//
// **BullMQには載せないが `runUnityJob` は必ず通す**（7.4）。キューを外すのは
// Redis往復とジョブのライフサイクルを避けるためで、`runUnityJob` を外す理由は無い。
// あれは3つを担っている:
//   1. Unityの二重起動の防止（`ensureDaemon` を外から呼ぶと2つ目が起動しうる。
//      macOSにクラッシュとして記録され、以降Unityを開くたびにダイアログが出る）
//   2. `chain` による直列化
//   3. Unity側スクリプトの配置確認
// preview（routes/preview.ts）が既にこの形。**同じ形にする。**
//
// ★**押す（入力）はここに置いていない。** 入力は書き込む操作で、履歴が要る（L3-c）。
// 履歴は worker の中で作られるので、キューを通らない経路には控えが1件も残らない。
// 撮る＝キュー外 / 押す＝キュー内、で割った。押す方は
// `POST /api/jobs { name: "editor-window-input" }` →
// `unity/editor-window-input.ts`。門（`requireWindowsUsable`）は両方から使うので
// `unity/window-gate.ts` に出してある。
// ---------------------------------------------------------------------------

export const editorWindowsRouter = new Hono();

/** Unity側が固定名で書いたJSONを読む */
function readWindowJson(fileName: string) {
  const jsonPath = path.join(config.screenshotDir, fileName);
  if (!fs.existsSync(jsonPath)) {
    return { status: 404 as const, body: apiError("editor_windows_not_listed") };
  }
  try {
    return { status: 200 as const, body: JSON.parse(fs.readFileSync(jsonPath, "utf-8")) };
  } catch (e) {
    return {
      status: 500 as const,
      body: apiError("parse_failed", { file: fileName, detail: String(e) }),
    };
  }
}

/** 失敗の理由はUnityのログ行にしか無いことがある（menus と同じ扱い） */
function failure(e: unknown, lines: string[]) {
  try {
    throwIfNeedsGui(lines);
  } catch (gui) {
    e = gui;
  }
  if (e instanceof CodedError) return { status: 400 as const, body: e.body() };
  return {
    status: 500 as const,
    body: {
      ...apiError("editor_window_failed", {
        detail: e instanceof Error ? e.message : String(e),
      }),
      logs: lines.slice(-10),
    },
  };
}

function numberField(v: unknown): string | null {
  if (v === undefined || v === null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? String(n) : null;
}

// ---------------------------------------------------------------------------
// 一覧（読むだけ）
// ---------------------------------------------------------------------------

/**
 * 開ける型の一覧。**宣言元アセンブリごと返る**ので、frontendは型名を知らずに
 * 「本体以外のものだけ」のような絞り方ができる。
 * どの型を開くかの対応表はコードではなく `~/.unibridge/tool-data/` 側に置く
 */
editorWindowsRouter.get("/types", async (c) => {
  const lines: string[] = [];
  try {
    requireWindowsUsable();
    await runUnityJob(
      {
        executeMethod: "UnibridgeTools.ListEditorWindowTypes",
        idempotent: true,
        extraArgs: [],
      },
      (l) => lines.push(l)
    );
    const r = readWindowJson("editor-window-types.json");
    return c.json(r.body, r.status);
  } catch (e) {
    const f = failure(e, lines);
    return c.json(f.body, f.status);
  }
});

/** 今開いている窓。**`HostView` か `DockArea` かが必ず入る**（撮れるかどうか） */
editorWindowsRouter.get("/", async (c) => {
  const lines: string[] = [];
  try {
    requireWindowsUsable();
    await runUnityJob(
      {
        executeMethod: "UnibridgeTools.ListEditorWindows",
        idempotent: true,
        extraArgs: [],
        // ツールの確認ダイアログが開いている間も、その窓を探せるように
        modalPassthrough: true,
      },
      (l) => lines.push(l)
    );
    const r = readWindowJson("editor-windows.json");
    return c.json(r.body, r.status);
  } catch (e) {
    const f = failure(e, lines);
    return c.json(f.body, f.status);
  }
});

// ---------------------------------------------------------------------------
// 開く / 閉じる
// ---------------------------------------------------------------------------

/** Unity側が1行で返してくるもの（`[UnibridgeWindows] window {...}`） */
const WINDOW_LINE = /^\[UnibridgeWindows\] window (\{.*\})$/;
/** `[UnibridgeWindows] capture {...}` */
const CAPTURE_LINE = /^\[UnibridgeWindows\] capture (\{.*\})$/;
/** `[UnibridgeWindows] target {...}` */
const TARGET_LINE = /^\[UnibridgeWindows\] target (\{.*\})$/;

/**
 * 型を浮かせて開く。
 *
 * **`idempotent` は付けない**（D20）。Unity側は `CreateInstance` を使うので
 * 重複排除が無く、再送すると窓が2枚できる
 */
editorWindowsRouter.post("/open", async (c) => {
  const lines: string[] = [];
  try {
    requireWindowsUsable();

    const body = await c.req.json().catch(() => null);
    const type = body && typeof body.type === "string" ? body.type.trim() : "";
    if (!type) return c.json(apiError("editor_window_type_required"), 400);

    const args = ["-windowType", type];
    for (const key of ["x", "y", "width", "height"] as const) {
      const v = numberField(body?.[key]);
      if (v !== null) args.push(`-${key}`, v);
    }

    let opened: string | null = null;
    await runUnityJob(
      { executeMethod: "UnibridgeTools.OpenEditorWindow", extraArgs: args },
      (l) => {
        lines.push(l);
        const m = WINDOW_LINE.exec(l);
        if (m) opened = m[1];
      }
    );

    if (!opened) {
      // 成功したのに窓が返っていない＝こちらがログ行を取り落としている
      return c.json({ ...apiError("editor_window_no_result"), logs: lines.slice(-10) }, 500);
    }
    return c.json(JSON.parse(opened));
  } catch (e) {
    const f = failure(e, lines);
    return c.json(f.body, f.status);
  }
});

/**
 * Inspector のプレビュー（下の帯）を別の窓にする（本家の「Convert to Floating Window」）。
 * 作った PreviewWindow を返す。もう出してあれば、それを返す（2枚にしない）
 */
editorWindowsRouter.post("/:id/detach-preview", async (c) => {
  const lines: string[] = [];
  try {
    requireWindowsUsable();
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id)) return c.json(apiError("editor_window_type_required"), 400);
    let opened: string | null = null;
    await runUnityJob(
      { executeMethod: "UnibridgeTools.DetachInspectorPreview", extraArgs: ["-windowId", String(id), "-width", "480", "-height", "420"] },
      (l) => {
        lines.push(l);
        const m = WINDOW_LINE.exec(l);
        if (m) opened = m[1];
      }
    );
    if (!opened) return c.json({ ...apiError("editor_window_no_result"), logs: lines.slice(-10) }, 500);
    return c.json(JSON.parse(opened));
  } catch (e) {
    const f = failure(e, lines);
    return c.json(f.body, f.status);
  }
});

/**
 * 窓に対象を差して固定する（L3-a2 の実装。F29）。
 *
 * **これが無いとインスペクタは空のまま**。インスペクタは `Selection` を見るが、
 * D22は「`Selection` はリクエストを跨いで持ち越さない」を要求するので、
 * 次のリクエストで撮った時にはもう何も選ばれていない（F31-3で実際に空を撮っている）。
 * Unity側で「立てる→描かせる→施錠する→戻す」をやり、跨いで残るのは施錠だけにする。
 *
 * `targetId` を省くと施錠を外す（選択に追従する状態に戻す）。
 * **キューには載せない**——アセットは1バイトも書かないし、
 * 画面に何を映すかの話は撮る側と同じ扱いでよい
 */
editorWindowsRouter.post("/:id/target", async (c) => {
  const lines: string[] = [];
  try {
    requireWindowsUsable();
    // ★Unity がダイアログ（モーダル）の中で止まっている間は、差し替え・大きさの変更は後ろに積まれて
    //   時間切れになり、画面には「backend につながらない」と出ていた（Setup Outfit のエラーの窓で実測）。
    //   すぐ断って、ダイアログに答えるよう伝える
    if (await isDaemonInModal()) return c.json(apiError("unity_in_modal"), 409);
    const id = c.req.param("id");
    const body = await c.req.json().catch(() => null);
    const targetId =
      body && typeof body.targetId === "string" ? body.targetId.trim() : "";
    // Project で選んだアセット（targetId より優先。Inspector にそのアセットを出す）
    const assetPath =
      body && typeof body.assetPath === "string" && !body.assetPath.includes("..") ? body.assetPath.trim() : "";
    // 複数（Hierarchy で複数選んでいる）。Inspector はまとめて直す表示になる
    const targetIds =
      body && Array.isArray(body.targetIds)
        ? (body.targetIds as unknown[]).filter((x): x is string => typeof x === "string" && x !== "" && !x.includes(","))
        : [];

    // 複数のアセット（Project で複数選んでいる）。テクスチャの取り込み設定をまとめて直すなど
    const assetPaths =
      body && Array.isArray(body.assetPaths)
        ? (body.assetPaths as unknown[]).filter(
            (x): x is string => typeof x === "string" && x !== "" && !x.includes("|") && !x.includes(".."),
          )
        : [];

    let result: string | null = null;
    await runUnityJob(
      {
        executeMethod: "UnibridgeTools.SetEditorWindowTarget",
        extraArgs: [
          "-windowId",
          id,
          ...(assetPaths.length > 1
            ? ["-assetPaths", assetPaths.join("|")]
            : assetPath
            ? ["-assetPath", assetPath]
            : targetIds.length > 1
              ? ["-targetIds", targetIds.join(",")]
              : targetId
                ? ["-targetId", targetId]
                : []),
        ],
      },
      (l) => {
        lines.push(l);
        const m = TARGET_LINE.exec(l);
        if (m) result = m[1];
      }
    );

    if (!result) {
      return c.json({ ...apiError("editor_window_no_result"), logs: lines.slice(-10) }, 500);
    }
    return c.json(JSON.parse(result));
  } catch (e) {
    const f = failure(e, lines);
    return c.json(f.body, f.status);
  }
});

/** 大きさを変える（画面のタブの幅に合わせる） */
editorWindowsRouter.post("/:id/resize", async (c) => {
  const lines: string[] = [];
  try {
    requireWindowsUsable();
    // ★Unity がダイアログ（モーダル）の中で止まっている間は、差し替え・大きさの変更は後ろに積まれて
    //   時間切れになり、画面には「backend につながらない」と出ていた（Setup Outfit のエラーの窓で実測）。
    //   大きさの変更はキューを通さずに通す（ダイアログ自身をパネルの幅に合わせるため。合わせないと
    //   右端の「OK」が切れた）
    const modal = await isDaemonInModal();
    const id = c.req.param("id");
    const body = (await c.req.json().catch(() => ({}))) as { width?: number; height?: number };
    const args = ["-windowId", id];
    if (typeof body.width === "number" && body.width > 0) args.push("-width", String(Math.round(body.width)));
    if (typeof body.height === "number" && body.height > 0) args.push("-height", String(Math.round(body.height)));
    await runUnityJob(
      { executeMethod: "UnibridgeTools.ResizeEditorWindow", extraArgs: args, modalPassthrough: modal },
      (l) => lines.push(l)
    );
    return c.json({ ok: true, id: Number(id) });
  } catch (e) {
    const f = failure(e, lines);
    return c.json(f.body, f.status);
  }
});

/** 閉じる。**無いと開いたものが溜まる一方**（重複排除が無いため） */
editorWindowsRouter.post("/:id/close", async (c) => {
  const lines: string[] = [];
  try {
    requireWindowsUsable();
    const id = c.req.param("id");
    await runUnityJob(
      { executeMethod: "UnibridgeTools.CloseEditorWindow", extraArgs: ["-windowId", id] },
      (l) => lines.push(l)
    );
    return c.json({ ok: true, id: Number(id) });
  } catch (e) {
    const f = failure(e, lines);
    return c.json(f.body, f.status);
  }
});

// ---------------------------------------------------------------------------
// 撮る
// ---------------------------------------------------------------------------

/** 出力ファイルの取り合いを避けるための連番（preview と同じ） */
let captureSeq = 0;

/**
 * 1枚撮ってPNGを返す。メタは `X-Editor-Window` ヘッダにJSONで載せる
 * （preview の `X-Preview-Pose` と同じ形）。
 *
 * **GETではなくPOST**（7.4）。`RepaintImmediately()` を伴う副作用があり、
 * GETだとブラウザやプロキシの先読みで意図しないタイミングに走る。
 *
 * ★メタに入る `generation` / `id` / `hash` / `position` は飾りではない:
 *   - `generation` … 常駐が落ちて上がり直したら変わる。**古い座標のクリックを弾く**（L3-c）
 *   - `position`   … リクエストを跨いで動く。**frontendにキャッシュさせない**（F29-6）
 *   - `hash`       … 「押しても絵が変わらなかった」を失敗ではなく事実として言うため
 */
editorWindowsRouter.post("/:id/capture", async (c) => {
  const lines: string[] = [];
  const outPath = path.join(config.screenshotDir, `editor-window-${captureSeq++}.png`);
  try {
    requireWindowsUsable();
    const id = c.req.param("id");

    let meta: string | null = null;
    await runUnityJob(
      {
        executeMethod: "UnibridgeTools.CaptureEditorWindow",
        idempotent: true,
        // ツールの確認ダイアログが開いている間も撮れるように
        modalPassthrough: true,
        extraArgs: [
          "-windowId", id, "-out", outPath,
          ...(/^(1(\.\d+)?|2(\.\d+)?|3)$/.test(c.req.query("pixelScale") ?? "") ? ["-pixelScale", c.req.query("pixelScale")!] : []),
        ],
      },
      (l) => {
        lines.push(l);
        const m = CAPTURE_LINE.exec(l);
        if (m) meta = m[1];
      }
    );

    const buf = fs.readFileSync(outPath);
    c.header("Content-Type", "image/png");
    c.header("Content-Length", String(buf.length));
    c.header("Cache-Control", "no-store");
    if (meta) c.header("X-Editor-Window", meta);
    return c.body(buf);
  } catch (e) {
    const f = failure(e, lines);
    return c.json(f.body, f.status);
  } finally {
    try {
      fs.unlinkSync(outPath);
    } catch {
      // 撮れなかった場合は存在しない
    }
  }
});

// ---------------------------------------------------------------------------
// POST /api/editor-windows/:id/elements
//
// 撮影と同じ描き直しの間に、窓が描いた要素（位置・文字・状態・スタイル名）を
// 記録して返す。ブラウザはこれを本物の部品として描き直す（画像は、横取りできない
// 部分を埋めるのと、位置合わせの確認に使う）。
// 記録できない（Harmony が無い等）場合は ok:false と理由を返す。呼ぶ側は画像に戻る
// ---------------------------------------------------------------------------
editorWindowsRouter.post("/:id/elements", async (c) => {
  const lines: string[] = [];
  const seq = captureSeq++;
  // 要素の一覧と一緒に返す絵は JPEG（Unity 側が -elementsOut のときだけそうする）
  const outPath = path.join(config.screenshotDir, `editor-window-${seq}.jpg`);
  const elementsPath = path.join(config.screenshotDir, `editor-window-${seq}.json`);
  try {
    requireWindowsUsable();
    const id = c.req.param("id");

    let meta: string | null = null;
    await runUnityJob(
      {
        executeMethod: "UnibridgeTools.CaptureEditorWindow",
        idempotent: true,
        modalPassthrough: true,
        extraArgs: [
          "-windowId",
          id,
          "-out",
          outPath,
          "-elementsOut",
          elementsPath,
          // UI Toolkit の部分の絵の配色（画面と同じ）。それ以外の値は渡さない
          ...(["light", "dark"].includes(c.req.query("uiTheme") ?? "") ? ["-uiTheme", c.req.query("uiTheme")!] : []),
          // 画素の細かい画面のために倍率を上げて撮る（1〜3。それ以外は渡さない）
          ...(/^(1(\.\d+)?|2(\.\d+)?|3)$/.test(c.req.query("pixelScale") ?? "") ? ["-pixelScale", c.req.query("pixelScale")!] : []),
        ],
      },
      (l) => {
        lines.push(l);
        const m = CAPTURE_LINE.exec(l);
        if (m) meta = m[1];
      }
    );

    const list = JSON.parse(fs.readFileSync(elementsPath, "utf-8")) as {
      ok: boolean;
      reason: string;
      elements: unknown[];
    };
    const png = fs.readFileSync(outPath);
    c.header("Cache-Control", "no-store");
    return c.json({
      meta: meta ? JSON.parse(meta) : null,
      ok: list.ok,
      reason: list.reason,
      elements: list.elements,
      image: `data:image/jpeg;base64,${png.toString("base64")}`,
    });
  } catch (e) {
    const f = failure(e, lines);
    return c.json(f.body, f.status);
  } finally {
    for (const p of [outPath, elementsPath]) {
      try {
        fs.unlinkSync(p);
      } catch {
        // 撮れなかった場合は存在しない
      }
    }
  }
});

// ---------------------------------------------------------------------------
// POST /api/editor-windows/:id/live-input   { generation, events, undoMergeKey }
//
// **スライダーを引いている間の値の送り。** 仕事の列も撮り直しも通さず、常駐へ直接送る。
// 列（BullMQ）・状態の問い合わせ・Inspector の撮り直し（2〜3回）を1回ずつ挟むと、
// 引いている間は姿が付いてこず、離してから数百ms〜1秒以上遅れて動いていた。
//
// 押す操作は普段列を通す（追い越させない）。ここは引いている途中の値だけで、離したときは
// 今までどおり列を通して確定する（同じ undoMergeKey を付けるので、Ctrl+Z は1回で戻る）。
// 書き込む仕事が走っている・待っているときは、追い越さないように断る（409。画面は離すまで送らない）。
// 送ったら Scene・Game の配信を起こす（止まっている間は 0.4 秒おきにしか描かない）
// ---------------------------------------------------------------------------
editorWindowsRouter.post("/:id/live-input", async (c) => {
  const lines: string[] = [];
  try {
    requireWindowsUsable();
    const body = (await c.req.json().catch(() => null)) as {
      generation?: unknown;
      events?: unknown;
      undoMergeKey?: unknown;
    } | null;
    const parsed = modalInputSchema.safeParse({
      name: "editor-window-input",
      windowId: Number(c.req.param("id")),
      generation: body?.generation,
      events: body?.events,
      undoMergeKey: body?.undoMergeKey,
    });
    if (!parsed.success || !parsed.data.undoMergeKey) {
      return c.json({ error: parsed.success ? "undoMergeKey is required" : parsed.error.message }, 400);
    }
    const queued = await unityQueue.getJobs(["active", "waiting", "prioritized", "delayed"], 0, 50);
    if (queued.some((j) => j?.data && !isReadOnlyJob(j.data))) {
      return c.json(apiError("editor_window_live_busy"), 409);
    }
    const outcome = await runEditorWindowInput(parsed.data as EditorWindowInputJobData, (l) => lines.push(l));
    wakePreviewStreams();
    return c.json({ result: outcome.result });
  } catch (e) {
    const f = failure(e, lines);
    return c.json(f.body, f.status);
  }
});

// ---------------------------------------------------------------------------
// POST /api/editor-windows/:id/modal-input   { generation, events }
//
// **ツールの確認ダイアログ（モーダル）が開いている間だけ**、キューを通さずに押す。
//
// 押す操作は普段キューを通す（plan.md 7.4）。だがモーダルを開いたのはキューの先頭で
// 走っているその入力ジョブ自身で、Unity の中で止まっている。キューに積むと
// 永遠に順番が来ず、ダイアログの「OK」を押せない（出口がキャンセルだけになる）。
// ここで押すのはそのジョブを終わらせるための入力なので、追い越しにはならない。
//
// モーダル中でなければ断る（普段の入力をキューの外に逃がす口にしない）。
// 操作履歴には普段の入力と同じ形で残す
// ---------------------------------------------------------------------------
editorWindowsRouter.post("/:id/modal-input", async (c) => {
  const lines: string[] = [];
  try {
    requireWindowsUsable();
    if (!(await isDaemonInModal())) {
      return c.json(apiError("editor_window_not_modal"), 409);
    }
    const body = (await c.req.json().catch(() => null)) as {
      generation?: unknown;
      events?: unknown;
      anchor?: unknown;
    } | null;
    const parsed = modalInputSchema.safeParse({
      name: "editor-window-input",
      windowId: Number(c.req.param("id")),
      generation: body?.generation,
      events: body?.events,
      anchor: body?.anchor,
    });
    if (!parsed.success) {
      return c.json({ error: parsed.error.message }, 400);
    }
    const data = parsed.data as EditorWindowInputJobData;
    const history = beginHistoryEntry(data, `modal-${Date.now()}`);
    try {
      const outcome = await runEditorWindowInput(data, (l) => lines.push(l), {
        modalPassthrough: true,
      });
      finishHistoryEntry(history, { state: "completed" });
      return c.json({ result: outcome.result });
    } catch (e) {
      finishHistoryEntry(history, { state: "failed", error: String(e) });
      throw e;
    }
  } catch (e) {
    const f = failure(e, lines);
    return c.json(f.body, f.status);
  }
});
