// L3-e の実測。使い捨て。**常駐は前半のものが生きている前提**。
//
// F31-4 / F31-5 が決めた順番どおりにやる:
//   1. **先に** MainWindow を浮かせて作っておく（`ShowUtility`）。
//      ツールが自分で開くとドックに載り、載った窓は永久に撮れない（F22-8 / F31-5）
//   2. インスペクタの `Launch` を押す。ツール側は `GetWindow` ではなく
//      `FindObjectsOfTypeAll` で既存を探すので、こちらが置いた実体を拾うはず（F24-4）
//   3. 撮る。**ここで初めて中身の入った MainWindow が出る**（F31-4では空だった）
process.env.UNITY_DAEMON_MODE = process.env.UNITY_DAEMON_MODE ?? "gui";

import fs from "fs";
import path from "path";

const SHOT = "/tmp/l3d-shots";
const log: string[] = [];
function W(s: string) { console.log(s); log.push(s); }

const { editorWindowsRouter } = await import("../src/routes/editor-windows.js");
const { jobsRouter } = await import("../src/routes/jobs.js");
const { startWorker } = await import("../src/jobs/worker.js");
const { subscribeLogs } = await import("../src/logs/bus.js");
subscribeLogs((e: any) => {
  const line = e.line ?? e.message ?? "";
  if (typeof line === "string" && line.includes("Unity側スクリプト")) return;
  W("    | " + line);
});
startWorker();

const handoff = JSON.parse(fs.readFileSync("/tmp/l3d-handoff.json", "utf-8"));

async function call(router: any, method: string, url: string, body?: unknown) {
  const init: RequestInit = { method };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers = { "content-type": "application/json" };
  }
  const t0 = Date.now();
  const res = await router.request(url, init);
  const ms = Date.now() - t0;
  if ((res.headers.get("content-type") ?? "").startsWith("image/")) {
    return { status: res.status, ms, image: Buffer.from(await res.arrayBuffer()),
             meta: res.headers.get("X-Editor-Window") };
  }
  return { status: res.status, ms, json: (await res.json()) as any };
}

async function job(body: unknown, timeoutMs = 180000) {
  const submitted = await call(jobsRouter, "POST", "/", body);
  if (submitted.status !== 201) return { ok: false, detail: submitted.json };
  const id = submitted.json.id;
  const t0 = Date.now();
  for (;;) {
    const st = await call(jobsRouter, "GET", `/${id}`);
    if (st.json?.state === "completed") return { ok: true, ms: Date.now() - t0, result: st.json.result };
    if (st.json?.state === "failed") return { ok: false, ms: Date.now() - t0, detail: st.json.failedReason };
    if (Date.now() - t0 > timeoutMs) return { ok: false, detail: "timeout" };
    await new Promise((r) => setTimeout(r, 300));
  }
}

async function shoot(id: number, tag: string) {
  const r = await call(editorWindowsRouter, "POST", `/${id}/capture`);
  if (r.status !== 200) {
    W(`  撮れなかった id=${id}: ${JSON.stringify(r.json).slice(0, 200)}`);
    return null;
  }
  const m = JSON.parse(r.meta!);
  fs.writeFileSync(path.join(SHOT, `${tag}.png`), r.image!);
  W(`  撮った id=${id} ${r.ms}ms 色数=${m.colors} blank=${m.blank} ${m.widthPx}x${m.heightPx} hash=${m.hash}`);
  return m;
}

try {
  W("");
  W("==== 1. ★先に MainWindow を浮かせて作っておく（F23-3 / F31-5） ====");
  const pre = await call(editorWindowsRouter, "POST", "/open", {
    type: "Suzuryg.FaceEmo.AppMain.MainWindow", x: 600, y: 80, width: 900, height: 700,
  });
  W(`  status=${pre.status} ${JSON.stringify(pre.json).slice(0, 260)}`);
  const preId = pre.json?.id;

  const before = await call(editorWindowsRouter, "GET", "/");
  const beforeIds = new Set(before.json.items.map((w: any) => w.id));
  W(`  今開いている窓: ${before.json.items.length}件`);

  W("");
  W("==== 2. ★インスペクタの Launch を押す ====");
  const pressed = await job({
    name: "editor-window-input",
    windowId: handoff.windowId,
    generation: before.json.generation,
    events: [
      { type: "MouseDown", x: 230, y: 245, clickCount: 1 },
      { type: "MouseUp", x: 230, y: 245, clickCount: 1 },
    ],
    label: "L3-e Launchを押す",
  });
  W(`  ${pressed.ok ? "通った" : "★失敗"} ${pressed.ms}ms`);
  W(`  結果: ${JSON.stringify(pressed.ok ? pressed.result : pressed.detail).slice(0, 700)}`);

  W("");
  W("==== 3. 押したあとの窓 ====");
  const after = await call(editorWindowsRouter, "GET", "/");
  W(`  ${after.json.items.length}件`);
  for (const w of after.json.items) {
    if (!w.assembly.startsWith("UnityEditor") && !w.assembly.startsWith("UnityEngine")) {
      W(`  ツール側: ${w.type} id=${w.id} 親=${w.parentKind} 撮影可=${w.capturable}`
        + ` ${w.width}x${w.height} title="${w.title}"${beforeIds.has(w.id) ? "" : " ←新しい"}`);
    }
  }

  W("");
  W("==== 4. ★MainWindow を撮る（中身が入っているか） ====");
  if (preId != null) await shoot(preId, "launch-mainwindow");
  for (const w of after.json.items) {
    if (beforeIds.has(w.id)) continue;
    if (w.capturable) await shoot(w.id, `launch-new-${w.id}`);
    else W(`  id=${w.id} (${w.type}) は撮れない（親=${w.parentKind}）`);
  }
  await shoot(handoff.windowId, "launch-inspector");
} catch (e) {
  W("★途中で失敗: " + (e instanceof Error ? e.stack : String(e)));
} finally {
  W("");
  fs.writeFileSync("/tmp/l3d-report-c.txt", log.join("\n") + "\n");
  W("報告 → /tmp/l3d-report-c.txt");
  process.exit(0);
}
