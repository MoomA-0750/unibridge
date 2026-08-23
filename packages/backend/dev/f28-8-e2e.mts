// F28-8の実測。使い捨て。
//
// 主張はこう:「GUIで起こすと、こちらが頼んでいないのにツールがプロジェクトを
// 書き換える」。検証用プロジェクトには**餌が仕掛かったまま**になっている
// （`legacyClampBlendShapeWeights: 0`。SDKはこれを1にしたがる）。
//
// ★測りたいのは仕組みの側の順序: **控えはUnityを起こす前に取れているか。**
// 起動を待ってから取ると、起動時の書き換えごと控えに入って永久に見えなくなる。
process.env.UNITY_DAEMON_MODE = "gui";

import fs from "fs";

const OUT = "/tmp/f28-8-report.txt";
const log: string[] = [];
function W(s: string) { console.log(s); log.push(s); }
function flush() { fs.writeFileSync(OUT, log.join("\n") + "\n"); }

const { runUnityJob } = await import("../src/unity/process.js");
const { stopUnityDaemon } = await import("../src/unity/daemon.js");
const { guiWriteReport } = await import("../src/unity/gui-writes.js");
const { getCurrentProject } = await import("../src/projects/manager.js");
const { subscribeLogs } = await import("../src/logs/bus.js");
subscribeLogs((e: any) => W("    | " + (e.message ?? JSON.stringify(e))));

const project = getCurrentProject()!;
const SCENE = "Assets/Scene/base 1.unity";

try {
  W(`プロジェクト: ${project.path}`);
  W("");
  W("==== 1. 起こす前（控えはまだ無い） ====");
  W(JSON.stringify(await guiWriteReport(true, project.path)));

  W("");
  W("==== 2. GUIで常駐を起こす（起こす前に控えが取られるはず） ====");
  const t0 = Date.now();
  await runUnityJob(
    { executeMethod: "UnibridgeTools.DumpHierarchy", idempotent: true, extraArgs: ["-scenePath", SCENE] },
    () => {},
  );
  W(`  起動と1往復で ${((Date.now() - t0) / 1000).toFixed(1)}秒`);

  W("");
  W("==== 3. 起動直後の差 ====");
  W(JSON.stringify(await guiWriteReport(true, project.path), null, 2));

  // SDKの検証は起動から少し遅れて走ることがある。**1回だけで結論を出さない**
  for (const wait of [15, 30]) {
    await new Promise((r) => setTimeout(r, wait * 1000));
    W("");
    W(`==== 4. さらに${wait}秒待った後 ====`);
    W(JSON.stringify(await guiWriteReport(true, project.path), null, 2));
    flush();
  }
} catch (e) {
  W(`!! ${e}`);
} finally {
  W("");
  W("==== 片付け: 常駐を落とす ====");
  await stopUnityDaemon("F28-8の実測が終わったため").catch((e) => W(`  ${e}`));
  W("");
  W("==== 落とした後にもう一度（控えは残っているはず） ====");
  W(JSON.stringify(await guiWriteReport(true, project.path), null, 2));
  flush();
  W("done");
  flush();
  process.exit(0);
}
