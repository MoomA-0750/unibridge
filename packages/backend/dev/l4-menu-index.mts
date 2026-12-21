// L4: ★**メニュー実行を跨いだ添字を断るか**（F41-1の4つ目）。使い捨て。
//
// 見たいのは1つだけ:
//   `add-component` → `run-menu-item` → `set-property` と並べたレシピで、
//   3ステップ目が**走らずに止まる**こと。
//
// なぜ止めるのか: 添字と一緒に型を送る仕組み（D24）は「型が違えば止まる」までしか
// 保証できない。同じ型を2枚足したレシピで、間のメニューが前方の1枚を消すと、
// 並びが繰り上がって**型は一致したまま別のコンポーネントを指す**。
// メニューが何をするかは事前に分からないので、跨いだ時点で覚えた添字を捨てる。
//
// 使うメニュー項目は **FaceEmo/Debug/ResetLocale**。
// シーンもAssetsも触らない（表示言語の設定を戻すだけ）ので、
// 「メニューが走ったこと」だけを作れる。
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
const { adaptersDir } = await import("../src/tools/adapters.js");
const { subscribeLogs } = await import("../src/logs/bus.js");
subscribeLogs((e: any) => {
  const line = e.line ?? e.message ?? "";
  if (typeof line === "string" && line.includes("Unity側スクリプト")) return;
  W("    | " + line);
});
startWorker();

const PROBE = "zz-probe-menu-index";
const SEED = "ma-merge-animator-common";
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
  W("==== 1. メニューを挟んだレシピを置く ====");
  {
    const seed = JSON.parse(fs.readFileSync(path.join(adaptersDir(), `${SEED}.json`), "utf-8"));
    const probe = {
      ...seed,
      name: "メニューを挟んだレシピ（実測用）",
      description: "add-component → run-menu-item → set-property。3つ目は走らないはず",
      // `run-menu-item` があると申告の下限は assets になる
      writes: "assets",
      steps: [
        seed.steps[0],
        {
          op: "run-menu-item",
          menuPath: "FaceEmo/Debug/ResetLocale",
          expectedMethod: "Suzuryg.FaceEmo.Detail.Localization.LocalizationSetting.ResetLocale",
        },
        // 1つ目（add-component）を指す。**メニューを跨いでいる**
        { ...seed.steps[1], componentFromStep: 0 },
      ],
    };
    fs.writeFileSync(probeFile, JSON.stringify(probe, null, 2), "utf-8");
    const r = await call(toolAdaptersRouter, "GET", "/");
    const a = r.body.adapters.find((x: any) => x.id === PROBE);
    W(`  ${PROBE}: ${a?.state}（ローダは通す。止めるのは実行時）`);
    if (a?.state !== "ok") W(`  ★ok にならなかった: ${JSON.stringify(a?.issues ?? a?.refs)}`);
  }

  W("");
  W("==== 2. 適用先を探す ====");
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
  W("==== 3. 走らせる（3ステップ目で止まるはず） ====");
  {
    const r = await runJob({
      name: "tool-adapter-run",
      adapterId: PROBE,
      targetId,
      scenePath,
      label: "メニューを跨いだ添字の実測",
    });
    W(`  ジョブの状態: ${r.state}`);
    const res = (await call(toolAdaptersRouter, "GET", "/run-result")).body;
    W(`  完了${res?.completedSteps}/${res?.totalSteps}ステップ / 落ちたのは${(res?.failedStep ?? -1) + 1}番目`);
    for (const s of res?.steps ?? []) {
      W(`    ステップ${s.index + 1}(${s.op}): ok=${s.ok}` +
        (s.ok ? "" : ` / code=${s.failureCode} / params=${JSON.stringify(s.failureParams)}`));
    }
    W("");
    W("  期待: 1と2は ok、3は走らずに code=tool_adapter_index_untrusted で止まる");
    W(`  結果: ${res?.steps?.[2]?.failureCode === "tool_adapter_index_untrusted"
      ? "★そのとおり止まった" : "★止まっていない（設計と違う）"}`);
    W(`  観測: Assets増=${res?.createdAssets?.length}件 / Assets減=${res?.deletedAssets?.length}件 / ` +
      `ルート増=${res?.addedSceneRoots?.length}件 / ルート減=${res?.removedSceneRoots?.length}件 / ` +
      `PlayMode=${res?.playModeEntered}`);
    W(`  申告=${res?.declaredWrites} / 申告超え=${res?.exceededDeclaration}`);
  }

  W("");
  W("==== 4. メニュー側の記録にも載ったか（F41-2） ====");
  {
    const { listMenuOutcomes } = await import("../src/menus/outcomes.js");
    const hit = (listMenuOutcomes() as any[]).find((o) => o.path === "FaceEmo/Debug/ResetLocale");
    W(`  ${hit ? `載っている（${hit.runs}回 / mode=${hit.mode}）` : "★載っていない"}`);
    W("  期待: レシピ経由で叩いた項目も、メニューのパネルの警告材料になる");
  }

  W("");
  W("==== 5. 履歴と現物 ====");
  {
    const { listHistory } = await import("../src/history/store.js");
    const { getCurrentProject } = await import("../src/projects/manager.js");
    const proj = getCurrentProject()!;
    const entries = (listHistory(proj.id, proj.path, 3).entries as any[]).slice(0, 2);
    for (const e of entries) {
      W(`  ${e.label ?? e.job} / ${e.assetPath ?? "控えなし"} / changed=${e.changed} / ${e.state}`);
    }
  }
} catch (e) {
  W(`  ★例外: ${String(e)}`);
} finally {
  W("");
  W("==== 片付け ====");
  fs.rmSync(probeFile, { force: true });
  W(`  実測用のレシピを消しました: ${path.basename(probeFile)}`);
  W("  ★シーンには MA Merge Animator が1つ付いたままです（履歴から戻すこと）");
  await stopUnityDaemon("実測が終わったため");
  fs.writeFileSync("/tmp/l4-menu-index.txt", log.join("\n"), "utf-8");
  W("  /tmp/l4-menu-index.txt に控えました");
  setTimeout(() => process.exit(0), 1500);
}
