// L3-c の**未実測だった入力種別**を測る（前半）。使い捨て。
//
// 動機: `ScrollWheel` は既に画面の「上へ/下へ転がす」2つのボタンに繋がって
// 出荷されているのに、**一度も走らせていない**（tasks.md の `[~]`）。
// 符号の向きが逆なら、ボタンは名札と反対に動く。まずそこを測る。
//
// ★**常駐は止めない。** 絵を見てから後半（MouseDrag / character）を走らせる。
process.env.UNITY_DAEMON_MODE = process.env.UNITY_DAEMON_MODE ?? "gui";

import fs from "fs";
import path from "path";

const SHOT = "/tmp/l3c-shots";
fs.mkdirSync(SHOT, { recursive: true });
const log: string[] = [];
function W(s: string) { console.log(s); log.push(s); }

const { editorWindowsRouter } = await import("../src/routes/editor-windows.js");
const { jobsRouter } = await import("../src/routes/jobs.js");
const { startWorker } = await import("../src/jobs/worker.js");
const { runUnityJob } = await import("../src/unity/process.js");
const { config } = await import("../src/config.js");
const { subscribeLogs } = await import("../src/logs/bus.js");
subscribeLogs((e: any) => {
  const line = e.line ?? e.message ?? "";
  if (typeof line === "string" && line.includes("Unity側スクリプト")) return;
  W("    | " + line);
});
startWorker();

const SCENE = "Assets/Scene/base 1.unity";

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
    const state = st.json?.state;
    if (state === "completed") return { ok: true, ms: Date.now() - t0, result: st.json.result };
    if (state === "failed") return { ok: false, ms: Date.now() - t0, detail: st.json.failedReason };
    if (Date.now() - t0 > timeoutMs) return { ok: false, detail: "timeout" };
    await new Promise((r) => setTimeout(r, 400));
  }
}

async function shoot(id: number, tag: string) {
  const r = await call(editorWindowsRouter, "POST", `/${id}/capture`);
  if (r.status !== 200) { W(`  撮れなかった id=${id}: ${JSON.stringify(r.json)}`); return null; }
  const m = JSON.parse(r.meta!);
  const file = path.join(SHOT, `${tag}.png`);
  fs.writeFileSync(file, r.image!);
  W(`  ${tag}: 色数=${m.colors} blank=${m.blank} ${m.widthPx}x${m.heightPx} hash=${m.hash} → ${file}`);
  return m;
}

try {
  W("");
  W("==== 1. 長いインスペクタになる対象を探す ====");
  await runUnityJob(
    { executeMethod: "UnibridgeTools.DumpHierarchy", idempotent: true, extraArgs: ["-scenePath", SCENE] },
    () => {},
  );
  const h = JSON.parse(fs.readFileSync(path.join(config.screenshotDir, "hierarchy.json"), "utf-8"));
  const avatar = h.nodes.find((n: any) => n.components.includes("VRCAvatarDescriptor"));
  if (!avatar) throw new Error("VRCAvatarDescriptor を持つGameObjectが見つからない");
  W(`  ${avatar.name} components=${JSON.stringify(avatar.components)}`);
  W(`  id=${avatar.id}`);

  W("");
  W("==== 2. ★わざと短い窓で開く（中身が溢れないと転がすものが無い） ====");
  const opened = await call(editorWindowsRouter, "POST", "/open", {
    type: "UnityEditor.InspectorWindow", x: 80, y: 80, width: 460, height: 400,
  });
  if (opened.status !== 200) throw new Error("開けなかった: " + JSON.stringify(opened.json));
  const id = opened.json.id;
  const generation = opened.json.generation;
  W(`  id=${id} 親=${opened.json.parentKind} 撮影可=${opened.json.capturable} 世代=${generation}`);

  const pinned = await call(editorWindowsRouter, "POST", `/${id}/target`, { targetId: avatar.id });
  W(`  対象を差す: status=${pinned.status} ${JSON.stringify(pinned.json)}`);

  W("");
  W("==== 3. 転がす前 ====");
  const base = await shoot(id, "00-base");
  if (!base) throw new Error("最初の1枚が撮れない。以降は測れない");
  const cx = Math.round(base.width / 2);
  const cy = Math.round(base.height / 2);
  W(`  窓の中心（点）: (${cx}, ${cy})  ※画面のボタンが使う座標と同じ取り方`);

  // 画面の「下へ転がす」ボタンが送っているのと**同じ中身**を送る
  const steps: Array<{ tag: string; deltaY: number; note: string }> = [
    { tag: "01-down3", deltaY: 3, note: "画面の「下へ転がす」ボタンと同じ (deltaY:+3)" },
    { tag: "02-down3-again", deltaY: 3, note: "もう一度 (+3)。効いているなら更に進むはず" },
    { tag: "03-up3", deltaY: -3, note: "画面の「上へ転がす」ボタンと同じ (deltaY:-3)" },
    { tag: "04-up3-again", deltaY: -3, note: "もう一度 (-3)。00に戻るはず" },
    { tag: "05-down30", deltaY: 30, note: "★大きく (+30)。3が小さすぎただけかを分ける" },
  ];

  let prevHash = base.hash;
  for (const s of steps) {
    W("");
    W(`==== ${s.note} ====`);
    const r = await job({
      name: "editor-window-input", windowId: id, generation,
      events: [{ type: "ScrollWheel", x: cx, y: cy, deltaY: s.deltaY }],
      label: "L3-c ScrollWheelの実測",
    });
    W(`  ${r.ok ? "通った" : "★失敗"} ${r.ms ?? "-"}ms 結果=${JSON.stringify(r.ok ? r.result : r.detail)}`);
    const m = await shoot(id, s.tag);
    if (m) {
      W(`  絵は${m.hash === prevHash ? "★変わらなかった" : "変わった"}（前=${prevHash} 今=${m.hash}）`);
      W(`  最初の絵と${m.hash === base.hash ? "同じ" : "違う"}`);
      prevHash = m.hash;
    }
  }

  fs.writeFileSync("/tmp/l3c-handoff.json", JSON.stringify({ windowId: id, generation, cx, cy, baseHash: base.hash, avatarId: avatar.id }));
} catch (e) {
  W("★途中で失敗: " + (e instanceof Error ? e.stack : String(e)));
} finally {
  W("");
  W("**常駐は止めない**（後半で使う）");
  fs.writeFileSync("/tmp/l3c-report-a.txt", log.join("\n") + "\ndone\n");
  process.exit(0);
}
