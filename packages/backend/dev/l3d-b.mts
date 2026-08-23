// L3-d の実測（後半）。使い捨て。**常駐は前半のものが生きている前提**。
//
// 前半で撮った絵を見て決めた座標を押し、何が起きたかを報告する。
// 環境変数:
//   L3D_WINDOW  … 押す窓のid（既定は /tmp/l3d-handoff.json のもの）
//   L3D_EVENTS  … 送るイベントのJSON配列（既定は指定座標の MouseDown+MouseUp）
//   L3D_X, L3D_Y… 既定のイベントを使うときの窓ローカルの点
//   L3D_TAG     … 撮った絵のファイル名に付ける印
process.env.UNITY_DAEMON_MODE = process.env.UNITY_DAEMON_MODE ?? "gui";

import fs from "fs";
import path from "path";

const SHOT = "/tmp/l3d-shots";
fs.mkdirSync(SHOT, { recursive: true });
const log: string[] = [];
function W(s: string) { console.log(s); log.push(s); }

const { editorWindowsRouter } = await import("../src/routes/editor-windows.js");
const { jobsRouter } = await import("../src/routes/jobs.js");
const { startWorker } = await import("../src/jobs/worker.js");
const { subscribeLogs } = await import("../src/logs/bus.js");
subscribeLogs((e: any) => {
  const line = e.line ?? e.message ?? "";
  // Unity側スクリプトの同期ログは毎回同じで読めなくなるので落とす
  if (typeof line === "string" && line.includes("Unity側スクリプト")) return;
  W("    | " + line);
});

startWorker();

const handoff = JSON.parse(fs.readFileSync("/tmp/l3d-handoff.json", "utf-8"));
const TAG = process.env.L3D_TAG ?? "press";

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
    if (st.json?.state === "completed") return { ok: true, jobId: id, ms: Date.now() - t0, result: st.json.result };
    if (st.json?.state === "failed") return { ok: false, jobId: id, ms: Date.now() - t0, detail: st.json.failedReason };
    if (Date.now() - t0 > timeoutMs) return { ok: false, jobId: id, detail: "timeout" };
    await new Promise((r) => setTimeout(r, 300));
  }
}

/** 撮って保存する。撮れなければ理由だけ出す */
async function shoot(id: number, tag: string) {
  const r = await call(editorWindowsRouter, "POST", `/${id}/capture`);
  if (r.status !== 200) { W(`  撮れなかった id=${id}: ${JSON.stringify(r.json)}`); return null; }
  const m = JSON.parse(r.meta!);
  const file = path.join(SHOT, `${tag}.png`);
  fs.writeFileSync(file, r.image!);
  W(`  撮った id=${id} ${r.ms}ms 色数=${m.colors} blank=${m.blank} ${m.widthPx}x${m.heightPx}`
    + ` ppp=${m.pixelsPerPoint} hash=${m.hash} → ${file}`);
  return m;
}

try {
  const windowId = Number(process.env.L3D_WINDOW ?? handoff.windowId);
  const events = process.env.L3D_EVENTS
    ? JSON.parse(process.env.L3D_EVENTS)
    : [
        { type: "MouseDown", x: Number(process.env.L3D_X), y: Number(process.env.L3D_Y), clickCount: 1 },
        { type: "MouseUp", x: Number(process.env.L3D_X), y: Number(process.env.L3D_Y), clickCount: 1 },
      ];

  W("");
  W("==== 押す前の窓 ====");
  const before = await call(editorWindowsRouter, "GET", "/");
  W(`  ${before.json.items.length}件（世代=${before.json.generation}）`);
  const generation = before.json.generation;
  if (generation !== handoff.generation) {
    W(`  ★世代が変わっている（${handoff.generation} → ${generation}）。常駐が入れ替わった`);
  }

  W("");
  W(`==== ★押す id=${windowId} ====`);
  W(`  送るもの: ${JSON.stringify(events)}`);
  const pressed = await job({
    name: "editor-window-input", windowId, generation, events, label: "L3-dの実測",
  });
  W(`  ${pressed.ok ? "通った" : "★失敗"} ${pressed.ms}ms`);
  W(`  結果: ${JSON.stringify(pressed.ok ? pressed.result : pressed.detail)}`);

  W("");
  W("==== 押したあと ====");
  const after = await call(editorWindowsRouter, "GET", "/");
  W(`  ${after.json.items.length}件`);
  const beforeIds = new Set(before.json.items.map((w: any) => w.id));
  const fresh = after.json.items.filter((w: any) => !beforeIds.has(w.id));
  for (const w of fresh) {
    W(`  ★新しく開いた: ${w.type} id=${w.id} 親=${w.parentKind} 撮影可=${w.capturable}`
      + ` ${w.width}x${w.height}`);
  }
  if (fresh.length === 0) W("  新しく開いた窓は無い");

  W("");
  W("==== 撮り直す ====");
  await shoot(windowId, `${TAG}-source`);
  // 押した窓と、元のインスペクタは別のことがある（選択窓を押した結果は
  // インスペクタ側に出る）。**両方撮る**
  if (windowId !== handoff.windowId) await shoot(handoff.windowId, `${TAG}-inspector`);
  for (const w of fresh) {
    if (w.capturable) await shoot(w.id, `${TAG}-opened-${w.id}`);
    else W(`  id=${w.id} は撮れない（親=${w.parentKind}）`);
  }

  W("");
  W("==== 履歴に載ったか（押す＝書き込む操作。plan.md 7.4） ====");
  const { listHistory } = await import("../src/history/store.js");
  const { getCurrentProject } = await import("../src/projects/manager.js");
  const project = getCurrentProject();
  if (project) {
    const hist = listHistory(project.id, project.path, 3);
    for (const e of hist.entries.slice(-3)) {
      W(`  ${e.at} ${e.job} changed=${e.changed} snapshot=${e.snapshot ?? "なし"}`);
      W(`    detail=${JSON.stringify(e.detail)}`);
      if (e.snapshotError) W(`    控えなしの理由: ${e.snapshotError}`);
    }
  }
} catch (e) {
  W("★途中で失敗: " + (e instanceof Error ? e.stack : String(e)));
} finally {
  W("");
  W("**常駐は止めない**");
  fs.appendFileSync("/tmp/l3d-report-b.txt", log.join("\n") + "\n");
  W("報告 → /tmp/l3d-report-b.txt");
  process.exit(0);
}
