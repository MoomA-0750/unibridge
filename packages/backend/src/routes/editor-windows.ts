import { Hono } from "hono";
import fs from "fs";
import path from "path";
import { config } from "../config.js";
import { apiError, CodedError } from "../api-errors.js";
import { runUnityJob, isSpawnedUnityRunning } from "../unity/process.js";
import { getDaemonStatus } from "../unity/daemon.js";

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
// ★**押す（入力）はここに置かない。** 入力は書き込む操作で、履歴が要る（L3-c）。
// 履歴は worker の中で作られるので、キューを通らない経路には控えが1件も残らない。
// 撮る＝キュー外 / 押す＝キュー内、で割る。
// ---------------------------------------------------------------------------

export const editorWindowsRouter = new Hono();

/**
 * 窓を扱える状態か。**扱えない理由を型に落として返す**（画面に文章として出る）。
 *
 * Unity側にも同じ門がある（`RequireWindowMode`）。二重に見えるが役割が違い、
 * こちらは**Unityを起こす前に**断ることで、20秒待たせてから失敗するのを防ぐ。
 */
function requireWindowsUsable(): void {
  // モードは常駐単位（daemon.ts の wantedMode）。設定がbatchなら、今の常駐が
  // たまたまGUIでも次のリクエストで batch に戻される。設定を見るのが正しい
  if (config.unityDaemon.mode !== "gui") {
    throw new CodedError("editor_window_not_gui", {
      mode: getDaemonStatus().mode ?? config.unityDaemon.mode,
    });
  }

  // `requiresGui` のジョブ（アップロード）は常駐を落として自前のUnityを起動する。
  // その間は窓が存在しない。ここで断らないと、ロックファイルを掴まれた状態で
  // 常駐を起こそうとして分かりにくい失敗になる
  if (isSpawnedUnityRunning()) {
    throw new CodedError("editor_window_unity_busy");
  }
}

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
      { executeMethod: "UnibridgeTools.ListEditorWindows", idempotent: true, extraArgs: [] },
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
        extraArgs: ["-windowId", id, "-out", outPath],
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
