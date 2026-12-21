// L4: レシピを**本物のUnityで**1本走らせる。使い捨て。
//
// 通したいのは次の4つ:
//   1. カタログを作ると、配布した既定レシピが `unresolved` → `ok` になるか
//   2. キュー（本番と同じ経路）で走らせて、コンポーネントが**設定込みで**付くか
//   3. 履歴に載るか（＝実行前に戻せるか）
//   4. 申告（`writes: "scene"`）と観測が食い違わないか
//
// batchモードで十分（レシピはコンポーネントを足すだけで、窓を使わない）。
process.env.UNITY_DAEMON_MODE = "batch";

import fs from "fs";
import path from "path";

const log: string[] = [];
function W(s: string) { console.log(s); log.push(s); }

const { config } = await import("../src/config.js");
const { setCurrentProject } = await import("../src/projects/manager.js");
const testProject = process.env.UNIBRIDGE_TEST_PROJECT;
if (!testProject) throw new Error("Set UNIBRIDGE_TEST_PROJECT to a disposable test project ID");
setCurrentProject(testProject);

const { jobsRouter } = await import("../src/routes/jobs.js");
const { toolAdaptersRouter } = await import("../src/routes/tool-adapters.js");
const { startWorker } = await import("../src/jobs/worker.js");
const { stopUnityDaemon } = await import("../src/unity/daemon.js");
const { subscribeLogs } = await import("../src/logs/bus.js");
subscribeLogs((e: any) => {
  const line = e.line ?? e.message ?? "";
  if (typeof line === "string" && line.includes("Unity側スクリプト")) return;
  W("    | " + line);
});
startWorker();

const ADAPTER = "ma-merge-animator-common";

async function call(router: any, method: string, url: string, body?: unknown) {
  const init: RequestInit = { method };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers = { "content-type": "application/json" };
  }
  const res = await router.request(url, init);
  let parsed: any = null;
  try { parsed = JSON.parse(await res.text()); } catch { /* 本文なし */ }
  return { status: res.status, body: parsed };
}

/** ジョブを投げて終わるまで待つ */
async function runJob(body: unknown): Promise<{ state: string; result: any; reason?: string }> {
  const posted = await call(jobsRouter, "POST", "/", body);
  if (posted.status !== 201) {
    return { state: "rejected", result: posted.body };
  }
  const id = posted.body.id;
  for (let i = 0; i < 600; i++) {
    await new Promise((r) => setTimeout(r, 500));
    const j = await call(jobsRouter, "GET", `/${id}`);
    const state = j.body?.state;
    if (state === "completed" || state === "failed") {
      return { state, result: j.body?.result, reason: j.body?.failedReason };
    }
  }
  return { state: "timeout", result: null };
}


try {
  W("");
  W("==== 1. カタログを作る前のレシピの状態 ====");
  {
    const r = await call(toolAdaptersRouter, "GET", "/");
    const a = r.body.adapters.find((x: any) => x.id === ADAPTER);
    W(`  ${ADAPTER}: ${a?.state} / 未確認${a?.unverifiedCount}件`);
  }

  W("");
  W("==== 2. コンポーネントの一覧を作る（Unityが起きる） ====");
  {
    const t0 = Date.now();
    const r = await runJob({ name: "component-types" });
    W(`  ${r.state}（${((Date.now() - t0) / 1000).toFixed(1)}秒）`);
    const r2 = await call(toolAdaptersRouter, "GET", "/");
    const a = r2.body.adapters.find((x: any) => x.id === ADAPTER);
    W(`  ${ADAPTER}: ${a?.state} / 未確認${a?.unverifiedCount}件`);
    if (a?.state !== "ok") {
      W(`  ★ここで ok にならないと以降が測れない: ${JSON.stringify(a?.refs)}`);
    }
  }

  W("");
  W("==== 3. 適用先を探す（Hierarchy） ====");
  let targetId = "";
  let targetName = "";
  let scenePath = "";
  {
    const r = await runJob({ name: "hierarchy-dump" });
    W(`  ${r.state}`);
    const dump = JSON.parse(
      fs.readFileSync(path.join(config.screenshotDir, "hierarchy.json"), "utf-8")
    );
    scenePath = dump.scenePath ?? "";
    // アバターのルートを探す（子を持つ最初のルート）
    const roots = dump.roots ?? dump.nodes ?? [];
    const pick = roots.find((n: any) => (n.children?.length ?? 0) > 0) ?? roots[0];
    targetId = pick?.id ?? "";
    targetName = pick?.name ?? "";
    W(`  scene=${scenePath} / target=${targetName}`);
  }

  W("");
  W("==== 4. レシピを走らせる（本番と同じキュー経路） ====");
  {
    const t0 = Date.now();
    const r = await runJob({
      name: "tool-adapter-run",
      adapterId: ADAPTER,
      targetId,
      scenePath,
      label: `${ADAPTER} → ${targetName}`,
    });
    W(`  ${r.state}（${((Date.now() - t0) / 1000).toFixed(1)}秒）${r.reason ? ` reason=${r.reason}` : ""}`);
    W(`  結果: ${JSON.stringify(r.result, null, 2)}`);
  }

  W("");
  W("==== 5. 本当に付いて、値も入っているか（Inspectorで確かめる） ====");
  {
    const r = await runJob({ name: "inspector-dump", targetId, scenePath });
    W(`  ${r.state}`);
    const detail = JSON.parse(
      fs.readFileSync(path.join(config.screenshotDir, "inspector.json"), "utf-8")
    );
    for (const c of detail.components ?? []) {
      const props = c.properties ?? [];
      const flags = props
        .filter((p: any) =>
          p.path === "deleteAttachedAnimator" || p.path === "matchAvatarWriteDefaults")
        .map((p: any) => `${p.path}=${p.value}`);
      if (flags.length > 0) W(`  ${c.type ?? c.typeName}: ${flags.join(" / ")}`);
    }
  }

  W("");
  W("==== 6. 履歴と、蓄積した観測 ====");
  {
    const { listHistory } = await import("../src/history/store.js");
    const { getCurrentProject } = await import("../src/projects/manager.js");
    const proj = getCurrentProject()!;
    const entries = (listHistory(proj.id, proj.path, 3).entries as any[]).slice(0, 2);
    for (const e of entries) {
      W(`  ${e.job} / ${e.assetPath ?? "控えなし"} / changed=${e.changed} / ${e.state}` +
        (e.snapshotError ? ` / ${e.snapshotError}` : ""));
    }
    const o = await call(toolAdaptersRouter, "GET", "/outcomes");
    W(`  観測: ${JSON.stringify(o.body.outcomes)}`);
  }
} catch (e) {
  W(`  ★例外: ${String(e)}`);
} finally {
  W("");
  W("==== 片付け ====");
  await stopUnityDaemon("L4の実測が終わったため");
  fs.writeFileSync("/tmp/l4-e2e.txt", log.join("\n"), "utf-8");
  W("  /tmp/l4-e2e.txt に控えました");
  setTimeout(() => process.exit(0), 1500);
}
