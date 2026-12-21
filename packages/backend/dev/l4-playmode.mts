// L4: ★**Play Modeに入ったら止まるか**（F43-4の1つ目）。使い捨て。
//
// 見たいのは1つだけ:
//   Play Modeに入るメニューを踏んだステップが**そこで落ちて**、
//   後ろのステップが**走らない**こと。
//
// なぜ止めるのか: Play Modeに入ると以降の編集は保存されない。
// 止めずに進むと、**残らないと分かっている変更を「適用しました」と報告する**
// ことになり、履歴側（1バイトも書いていない）と画面が反対のことを言う。
//
// なぜ av3emulator ではないのか: あれは「Play Modeに入った状態で使う」ツールで、
// メニュー項目からPlay Modeに入る導線があるとは限らない。
// `probe/UnibridgeProbeL4.cs` に最小の項目を用意した（安全網つき）。
//
// モードは環境変数で切り替える。**batchで入れないなら gui で測る**:
//   UNITY_DAEMON_MODE=gui npx tsx dev/l4-playmode.mts
process.env.UNITY_DAEMON_MODE = process.env.UNITY_DAEMON_MODE || "batch";

import fs from "fs";
import path from "path";

const log: string[] = [];
function W(s: string) { console.log(s); log.push(s); }
W(`(モード: ${process.env.UNITY_DAEMON_MODE})`);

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
  if (typeof line === "string" && /\[probe-l4\]|Play Mode|ステップ/.test(line)) W("    | " + line);
});
startWorker();

const PROBE = "zz-probe-playmode";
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
  W("==== 1. 適用先とメニューを取る ====");
  let targetId = "";
  let scenePath = "";
  const methods = new Map<string, string>();
  {
    const r = await runJob({ name: "hierarchy-dump" });
    const dump = JSON.parse(
      fs.readFileSync(path.join(config.screenshotDir, "hierarchy.json"), "utf-8")
    );
    scenePath = dump.scenePath ?? "";
    const roots = dump.roots ?? dump.nodes ?? [];
    const pick = roots.find((n: any) => (n.children?.length ?? 0) > 0) ?? roots[0];
    targetId = pick?.id ?? "";
    W(`  ${r.state} / scene=${scenePath} / target=${pick?.name}`);

    await runJob({ name: "menu-items", targetId, scenePath });
    const list = (await call(menusRouter, "GET", "/items")).body;
    for (const it of list?.items ?? []) {
      if (typeof it.path === "string" && it.path.startsWith("Unibridge Probe L4/")) {
        methods.set(it.path, it.method);
      }
    }
    W(`  プローブの項目: ${methods.size}件`);
  }

  W("");
  W("==== 2. Play Mode → その次 のレシピを置く ====");
  {
    const enter = "Unibridge Probe L4/Enter Play Mode";
    const after = "Unibridge Probe L4/Create Scene Root";
    const probe = {
      schemaVersion: 1,
      name: "Play Modeに入るレシピ（実測用）",
      description: "1つ目でPlay Modeに入る。2つ目は走らないはず",
      writes: "assets",
      steps: [
        { op: "run-menu-item", menuPath: enter, expectedMethod: methods.get(enter) ?? "UNKNOWN" },
        { op: "run-menu-item", menuPath: after, expectedMethod: methods.get(after) ?? "UNKNOWN" },
      ],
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
  W("==== 3. 走らせる（1つ目で止まるはず） ====");
  {
    // 前回の結果を今回のものと取り違えないように、先に消しておく
    fs.rmSync(path.join(config.screenshotDir, "tool-adapter-run.json"), { force: true });
    const r = await runJob({
      name: "tool-adapter-run",
      adapterId: PROBE,
      targetId,
      scenePath,
      label: "Play Modeの門の実測",
    });
    W(`  ジョブの状態: ${r.state}`);
    const res = (await call(toolAdaptersRouter, "GET", "/run-result")).body;
    W(`  完了${res?.completedSteps}/${res?.totalSteps}ステップ / 落ちたのは${(res?.failedStep ?? -1) + 1}番目`);
    for (const s of res?.steps ?? []) {
      W(`    ステップ${s.index + 1}(${s.menuPath ?? s.op}): ok=${s.ok}` +
        (s.ok ? "" : ` / code=${s.failureCode} / params=${JSON.stringify(s.failureParams)}`));
    }
    W(`  playModeEntered=${res?.playModeEntered}`);
    W(`  ルート増=${JSON.stringify((res?.addedSceneRoots ?? []).map((x: any) => x.name))}`);
    W("");
    W("  期待: 1つ目が code=tool_adapter_play_mode で落ち、2つ目は走らない");
    const first = res?.steps?.[0];
    const ranSecond = (res?.steps?.length ?? 0) > 1;
    W(`  結果: ${first?.failureCode === "tool_adapter_play_mode"
      ? "★1つ目で止まった" : `★止まっていない（code=${first?.failureCode}）`}`);
    W(`        2つ目: ${ranSecond ? "★走ってしまった" : "走らなかった（想定どおり）"}`);
    if (res?.playModeEntered !== true) {
      W("  ※ playModeEntered が立っていない＝このモードではPlay Modeに入れていない。");
      W("    UNITY_DAEMON_MODE=gui で測り直すこと");
    }
  }

  W("");
  W("==== 4. Play Modeから抜けたか ====");
  {
    // 安全網（プローブ側の playModeStateChanged）が効いていれば、
    // ここでのスクリーンショットは編集モードのはず。落ちても測定は続ける
    const r = await runJob({ name: "hierarchy-dump" });
    W(`  hierarchy-dump: ${r.state}${r.state === "completed" ? "（応答している＝抜けている見込み）" : ""}`);
    if (r.state !== "completed") W(`  ★${r.reason ?? ""}`);
  }
} catch (e) {
  W(`  ★例外: ${String(e)}`);
} finally {
  W("");
  W("==== 片付け ====");
  fs.rmSync(probeFile, { force: true });
  W(`  実測用のレシピを消しました: ${path.basename(probeFile)}`);
  W("  ★シーンは保存していないが、ルートが増えていないか git status で確かめること");
  await stopUnityDaemon("実測が終わったため");
  fs.writeFileSync("/tmp/l4-playmode.txt", log.join("\n"), "utf-8");
  W("  /tmp/l4-playmode.txt に控えました");
  setTimeout(() => process.exit(0), 1500);
}
