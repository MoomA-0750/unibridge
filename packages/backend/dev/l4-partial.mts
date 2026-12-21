// L4: **途中で落ちたレシピ**の経路を実測する（F35-7の穴埋め）。使い捨て。
//
// 実装はしてあるが一度も走らせていない経路を、わざと壊して通す。見たいのは5つ:
//   1. 途中で落ちたとき、**どこまで進んだか**が結果に出るか
//   2. **巻き戻していない**ことが現物で確かめられるか
//      （＝落ちる前のステップの書き込みがシーンに残っているか）
//   3. ジョブ自体が**失敗**になるか（一覧で成功に見えない）
//   4. 落ちても `tool-adapter-run.json` が残るか
//      （画面はジョブの戻り値が取れないときここから読む。**落ちた時こそ必要**）
//   5. 部分適用でも履歴のエントリ1件で**まるごと戻せる**か
//
// 2種類の落ち方を通す:
//   A) 3ステップ目で落ちる … 1・2ステップ目は**適用済み**で残る
//   B) 1ステップ目で落ちる … 何も適用されていない（completedSteps=0）
//      対象のGameObjectが消えている場合を模す（画面の一覧が古い、の実際の形）
process.env.UNITY_DAEMON_MODE = "batch";

import fs from "fs";
import path from "path";
import { execFileSync } from "child_process";

const log: string[] = [];
function W(s: string) { console.log(s); log.push(s); }

const { config } = await import("../src/config.js");
const { setCurrentProject, getCurrentProject } = await import("../src/projects/manager.js");
const testProject = process.env.UNIBRIDGE_TEST_PROJECT;
if (!testProject) throw new Error("Set UNIBRIDGE_TEST_PROJECT to a disposable test project ID");
setCurrentProject(testProject);
const proj = getCurrentProject()!;

const { jobsRouter } = await import("../src/routes/jobs.js");
const { toolAdaptersRouter } = await import("../src/routes/tool-adapters.js");
const { adaptersDir } = await import("../src/tools/adapters.js");
const { startWorker } = await import("../src/jobs/worker.js");
const { stopUnityDaemon } = await import("../src/unity/daemon.js");
const { subscribeLogs } = await import("../src/logs/bus.js");
subscribeLogs((e: any) => {
  const line = e.line ?? e.message ?? "";
  if (typeof line !== "string") return;
  if (line.includes("Unity側スクリプト")) return;
  // Unityのスタックトレースは長いので頭だけ
  W("    | " + line.split("\n")[0].slice(0, 200));
});
startWorker();

const SEED = "ma-merge-animator-common";
const PROBE = "zz-probe-partial-failure";
const probeFile = path.join(adaptersDir(), `${PROBE}.json`);

function gitStatus(): string {
  return execFileSync("git", ["-c", "core.quotepath=false", "status", "--short"], {
    cwd: proj.path, encoding: "utf-8",
  }).trim();
}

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

/** 結果の要点だけ（全部出すと長い） */
function digest(r: any): string {
  if (!r) return "（結果なし）";
  return [
    `ok=${r.ok}`,
    `完了${r.completedSteps}/${r.totalSteps}ステップ（試したのは${r.steps?.length ?? "?"}件）`,
    `job=${r.jobId}`,
    `落ちたのは${r.failedStep >= 0 ? `${r.failedStep + 1}番目` : "なし"}`,
    `申告=${r.declaredWrites}`,
    `申告超え=${r.exceededDeclaration}`,
    `作られたAsset=${r.createdAssets?.length ?? 0}件`,
  ].join(" / ");
}

