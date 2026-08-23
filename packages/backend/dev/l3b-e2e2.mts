// L3-b その2。使い捨て。
// 1回目の実測で**撮った絵が全部単色**だった。原因が2つ考えられる:
//   (a) 撮り方が壊れている（GrabPixelsの使い方・反転処理・読み出し）
//   (b) インスペクタに何も選んでいないので、本当に空だった
// **中身を自分で描く窓**（Console / Hierarchy）を撮れば切り分けられる。
process.env.UNITY_DAEMON_MODE = process.env.UNITY_DAEMON_MODE ?? "gui";

import fs from "fs";
import path from "path";

const SHOT = "/tmp/l3b-shots";
fs.mkdirSync(SHOT, { recursive: true });
const log: string[] = [];
function W(s: string) { console.log(s); log.push(s); }

const { editorWindowsRouter } = await import("../src/routes/editor-windows.js");
const { stopUnityDaemon } = await import("../src/unity/daemon.js");

async function call(method: string, url: string, body?: unknown) {
  const init: RequestInit = { method };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers = { "content-type": "application/json" };
  }
  const t0 = Date.now();
  const res = await editorWindowsRouter.request(url, init);
  const ms = Date.now() - t0;
  if ((res.headers.get("content-type") ?? "").startsWith("image/")) {
    return { status: res.status, ms, image: Buffer.from(await res.arrayBuffer()),
             meta: res.headers.get("X-Editor-Window") };
  }
  return { status: res.status, ms, json: (await res.json()) as any };
}

/** 開く → 撮る → 閉じる。撮れた絵と色数を報告する */
async function shoot(type: string, tag: string) {
  W("");
  W(`==== ${type} ====`);
  const opened = await call("POST", "/open", { type, x: 60, y: 60, width: 520, height: 620 });
  if (opened.status !== 200) { W(`  ★開けなかった: ${JSON.stringify(opened.json)}`); return; }
  const id = opened.json.id;
  W(`  開いた id=${id} 親=${opened.json.parentKind} 撮影可=${opened.json.capturable}`);

  for (const n of [1, 2]) {
    const r = await call("POST", `/${id}/capture`);
    if (r.status !== 200) { W(`  ${n}枚目 ★失敗 ${JSON.stringify(r.json)}`); continue; }
    const m = JSON.parse(r.meta!);
    W(`  ${n}枚目 ${r.ms}ms  色数=${m.colors} blank=${m.blank} 試行=${m.attempts}`
      + ` hash=${m.hash} ${m.widthPx}x${m.heightPx} pos=${m.x},${m.y}`);
    fs.writeFileSync(path.join(SHOT, `${tag}-${n}.png`), r.image!);
  }

  const closed = await call("POST", `/${id}/close`);
  W(`  閉じた status=${closed.status}`);
}

try {
  // 何が入っているプロジェクトなのかを一度だけ書き出す（L3-eの当てにする）
  const types = await call("GET", "/types");
  if (types.status === 200) {
    const others = types.json.items.filter((i: any) => !i.builtin);
    fs.writeFileSync("/tmp/l3b-types.txt",
      others.map((i: any) => `${i.assembly}\t${i.type}`).join("\n") + "\n");
    W(`本体以外の型 ${others.length}件 → /tmp/l3b-types.txt`);
  }

  // ★L3-bの受け入れ条件そのもの。**ツールが自分で描く窓**を撮る。
  // （このファイルは dev/ 配下なのでツール名を名指ししてよい）
  await shoot("Suzuryg.FaceEmo.Detail.View.InspectorWindow", "faceemo-inspector");
  await shoot("Suzuryg.FaceEmo.AppMain.MainWindow", "faceemo-main");
} catch (e) {
  W("★途中で失敗: " + (e instanceof Error ? e.stack : String(e)));
} finally {
  W("");
  await stopUnityDaemon("L3-bの実測(2)が終わったため").catch((e) => W("  停止に失敗: " + e));
  fs.writeFileSync("/tmp/l3b-report2.txt", log.join("\n") + "\n");
  W("報告 → /tmp/l3b-report2.txt");
  process.exit(0);
}
