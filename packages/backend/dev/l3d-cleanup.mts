// L3-d/e の後始末。使い捨て。開いた窓を閉じて常駐を止める。
process.env.UNITY_DAEMON_MODE = process.env.UNITY_DAEMON_MODE ?? "gui";
const { editorWindowsRouter } = await import("../src/routes/editor-windows.js");
const { stopUnityDaemon } = await import("../src/unity/daemon.js");

async function call(method: string, url: string, body?: unknown) {
  const init: RequestInit = { method };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers = { "content-type": "application/json" };
  }
  const res = await editorWindowsRouter.request(url, init);
  return { status: res.status, json: await res.json().catch(() => null) as any };
}

const list = await call("GET", "/");
for (const w of list.json?.items ?? []) {
  // こちらが作ったものは負のidになる（`CreateInstance` 由来）。
  // ドックに元から載っていたものには触らない
  if (w.id < 0) {
    const r = await call("POST", `/${w.id}/close`);
    console.log(`閉じた ${w.type} id=${w.id} status=${r.status}`);
  }
}
await stopUnityDaemon("L3-d/eの実測が終わったため").catch((e) => console.log("停止に失敗: " + e));
console.log("常駐を止めた");
process.exit(0);
