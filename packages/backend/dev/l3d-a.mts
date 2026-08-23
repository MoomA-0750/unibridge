// L3-d の実測（前半）。使い捨て。
//
// **今回はRedisを起こして本番の経路で測る。** 押す（入力）はキュー内に置くと
// 決めた（plan.md 7.4）ので、キューを飛ばして測ると「本番では通らない道」を
// 測ることになる。`redis-server --daemonize yes` で足りた。
//
// 前半でやること:
//   1. FaceEmoの入口となるGameObjectをシーンに作る（L2で到達済みの道）
//   2. そのGlobalObjectIdを拾う
//   3. インスペクタを浮かせて開き、**対象を差して施錠する**（今回作ったところ）
//   4. 撮る → ここでツールの独自インスペクタが出るはず（F25-1の再現）
//
// ★**常駐は止めない。** 撮れた絵を見て◉の座標を決めてから後半を走らせる。
// 窓のidと世代は常駐が生きている限り有効（F31-2で確認済み）。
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
const { runUnityJob } = await import("../src/unity/process.js");
const { config } = await import("../src/config.js");
const { subscribeLogs } = await import("../src/logs/bus.js");
subscribeLogs((e: any) => W("    | " + (e.message ?? JSON.stringify(e))));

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

/** ジョブを投げて終わるまで待つ（キュー越し。**ここが本番と同じ道**） */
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

try {
  // -------------------------------------------------------------------------
  W("");
  W("==== 1. FaceEmoの入口になるGameObjectをシーンに作る（L2の道） ====");
  const created = await job({
    name: "menu-run",
    menuPath: "FaceEmo/New Menu",
    expectedMethod: "Suzuryg.FaceEmo.AppMain.FaceEmoLauncher.CreateCommand",
    scenePath: SCENE,
  });
  W(`  ${created.ok ? "作れた" : "★失敗"} ${created.ms ?? "-"}ms ${created.ok ? "" : JSON.stringify(created.detail)}`);

  // -------------------------------------------------------------------------
  W("");
  W("==== 2. 作られたGameObjectのGlobalObjectIdを拾う ====");
  await runUnityJob(
    { executeMethod: "UnibridgeTools.DumpHierarchy", idempotent: true, extraArgs: ["-scenePath", SCENE] },
    () => {},
  );
  const h = JSON.parse(fs.readFileSync(path.join(config.screenshotDir, "hierarchy.json"), "utf-8"));
  const launcher = h.nodes.find((n: any) => n.components.some((c: string) => c.includes("FaceEmo")));
  if (!launcher) throw new Error("FaceEmoのコンポーネントを持つGameObjectが見つからない");
  W(`  ${launcher.name}  components=${JSON.stringify(launcher.components)}`);
  W(`  id=${launcher.id}`);

  // アバターも控えておく（後半でTarget Avatarに差す先）
  const avatar = h.nodes.find((n: any) => n.components.includes("VRCAvatarDescriptor"));
  W(`  アバター候補: ${avatar?.name} id=${avatar?.id}`);

  // -------------------------------------------------------------------------
  W("");
  W("==== 3. インスペクタを浮かせて開く ====");
  const opened = await call(editorWindowsRouter, "POST", "/open", {
    type: "UnityEditor.InspectorWindow", x: 80, y: 80, width: 460, height: 820,
  });
  if (opened.status !== 200) throw new Error("開けなかった: " + JSON.stringify(opened.json));
  const id = opened.json.id;
  W(`  id=${id} 親=${opened.json.parentKind} 撮影可=${opened.json.capturable} 世代=${opened.json.generation}`);

  // -------------------------------------------------------------------------
  W("");
  W("==== 4. ★対象を差して施錠する（D22を破らずに跨いで残す） ====");
  const pinned = await call(editorWindowsRouter, "POST", `/${id}/target`, { targetId: launcher.id });
  W(`  status=${pinned.status} ${pinned.ms}ms ${JSON.stringify(pinned.json)}`);

  // -------------------------------------------------------------------------
  W("");
  W("==== 5. 撮る（ツールの独自インスペクタが出るか） ====");
  for (const n of [1, 2]) {
    const r = await call(editorWindowsRouter, "POST", `/${id}/capture`);
    if (r.status !== 200) { W(`  ${n}枚目 ★失敗 ${JSON.stringify(r.json)}`); continue; }
    const m = JSON.parse(r.meta!);
    W(`  ${n}枚目 ${r.ms}ms 色数=${m.colors} blank=${m.blank} ${m.widthPx}x${m.heightPx}`
      + ` ppp=${m.pixelsPerPoint} pos=${m.x},${m.y} hash=${m.hash}`);
    fs.writeFileSync(path.join(SHOT, `inspector-${n}.png`), r.image!);
  }

  // -------------------------------------------------------------------------
  W("");
  W("==== 6. 別リクエストから見ても対象を保持しているか（F29-3の再現） ====");
  const again = await call(editorWindowsRouter, "POST", `/${id}/target`, { targetId: "" });
  W(`  施錠を外す前の状態: ${JSON.stringify(again.json)}`);
  const repin = await call(editorWindowsRouter, "POST", `/${id}/target`, { targetId: launcher.id });
  W(`  差し直し: ${JSON.stringify(repin.json)}`);

  W("");
  W(`★後半で使う値: WINDOW_ID=${id} GENERATION=${opened.json.generation}`);
  W(`★アバターのid: ${avatar?.id}`);
  fs.writeFileSync("/tmp/l3d-handoff.json", JSON.stringify({
    windowId: id, generation: opened.json.generation,
    launcherId: launcher.id, avatarId: avatar?.id, scene: SCENE,
  }, null, 2));
} catch (e) {
  W("★途中で失敗: " + (e instanceof Error ? e.stack : String(e)));
} finally {
  W("");
  W("**常駐は止めない**（後半で同じ窓を押すため）");
  fs.writeFileSync("/tmp/l3d-report-a.txt", log.join("\n") + "\n");
  W("報告 → /tmp/l3d-report-a.txt");
  process.exit(0);
}
