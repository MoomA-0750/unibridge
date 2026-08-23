// F28-8の続き。使い捨て。
//
// 起動しただけでは餌（`legacyClampBlendShapeWeights: 0`）は書き換わらなかった。
// 前回の一件は「検証中」＝**SDKのウィンドウが開いていた**時に起きている。
// 「いつ書くのか」を確かめる: 窓を開けた時なら、L3のパネルこそがその瞬間に
// 立ち会う場所なので、注意書きの置き場としても正しいことになる。
//
// ★これはprobe扱い。**製品コードではないのでツール名を名指ししてよい**
//   （`check-no-tool-names.mjs` の対象外）。
process.env.UNITY_DAEMON_MODE = "gui";

import fs from "fs";

const OUT = "/tmp/f28-8b-report.txt";
const log: string[] = [];
function W(s: string) { console.log(s); log.push(s); }
function flush() { fs.writeFileSync(OUT, log.join("\n") + "\n"); }

const { editorWindowsRouter } = await import("../src/routes/editor-windows.js");
const { runUnityJob } = await import("../src/unity/process.js");
const { stopUnityDaemon } = await import("../src/unity/daemon.js");
const { guiWriteReport } = await import("../src/unity/gui-writes.js");
const { getCurrentProject } = await import("../src/projects/manager.js");
const { subscribeLogs } = await import("../src/logs/bus.js");
subscribeLogs((e: any) => W("    | " + (e.line ?? JSON.stringify(e))));

const project = getCurrentProject()!;
const SCENE = "Assets/Scene/base 1.unity";

async function call(method: string, url: string, body?: unknown) {
  const init: RequestInit = { method };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers = { "content-type": "application/json" };
  }
  const res = await editorWindowsRouter.request(url, init);
  return { status: res.status, json: (await res.json()) as any };
}

let openedId: number | null = null;
try {
  W("==== 1. GUIで起こす（控えは起こす前に取られる） ====");
  await runUnityJob(
    { executeMethod: "UnibridgeTools.DumpHierarchy", idempotent: true, extraArgs: ["-scenePath", SCENE] },
    () => {},
  );
  W(JSON.stringify(await guiWriteReport(true, project.path)));

  W("");
  W("==== 2. 開ける窓の型からSDKのものを探す ====");
  const types = await call("GET", "/types");
  const items: any[] = types.json.items ?? [];
  W(`  型 ${items.length}件`);
  const sdk = items.filter((i) =>
    /VRC|VRChat/i.test(i.type) && /(ControlPanel|SdkControlPanel|Builder)/i.test(i.type));
  for (const s of sdk) W(`  候補: ${s.type} / ${s.assembly}`);
  const target = sdk.find((s) => /ControlPanel/i.test(s.type)) ?? sdk[0];
  if (!target) throw new Error("SDKのコントロールパネルらしき型が見つからない");

  W("");
  W(`==== 3. ${target.type} を開く ====`);
  const opened = await call("POST", "/open", { type: target.type, width: 640, height: 780 });
  W(`  status=${opened.status} ${JSON.stringify(opened.json).slice(0, 300)}`);
  openedId = opened.json?.id ?? null;

  for (const wait of [10, 20, 30]) {
    await new Promise((r) => setTimeout(r, wait * 1000));
    W("");
    W(`==== 4. 開けてから累計${10 + 20 + 30 - (60 - wait)}秒あたり ====`);
    W(JSON.stringify(await guiWriteReport(true, project.path), null, 2));
    flush();
  }
} catch (e) {
  W(`!! ${e}`);
} finally {
  W("");
  W("==== 片付け ====");
  if (openedId !== null) {
    try { W(`  閉じる: ${JSON.stringify((await call("POST", `/${openedId}/close`)).json)}`); }
    catch (e) { W(`  閉じられず: ${e}`); }
  }
  W(JSON.stringify(await guiWriteReport(true, project.path), null, 2));
  await stopUnityDaemon("F28-8bの実測が終わったため").catch((e) => W(`  ${e}`));
  flush();
  W("done");
  flush();
  process.exit(0);
}
