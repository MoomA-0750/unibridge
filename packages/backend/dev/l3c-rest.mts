// L3-c の未実測だった入力種別（後半）。使い捨て。**常駐は前半のものが生きている前提**。
//
//   MouseMove … IMGUIの窓は `wantsMouseMove` を立てないと見ない、が通説。**確かめる**
//   MouseDrag … 転がし棒を掴んで引く。押し下げ〜離しを1ジョブに入れる
//   character … 「IMGUIのテキスト欄が見るのは keyCode ではなく character」という
//               **コード中の主張**（UnibridgeWindows.cs）を裏取りする。名前欄に打つ
process.env.UNITY_DAEMON_MODE = process.env.UNITY_DAEMON_MODE ?? "gui";

import fs from "fs";
import path from "path";

const SHOT = "/tmp/l3c-shots";
const log: string[] = [];
function W(s: string) { console.log(s); log.push(s); }

const { editorWindowsRouter } = await import("../src/routes/editor-windows.js");
const { jobsRouter } = await import("../src/routes/jobs.js");
const { startWorker } = await import("../src/jobs/worker.js");
const { subscribeLogs } = await import("../src/logs/bus.js");
subscribeLogs((e: any) => {
  const line = e.line ?? e.message ?? "";
  if (typeof line === "string" && line.includes("Unity側スクリプト")) return;
  W("    | " + line);
});
startWorker();

const H = JSON.parse(fs.readFileSync("/tmp/l3c-handoff.json", "utf-8"));

async function call(router: any, method: string, url: string, body?: unknown) {
  const init: RequestInit = { method };
  if (body !== undefined) { init.body = JSON.stringify(body); init.headers = { "content-type": "application/json" }; }
  const res = await router.request(url, init);
  if ((res.headers.get("content-type") ?? "").startsWith("image/")) {
    return { status: res.status, image: Buffer.from(await res.arrayBuffer()), meta: res.headers.get("X-Editor-Window") };
  }
  return { status: res.status, json: (await res.json()) as any };
}
async function job(body: unknown, timeoutMs = 120000) {
  const submitted = await call(jobsRouter, "POST", "/", body);
  if (submitted.status !== 201) return { ok: false, detail: submitted.json };
  const id = submitted.json.id;
  const t0 = Date.now();
  for (;;) {
    const st = await call(jobsRouter, "GET", `/${id}`);
    if (st.json?.state === "completed") return { ok: true, ms: Date.now() - t0, result: st.json.result };
    if (st.json?.state === "failed") return { ok: false, ms: Date.now() - t0, detail: st.json.failedReason };
    if (Date.now() - t0 > timeoutMs) return { ok: false, detail: "timeout" };
    await new Promise((r) => setTimeout(r, 300));
  }
}
async function shoot(tag: string) {
  const r = await call(editorWindowsRouter, "POST", `/${H.windowId}/capture`);
  if (r.status !== 200) { W(`  撮れなかった: ${JSON.stringify(r.json)}`); return null; }
  const m = JSON.parse(r.meta!);
  fs.writeFileSync(path.join(SHOT, `${tag}.png`), r.image!);
  W(`  ${tag}: hash=${m.hash} 色数=${m.colors} → ${SHOT}/${tag}.png`);
  return m;
}
async function send(events: unknown[], label: string) {
  const r = await job({ name: "editor-window-input", windowId: H.windowId, generation: H.generation, events, label });
  W(`  ${r.ok ? "通った" : "★失敗"} ${r.ms ?? "-"}ms 結果=${JSON.stringify(r.ok ? r.result : r.detail)}`);
  return r;
}

