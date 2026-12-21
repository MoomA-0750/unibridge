// L4: ★**観測窓を広げた件**（F44-5 → F47 → F48）。使い捨て。
//
// 見たいのは3つ:
//   1. `Assets/` の**既にあるフォルダの中**に作られたものを拾うか
//      （直下しか見ていなかった頃は**まったく見えなかった**）
//   2. `Assets` の**外**（`ProjectSettings/`）の増減が
//      `createdOutside` / `deletedOutside` に載るか
//   3. ★それでも `exceededDeclaration` は false のままか
//      （＝判定に混ぜていないこと。方針(b)）
//
// 3つ目は「壊れていないこと」の確認ではなく、**構造の確認**でもある:
//   `run-menu-item` があるレシピは申告の下限が `assets`、そして `assets` は
//   語彙の天井。だから**メニューを含むレシピの申告超えは原理的に起きない**。
//   ここで false が出ることは、その読みが正しいことの傍証になる。
//
// 前提: `Assets/Editor/UnibridgeProbeL4.cs` と、**F48を入れた**
//       `UnibridgeMenus.cs` が `Assets/Editor/` に置いてあること
process.env.UNITY_DAEMON_MODE = "batch";

import fs from "fs";
import path from "path";

const log: string[] = [];
function W(s: string) { console.log(s); log.push(s); }

const { config } = await import("../src/config.js");
const { setCurrentProject, getCurrentProject } = await import("../src/projects/manager.js");
const testProject = process.env.UNIBRIDGE_TEST_PROJECT;
if (!testProject) throw new Error("Set UNIBRIDGE_TEST_PROJECT to a disposable test project ID");
setCurrentProject(testProject);

const { jobsRouter } = await import("../src/routes/jobs.js");
const { toolAdaptersRouter } = await import("../src/routes/tool-adapters.js");
const { menusRouter } = await import("../src/routes/menus.js");
const { startWorker } = await import("../src/jobs/worker.js");
const { stopUnityDaemon } = await import("../src/unity/daemon.js");
const { adaptersDir } = await import("../src/tools/adapters.js");
const { subscribeLogs } = await import("../src/logs/bus.js");
subscribeLogs((e: any) => {
  const line = e.line ?? e.message ?? "";
  if (typeof line === "string" && line.includes("Unity側スクリプト")) return;
  if (typeof line === "string" && /\[probe-l4\]|ステップ|Assets の外/.test(line)) W("    | " + line);
});
startWorker();

const PROBE = "zz-probe-observe-wide";
const probeFile = path.join(adaptersDir(), `${PROBE}.json`);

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