try {
  // --- 落ちるレシピを置く -------------------------------------------------
  // 3ステップ目の `path` は**存在しないプロパティ名**。ローダは通す
  // （ローダはプロパティ名の実在まで見ない——見るにはUnityが要る）。
  // Unity側の `ApplyGameObjectEdit` が `FindProperty` で null を得て投げる
  const seed = JSON.parse(fs.readFileSync(path.join(adaptersDir(), `${SEED}.json`), "utf-8"));
  const probe = {
    schemaVersion: 1,
    name: "【実測用】3ステップ目でわざと落ちる",
    description: "F35-7のための使い捨て。3つ目のプロパティ名は存在しない",
    writes: "scene",
    steps: [
      seed.steps[0],
      seed.steps[1],
      { ...seed.steps[2], path: "thisPropertyDoesNotExist" },
    ],
  };
  fs.writeFileSync(probeFile, JSON.stringify(probe, null, 2), "utf-8");

  W("");
  W("==== 0. 置いたレシピが実行できる状態か（ローダは通るはず） ====");
  {
    const r = await call(toolAdaptersRouter, "GET", "/");
    for (const id of [SEED, PROBE]) {
      const a = r.body.adapters.find((x: any) => x.id === id);
      W(`  ${id}: ${a?.state} / 未確認${a?.unverifiedCount}件`);
    }
    W("  ★ローダは「存在しないプロパティ名」を弾かない（弾くにはUnityが要る）。");
    W("    だから ok のまま実行され、Unityの中で落ちる——それがここで見たい経路");
  }

  W("");
  W("==== 1. 適用先を探す ====");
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
    const roots = dump.roots ?? dump.nodes ?? [];
    const pick = roots.find((n: any) => (n.children?.length ?? 0) > 0) ?? roots[0];
    targetId = pick?.id ?? "";
    targetName = pick?.name ?? "";
    W(`  scene=${scenePath} / target=${targetName}`);
  }

  W("");
  W("==== 2. 実行前のgit差分 ====");
  W(gitStatus().split("\n").map((l) => "  " + l).join("\n"));

  // --- A) 3ステップ目で落ちる --------------------------------------------
  W("");
  W("==== 3. A) 途中（3ステップ目）で落ちるレシピを走らせる ====");
  {
    const t0 = Date.now();
    const r = await runJob({
      name: "tool-adapter-run", adapterId: PROBE, targetId, scenePath,
      label: `${PROBE} → ${targetName}`,
    });
    W(`  ジョブの状態: ${r.state}（${((Date.now() - t0) / 1000).toFixed(1)}秒）`);
    W(`  ジョブが言う理由: ${r.reason ?? "（なし）"}`);
    W(`  結果: ${digest(r.result)}`);
    W(`  各ステップ:`);
    for (const s of r.result?.steps ?? []) {
      W(`    ${s.index + 1}. ${s.op} ok=${s.ok} ${s.elapsedMs}ms` +
        (s.componentIndex >= 0 ? ` componentIndex=${s.componentIndex}` : "") +
        (s.failureCode ? ` code=${s.failureCode}` : "") +
        (s.failureMessage ? `\n       ${s.failureMessage.split("\n")[0].slice(0, 180)}` : ""));
    }
  }

  W("");
  W("==== 4. 落ちても結果がファイルに残っているか（画面の逃げ道） ====");
  {
    const r = await call(toolAdaptersRouter, "GET", "/run-result");
    W(`  GET /run-result → ${r.status}`);
    W(`  ${digest(r.body)}`);
    W("  ★ここが404だと、落ちた時に画面が「どこまで進んだか」を出せない");
  }

  W("");
  W("==== 5. 巻き戻していないことを現物で確かめる ====");
  {
    const r = await runJob({ name: "inspector-dump", targetId, scenePath });
    W(`  ${r.state}`);
    const detail = JSON.parse(
      fs.readFileSync(path.join(config.screenshotDir, "inspector.json"), "utf-8")
    );
    let found = false;
    for (const c of detail.components ?? []) {
      const props = c.properties ?? [];
      const flags = props
        .filter((p: any) => p.path === "deleteAttachedAnimator" || p.path === "matchAvatarWriteDefaults")
        .map((p: any) => `${p.path}=${p.value}`);
      if (flags.length > 0) { found = true; W(`  ${c.type ?? c.typeName}: ${flags.join(" / ")}`); }
    }
    if (!found) W("  ★コンポーネントが見つからない＝巻き戻っている（設計と違う）");
    W("  期待: コンポーネントは付いていて、1つ目のフラグだけ true");
    W("        （2ステップ目までは適用済み、3ステップ目は書けていない）");
  }

  // --- B) 1ステップ目で落ちる --------------------------------------------
  W("");
  W("==== 6. B) 1ステップ目で落ちる（対象が消えている場合を模す） ====");
  {
    // 形は正しいが実在しないGlobalObjectId。**パースは通って解決に失敗する**形。
    // 「壊れたID」ではなく「消えたオブジェクト」を模したいのでこうする
    const bogus = targetId.replace(/-(\d+)-(\d+)$/, (_m, a) => `-${a}9-0`);
    W(`  実在しない対象に対して既定のレシピを走らせる`);
    W(`    元:   ${targetId}`);
    W(`    偽:   ${bogus}`);
    const r = await runJob({
      name: "tool-adapter-run", adapterId: SEED, targetId: bogus, scenePath,
      label: `${SEED} → （消えた対象）`,
    });
    W(`  ジョブの状態: ${r.state}`);
    W(`  ジョブが言う理由: ${r.reason ?? "（なし）"}`);
    W(`  結果: ${digest(r.result)}`);
    for (const s of r.result?.steps ?? []) {
      W(`    ${s.index + 1}. ${s.op} ok=${s.ok} code=${s.failureCode}` +
        (s.failureMessage ? `\n       ${s.failureMessage.split("\n")[0].slice(0, 180)}` : ""));
    }
    W("  期待: completedSteps=0 / 申告超え=false（何も書いていないのに書いたと言わない）");
  }

  // --- 履歴 ---------------------------------------------------------------
  W("");
  W("==== 7. 履歴（部分適用でも戻り点は1つか） ====");
  const { listHistory } = await import("../src/history/store.js");
  {
    const entries = (listHistory(proj.id, proj.path, 10).entries as any[])
      .filter((e) => e.job === "tool-adapter-run");
    W(`  レシピの履歴 ${entries.length}件`);
    for (const e of entries) {
      W(`    ${e.detail?.adapterId} / ${e.assetPath ?? "控えなし"}` +
        ` / changed=${e.changed} / ${e.state}` +
        ` / ${e.detail?.stepCount}ステップ / 申告=${e.detail?.writes}`);
    }
    W("  ★Bは何も書いていない。控えが取られていても changed=false のはず");
  }

  W("");
  W("==== 8. 蓄積した観測（D26） ====");
  {
    const o = await call(toolAdaptersRouter, "GET", "/outcomes");
    W(`  ${JSON.stringify(o.body.outcomes, null, 2)}`);
  }

  // --- 戻す ---------------------------------------------------------------
  W("");
  W("==== 9. 部分適用をまるごと戻す ====");
  {
    const { planRevert, revertToEntry } = await import("../src/history/store.js");
    const entries = (listHistory(proj.id, proj.path, 10).entries as any[])
      .filter((e) => e.job === "tool-adapter-run" && e.changed);
    if (entries.length === 0) {
      W("  ★戻せるエントリが無い");
    } else {
      const target = entries[0];
      const plan = planRevert(proj.id, proj.path, target.id);
      const done = revertToEntry(target.id, plan.currentSha256);
      W(`  戻しました: ${done.assetPath} / 破棄した変更 ${done.discardedChanges}件`);
    }
  }

  W("");
  W("==== 10. 戻した後のgit差分 ====");
  W(gitStatus().split("\n").map((l) => "  " + l).join("\n"));
} catch (e) {
  W(`  ★例外: ${String(e)}`);
} finally {
  W("");
  W("==== 片付け ====");
  fs.rmSync(probeFile, { force: true });
  W(`  実測用のレシピを消しました: ${path.basename(probeFile)}`);
  await stopUnityDaemon("F35-7の実測が終わったため");
  fs.writeFileSync("/tmp/l4-partial.txt", log.join("\n"), "utf-8");
  W("  /tmp/l4-partial.txt に控えました");
  setTimeout(() => process.exit(0), 1500);
}