try {
  W("");
  W("==== 0. まず一番上へ戻す（前半は下端で終わっている） ====");
  await send([{ type: "ScrollWheel", x: H.cx, y: H.cy, deltaY: -60 }], "L3-c 先頭へ");
  const top = await shoot("10-top");
  W(`  最初の絵に戻ったか: ${top?.hash === H.baseHash ? "戻った" : `★戻っていない（期待=${H.baseHash}）`}`);

  W("");
  W("==== 1. MouseMove（通説では効かないはず。確かめる） ====");
  // 「Select」ボタンの上（点）。基準の絵で image(568,191) ppp=2 → point(284,95)
  await send([{ type: "MouseMove", x: 284, y: 95 }], "L3-c MouseMoveの実測");
  const mm = await shoot("11-mousemove");
  W(`  絵は${mm?.hash === top?.hash ? "★変わらなかった（＝この窓は見ていない）" : "変わった"}`);

  W("");
  W("==== 2. MouseDrag（転がし棒を掴んで引く） ====");
  // 右端の転がし棒。基準の絵で image x≈905 → point x≈452、つまみは point y≈4..195
  await send([
    { type: "MouseDown", x: 452, y: 60, clickCount: 1 },
    { type: "MouseDrag", x: 452, y: 200, deltaY: 140 },
    { type: "MouseUp", x: 452, y: 200, clickCount: 1 },
  ], "L3-c MouseDragの実測");
  const md = await shoot("12-mousedrag");
  W(`  絵は${md?.hash === top?.hash ? "★変わらなかった" : "変わった"}`);
  W(`  転がしで見た絵と同じか: ${md?.hash === H.baseHash ? "先頭のまま" : "動いた"}`);

  W("");
  W("==== 3. character（テキスト欄。コード中の主張の裏取り） ====");
  await send([{ type: "ScrollWheel", x: H.cx, y: H.cy, deltaY: -60 }], "L3-c 先頭へ戻す");
  await shoot("13-before-typing");
  // 名前欄（Plum）。基準の絵で image(430,37) ppp=2 → point(215,18)
  W("  名前欄をクリックして焦点を入れる");
  await send([
    { type: "MouseDown", x: 215, y: 18, clickCount: 1 },
    { type: "MouseUp", x: 215, y: 18, clickCount: 1 },
  ], "L3-c 名前欄に焦点");
  await shoot("14-focused");

  W("  ★`key` を空にして `character` だけ送る（コード中のコメント通りの送り方）");
  await send([
    { type: "KeyDown", x: 215, y: 18, character: "Z" },
    { type: "KeyDown", x: 215, y: 18, character: "Z" },
  ], "L3-c characterの実測");
  const typed = await shoot("15-typed-character");

  W("  比較のため `keyCode` だけ（character 無し）でも送る");
  await send([{ type: "KeyDown", x: 215, y: 18, key: "Y" }], "L3-c keyCodeだけの実測");
  const keyed = await shoot("16-typed-keycode");
  W(`  character後: ${typed?.hash}  keyCode後: ${keyed?.hash}`);
  W(`  keyCodeだけで更に変わったか: ${keyed?.hash === typed?.hash ? "★変わらなかった（＝keyCodeでは打てない）" : "変わった"}`);

  W("");
  W("==== 4. ★ここまでで何かディスクに書かれたか ====");
  const { guiWriteReport } = await import("../src/unity/gui-writes.js");
  const { getCurrentProject } = await import("../src/projects/manager.js");
  const p = getCurrentProject();
  W(`  ${JSON.stringify(await guiWriteReport(true, p?.path ?? null), null, 2)}`);
} catch (e) {
  W("★途中で失敗: " + (e instanceof Error ? e.stack : String(e)));
} finally {
  W("");
  W("==== 片付け: 常駐を落とす（打った名前は保存していないので捨てられる） ====");
  try {
    const { stopUnityDaemon } = await import("../src/unity/daemon.js");
    await stopUnityDaemon("L3-cの実測が終わったため");
  } catch (e) { W("  落とせなかった: " + e); }
  fs.writeFileSync("/tmp/l3c-report-b.txt", log.join("\n") + "\ndone\n");
  process.exit(0);
}