async function runJob(body: unknown): Promise<{ state: string; result: any; reason?: string }> {
  const posted = await call(jobsRouter, "POST", "/", body);
  if (posted.status !== 201) return { state: "rejected", result: posted.body };
  const id = posted.body.id;
  for (let i = 0; i < 900; i++) {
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
  W("==== 1. 適用先を探す ====");
  let targetId = "";
  let scenePath = "";
  {
    const r = await runJob({ name: "hierarchy-dump" });
    W(`  ${r.state}`);
    const dump = JSON.parse(
      fs.readFileSync(path.join(config.screenshotDir, "hierarchy.json"), "utf-8")
    );
    scenePath = dump.scenePath ?? "";
    const roots = dump.roots ?? dump.nodes ?? [];
    const pick = roots.find((n: any) => (n.children?.length ?? 0) > 0) ?? roots[0];
    targetId = pick?.id ?? "";
    W(`  scene=${scenePath} / target=${pick?.name}`);
  }

  W("");
  W("==== 2. プローブのメニューが見えるか ====");
  const methods = new Map<string, string>();
  {
    const r = await runJob({ name: "menu-items", targetId, scenePath });
    W(`  ${r.state}`);
    const list = (await call(menusRouter, "GET", "/items")).body;
    for (const it of list?.items ?? []) {
      if (typeof it.path === "string" && it.path.startsWith("Unibridge Probe L4/")) {
        methods.set(it.path, it.method);
      }
    }
    W(`  プローブの項目: ${methods.size}件`);
    for (const p of ["Create Nested Asset", "Delete Nested Asset",
                     "Create Outside File", "Delete Outside File"]) {
      const full = `Unibridge Probe L4/${p}`;
      W(`    ${methods.has(full) ? "○" : "★無い"} ${full}`);
    }
  }

  W("");
  W("==== 3. 入れ子 と Assetsの外 を1往復ずつするレシピ ====");
  {
    const order = [
      "Unibridge Probe L4/Create Nested Asset",
      "Unibridge Probe L4/Delete Nested Asset",
      "Unibridge Probe L4/Create Outside File",
      "Unibridge Probe L4/Delete Outside File",
    ];
    const probe = {
      schemaVersion: 1,
      name: "観測窓を広げた件の実測",
      description: "Assets/Scene の中に作って消す＋ProjectSettings に作って消す",
      writes: "assets",
      steps: order.map((p) => ({
        op: "run-menu-item",
        menuPath: p,
        expectedMethod: methods.get(p) ?? "UNKNOWN",
      })),
    };
    fs.writeFileSync(probeFile, JSON.stringify(probe, null, 2), "utf-8");
    const r = await call(toolAdaptersRouter, "GET", "/");
    const a = r.body.adapters.find((x: any) => x.id === PROBE);
    W(`  ${PROBE}: ${a?.state}`);
    if (a?.state !== "ok") {
      W(`  ★ok にならなかった: issues=${JSON.stringify(a?.issues)} refs=${JSON.stringify(a?.refs)}`);
      throw new Error("レシピが ok にならなかったので、この先は測っても意味がない");
    }
  }

  W("");
  W("==== 4. 走らせる ====");
  {
    // 前回の結果を今回のものと取り違えないように、先に消しておく
    fs.rmSync(path.join(config.screenshotDir, "tool-adapter-run.json"), { force: true });

    const r = await runJob({
      name: "tool-adapter-run",
      adapterId: PROBE,
      targetId,
      scenePath,
      label: "観測窓の実測",
    });
    W(`  ジョブの状態: ${r.state}`);
    const res = (await call(toolAdaptersRouter, "GET", "/run-result")).body;
    W(`  完了${res?.completedSteps}/${res?.totalSteps}ステップ`);
    for (const s of res?.steps ?? []) {
      W(`    ステップ${s.index + 1}: ok=${s.ok}` +
        (s.ok ? "" : ` / code=${s.failureCode}`));
    }

    W("");
    W("  観測:");
    W(`    Assets増      = ${JSON.stringify(res?.createdAssets)}`);
    W(`    Assets減      = ${JSON.stringify(res?.deletedAssets)}`);
    W(`    Assets外・増  = ${JSON.stringify(res?.createdOutside)}`);
    W(`    Assets外・減  = ${JSON.stringify(res?.deletedOutside)}`);
    W(`    申告=${res?.declaredWrites} / 申告超え=${res?.exceededDeclaration}`);

    const nested = "Assets/Scene/zz-probe-l4-nested.anim";
    const outside = "ProjectSettings/zz-probe-l4-outside.txt";
    const hasNestedUp = (res?.createdAssets ?? []).includes(nested);
    const hasNestedDown = (res?.deletedAssets ?? []).includes(nested);
    const hasOutUp = (res?.createdOutside ?? []).includes(outside);
    const hasOutDown = (res?.deletedOutside ?? []).includes(outside);

    W("");
    W("  期待1: 既にあるフォルダの中の生成物が Assets増/減 の両方に載る");
    W(`  結果1: 増=${hasNestedUp ? "★拾えた" : "★拾えていない"} / 減=${hasNestedDown ? "★拾えた" : "★拾えていない"}`);
    W("  期待2: ProjectSettings の増減が Assets外 の欄に載る");
    W(`  結果2: 増=${hasOutUp ? "★拾えた" : "★拾えていない"} / 減=${hasOutDown ? "★拾えた" : "★拾えていない"}`);
    W("  期待3: それでも申告超えは false（判定には混ぜていない）");
    W(`  結果3: ${res?.exceededDeclaration === false ? "★false のまま" : "★true になった（混ざっている）"}`);
  }

  W("");
  W("==== 5. 現物が残っていないか ====");
  {
    const proj = getCurrentProject()!.path;
    for (const rel of ["Assets/Scene/zz-probe-l4-nested.anim",
                       "ProjectSettings/zz-probe-l4-outside.txt"]) {
      W(`  ${rel}: ${fs.existsSync(path.join(proj, rel)) ? "★残っている" : "無し"}`);
    }
  }
} catch (e) {
  W(`  ★例外: ${String(e)}`);
} finally {
  W("");
  W("==== 片付け ====");
  fs.rmSync(probeFile, { force: true });
  W(`  実測用のレシピを消しました: ${path.basename(probeFile)}`);
  W("  ★ProjectSettings/ に差分が残るので git status で確かめて戻すこと");
  await stopUnityDaemon("実測が終わったため");
  fs.writeFileSync("/tmp/l4-observe-wide.txt", log.join("\n"), "utf-8");
  W("  /tmp/l4-observe-wide.txt に控えました");
  setTimeout(() => process.exit(0), 1500);
}
