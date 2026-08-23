// L3-b の実測。使い捨て。
// ★ルート（Hono）をそのまま叩く。Redisが無くても index.ts を読まなければ動く。
process.env.UNITY_DAEMON_MODE = process.env.UNITY_DAEMON_MODE ?? "gui";

import fs from "fs";
import path from "path";

const SHOT = "/tmp/l3b-shots";
fs.mkdirSync(SHOT, { recursive: true });
const log: string[] = [];
function W(s: string) { console.log(s); log.push(s); }

const { editorWindowsRouter } = await import("../src/routes/editor-windows.js");
const { stopUnityDaemon } = await import("../src/unity/daemon.js");
// backendのログをそのまま流す（原因はここにしか出ないことがある）
const { subscribeLogs } = await import("../src/logs/bus.js");
subscribeLogs((e: any) => W("    | " + (e.message ?? JSON.stringify(e))));

async function call(method: string, url: string, body?: unknown) {
  const init: RequestInit = { method };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers = { "content-type": "application/json" };
  }
  const t0 = Date.now();
  const res = await editorWindowsRouter.request(url, init);
  const ms = Date.now() - t0;
  const type = res.headers.get("content-type") ?? "";
  if (type.startsWith("image/")) {
    const buf = Buffer.from(await res.arrayBuffer());
    return { status: res.status, ms, image: buf, meta: res.headers.get("X-Editor-Window") };
  }
  return { status: res.status, ms, json: await res.json() as any };
}

try {
  // -------------------------------------------------------------------------
  W("");
  W("==== 0. batchモードの門（Unityを起こさずに断るか） ====");
  process.env.UNITY_DAEMON_MODE = "batch";
  {
    // config は import 時に env を読むので、ここだけ読み込み直す
    const mod = await import("../src/config.js");
    (mod.config.unityDaemon as any).mode = "batch";
    const r = await call("POST", "/1/capture");
    W(`  status=${r.status} ${r.ms}ms  ${JSON.stringify(r.json)}`);
    (mod.config.unityDaemon as any).mode = "gui";
  }

  // -------------------------------------------------------------------------
  W("");
  W("==== 1. 開ける型の一覧（Unityの起動を含む） ====");
  {
    const r = await call("GET", "/types");
    W(`  status=${r.status} ${r.ms}ms`);
    if (r.status !== 200) { W("  ★失敗: " + JSON.stringify(r.json)); throw new Error("types"); }
    const j = r.json;
    W(`  型 ${j.items.length}件 / 走査 ${j.totalScanned}件 / 世代=${j.generation} mode=${j.mode}`);
    W(`  本体以外: ${j.items.filter((i: any) => !i.builtin).length}件`);
    W("  例: " + j.items.filter((i: any) => !i.builtin).slice(0, 5)
        .map((i: any) => `${i.type}(${i.assembly})`).join(" | "));
  }

  // -------------------------------------------------------------------------
  W("");
  W("==== 2. 今開いている窓 ====");
  let docked: any = null;
  {
    const r = await call("GET", "/");
    W(`  status=${r.status} ${r.ms}ms  ${r.json.items.length}件`);
    for (const w of r.json.items)
      W(`    ${w.parentKind.padEnd(9)} 撮影可=${w.capturable} id=${w.id} ${w.type} pos=${w.x},${w.y} ${w.width}x${w.height}`);
    docked = r.json.items.find((w: any) => w.parentKind === "DockArea");
  }

  // -------------------------------------------------------------------------
  W("");
  W("==== 3. 浮かせて開く ====");
  let id = 0;
  {
    const r = await call("POST", "/open", {
      type: "UnityEditor.InspectorWindow", x: 80, y: 80, width: 420, height: 760,
    });
    W(`  status=${r.status} ${r.ms}ms  ${JSON.stringify(r.json)}`);
    if (r.status !== 200) throw new Error("open");
    id = r.json.id;
  }

  // -------------------------------------------------------------------------
  W("");
  W("==== 4. 開いた直後に撮る（★1枚目が真っ白にならないか） ====");
  {
    const r = await call("POST", `/${id}/capture`);
    W(`  status=${r.status} ${r.ms}ms`);
    if (r.status !== 200) { W("  ★失敗: " + JSON.stringify(r.json)); }
    else {
      W(`  meta=${r.meta}`);
      fs.writeFileSync(path.join(SHOT, "1-just-opened.png"), r.image!);
      W(`  ${r.image!.length}バイト → ${SHOT}/1-just-opened.png`);
    }
  }

  // -------------------------------------------------------------------------
  W("");
  W("==== 5. もう一度撮る（絵のハッシュ・座標は毎回返るか） ====");
  {
    const r = await call("POST", `/${id}/capture`);
    W(`  status=${r.status} ${r.ms}ms meta=${r.meta}`);
    if (r.image) fs.writeFileSync(path.join(SHOT, "2-again.png"), r.image);
  }

  // -------------------------------------------------------------------------
  W("");
  W("==== 6. ★ドックに載った窓を撮ろうとする（肯定形の門。ここで死んだら負け） ====");
  if (!docked) W("  ドックに載った窓が見つからなかった（この確認はできていない）");
  else {
    W(`  対象: id=${docked.id} ${docked.type} 親=${docked.parentKind}`);
    const r = await call("POST", `/${docked.id}/capture`);
    W(`  status=${r.status} ${r.ms}ms  ${JSON.stringify(r.json)}`);
  }

  // -------------------------------------------------------------------------
  W("");
  W("==== 7. 門のあとも常駐は生きているか ====");
  {
    const r = await call("GET", "/");
    W(`  status=${r.status} ${r.ms}ms  ${r.json?.items?.length}件（生きていれば件数が返る）`);
  }

  // -------------------------------------------------------------------------
  W("");
  W("==== 8. 閉じる / 閉じたものをもう一度閉じる ====");
  {
    let r = await call("POST", `/${id}/close`);
    W(`  1回目 status=${r.status} ${r.ms}ms ${JSON.stringify(r.json)}`);
    r = await call("POST", `/${id}/close`);
    W(`  2回目 status=${r.status} ${r.ms}ms ${JSON.stringify(r.json)}`);
    r = await call("POST", `/${id}/capture`);
    W(`  閉じた窓を撮る status=${r.status} ${JSON.stringify(r.json)}`);
  }
} catch (e) {
  W("★途中で失敗: " + (e instanceof Error ? e.stack : String(e)));
} finally {
  W("");
  W("==== 後始末 ====");
  await stopUnityDaemon("L3-bの実測が終わったため").catch((e) => W("  停止に失敗: " + e));
  fs.writeFileSync("/tmp/l3b-report.txt", log.join("\n") + "\n");
  W("報告 → /tmp/l3b-report.txt");
  process.exit(0);
}
