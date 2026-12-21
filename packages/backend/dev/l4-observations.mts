// L4: ★**消えたものを拾うか**（F43-4の2つ目・3つ目）。使い捨て。
//
// 見たいのは2つだけ:
//   `deletedAssets` … `Assets/` の直下から消えたファイルが結果に載るか
//   `removedSceneRoots` … シーンから消えたルートが結果に載るか
//
// なぜ測れていなかったか: 検証プロジェクトのメニュー項目は**増やす方**しか無く、
// 「消える状況」を作れなかった（F43-4）。`probe/UnibridgeProbeL4.cs` を
// `Assets/Editor/` に置いて、作る項目と消す項目を対にして用意してある。
//
// **作る→消すの2ステップが要る。** `RunMenuItem` は1回の実行の前後で
// `Assets/` の直下を数えるので、同じ項目の中で作って消すと前後が同じになる。
//
// 前提: `Assets/Editor/UnibridgeProbeL4.cs` が置いてあること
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
const { menusRouter } = await import("../src/routes/menus.js");
const { startWorker } = await import("../src/jobs/worker.js");
const { stopUnityDaemon } = await import("../src/unity/daemon.js");
const { adaptersDir } = await import("../src/tools/adapters.js");
const { subscribeLogs } = await import("../src/logs/bus.js");
subscribeLogs((e: any) => {
  const line = e.line ?? e.message ?? "";
  if (typeof line === "string" && line.includes("Unity側スクリプト")) return;
  if (typeof line === "string" && /\[probe-l4\]|ステップ/.test(line)) W("    | " + line);
});
startWorker();

const PROBE = "zz-probe-observations";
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
  W("==== 2. プローブのメニューが見えるか（expectedMethod を取る） ====");
  const methods = new Map<string, string>();
  {
    const r = await runJob({ name: "menu-items", targetId, scenePath });
    W(`  ${r.state}`);
    const list = (await call(menusRouter, "GET", "/items")).body;
    for (const it of list?.items ?? []) {
      if (typeof it.path === "string" && it.path.startsWith("Unibridge Probe L4/")) {
        methods.set(it.path, it.method);
        W(`  ${it.path} → ${it.method}`);
      }
    }
    if (methods.size < 4) {
      W(`  ★プローブの項目が足りない（${methods.size}件）。Assets/Editor/UnibridgeProbeL4.cs は置いたか`);
    }
  }

  W("");
  W("==== 3. 作る→消す のレシピを置く ====");
  {
    const order = [
      "Unibridge Probe L4/Create Throwaway Asset",
      "Unibridge Probe L4/Delete Throwaway Asset",
      "Unibridge Probe L4/Create Scene Root",
      "Unibridge Probe L4/Remove Scene Root",
    ];
    const probe = {
      schemaVersion: 1,
      name: "消えたものを拾うか（実測用）",
      description: "作る→消す を Assets とシーンで1往復ずつ",
      // `run-menu-item` があると申告の下限は assets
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
      // ★ここで止める。**進むと前回の結果ファイルを今回の結果として読む**。
      //   `/run-result` はジョブの身元を持たないので、拒否されたことに気づけない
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
      label: "消えたものの実測",
    });
    W(`  ジョブの状態: ${r.state}`);
    const res = (await call(toolAdaptersRouter, "GET", "/run-result")).body;
    W(`  完了${res?.completedSteps}/${res?.totalSteps}ステップ`);
    for (const s of res?.steps ?? []) {
      W(`    ステップ${s.index + 1}(${s.menuPath ?? s.op}): ok=${s.ok}` +
        (s.ok ? "" : ` / code=${s.failureCode} / ${s.failureMessage}`));
    }
    W("");
    W("  観測:");
    W(`    Assets増  = ${JSON.stringify(res?.createdAssets)}`);
    W(`    Assets減  = ${JSON.stringify(res?.deletedAssets)}`);
    W(`    ルート増  = ${JSON.stringify((res?.addedSceneRoots ?? []).map((x: any) => x.name))}`);
    W(`    ルート減  = ${JSON.stringify((res?.removedSceneRoots ?? []).map((x: any) => x.name))}`);
    W(`    申告=${res?.declaredWrites} / 申告超え=${res?.exceededDeclaration}`);
    W("");
    const del = res?.deletedAssets ?? [];
    const rem = res?.removedSceneRoots ?? [];
    W(`  期待: Assets減に throwaway が1件、ルート減に zz-probe-l4-root が1件`);
    W(`  結果(Assets減)  : ${del.some((s: string) => s.includes("throwaway")) ? "★拾えた" : "★拾えていない"}`);
    W(`  結果(ルート減)  : ${rem.some((x: any) => x.name?.includes("zz-probe-l4-root")) ? "★拾えた" : "★拾えていない"}`);
  }

  W("");
  W("==== 5. 現物が残っていないか ====");
  {
    const proj = (await import("../src/projects/manager.js")).getCurrentProject()!;
    const leftovers = fs.readdirSync(path.join(proj.path, "Assets"))
      .filter((n) => n.startsWith("zz-probe-l4"));
    W(`  Assets直下の残り: ${leftovers.length === 0 ? "なし" : JSON.stringify(leftovers)}`);
  }
} catch (e) {
  W(`  ★例外: ${String(e)}`);
} finally {
  W("");
  W("==== 片付け ====");
  fs.rmSync(probeFile, { force: true });
  W(`  実測用のレシピを消しました: ${path.basename(probeFile)}`);
  await stopUnityDaemon("実測が終わったため");
  fs.writeFileSync("/tmp/l4-observations.txt", log.join("\n"), "utf-8");
  W("  /tmp/l4-observations.txt に控えました");
  setTimeout(() => process.exit(0), 1500);
}
