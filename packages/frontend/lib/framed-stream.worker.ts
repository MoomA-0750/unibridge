/// <reference lib="webworker" />
// 押し出し型のストリームを読み、1件ずつ届いた時刻を付けて画面側へ渡す（framed-stream.ts）。
// 閉じるときは画面側がこの Worker ごと止める
import { readFramedStream } from "./framed-read";
import type { WorkerReply } from "./framed-stream";

const scope = self as unknown as DedicatedWorkerGlobalScope;
const post = (m: WorkerReply, transfer: Transferable[] = []) => scope.postMessage(m, transfer);

scope.onmessage = async (e: MessageEvent<{ url: string }>) => {
  try {
    const res = await fetch(e.data.url, { cache: "no-store" });
    post({ type: "opened", status: res.ok && res.body ? res.status : res.status || 0 });
    if (!res.ok || !res.body) return;
    const read = readFramedStream(res.body);
    for (;;) {
      const m = await read();
      if (!m) break;
      post({ type: "message", header: m.header, body: m.body, receivedAt: Date.now() }, [m.body.buffer]);
    }
    post({ type: "end" });
  } catch (err) {
    post({ type: "error", message: err instanceof Error ? err.message : String(err) });
  }
};
