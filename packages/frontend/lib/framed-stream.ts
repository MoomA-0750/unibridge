/**
 * 押し出し型のストリーム（`[4バイト長][JSONの見出し][4バイト長][本体]` の繰り返し）を1件ずつ読む。
 * Scene のプレビューと画面の中のブラウザで使う（backend の stream-pack.ts と対）
 */
import { withProject } from "./project-scope";

export function readFramedStream(
  stream: ReadableStream<Uint8Array>,
): () => Promise<{ header: Record<string, unknown>; body: Uint8Array<ArrayBuffer> } | null> {
  const reader = stream.getReader();
  let buf: Uint8Array<ArrayBuffer> = new Uint8Array(0);

  const fill = async (n: number): Promise<boolean> => {
    while (buf.length < n) {
      const { done, value } = await reader.read();
      if (done) return false;
      const merged = new Uint8Array(buf.length + value.length);
      merged.set(buf);
      merged.set(value, buf.length);
      buf = merged;
    }
    return true;
  };
  const take = (n: number) => {
    const out = buf.slice(0, n);
    buf = buf.slice(n);
    return out;
  };
  const u32 = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, 4).getUint32(0);

  return async () => {
    if (!(await fill(4))) return null;
    const headLen = u32(take(4));
    if (!(await fill(headLen + 4))) return null;
    const header = JSON.parse(new TextDecoder().decode(take(headLen))) as Record<string, unknown>;
    const bodyLen = u32(take(4));
    if (!(await fill(bodyLen))) return null;
    return { header, body: take(bodyLen) };
  };
}


export type FramedMessage = {
  header: Record<string, unknown>;
  body: Uint8Array<ArrayBuffer>;
  /** 届いた時刻（Date.now()） */
  receivedAt: number;
};

/** Worker と受け渡す中身（framed-stream.worker.ts と対） */
export type WorkerReply =
  | { type: "opened"; status: number }
  | { type: "message"; header: Record<string, unknown>; body: Uint8Array<ArrayBuffer>; receivedAt: number }
  | { type: "end" }
  | { type: "error"; message: string };

/**
 * 押し出し型のストリームを Worker で開いて読む。
 *
 * **届いた時刻を正しく測るため。** 画面側（メインスレッド）で読むと、視点を回している間は
 * 描き直しに追われて読むのが遅れ、回線が空いていても1枚が 100〜400ms 遅れて届いたように
 * 見えた（tofu を headless Chrome から。量を 120kbps まで下げても変わらなかった）。
 * backend はこの時刻でビットレートを決める（rate-control.ts）ので、回線の遅れだけを測りたい。
 * WebRTC も、届いた時刻は通信を受け持つ側で記録している。
 *
 * 開けなかった（応答が 2xx でない）ときは `status` を返し、読む関数は null。
 * Worker を作れない環境では null を返す（呼ぶ側はメインスレッドで読む）
 */
export async function readFramedStreamInWorker(
  url: string,
  signal: AbortSignal,
): Promise<{ status: number; next: (() => Promise<FramedMessage | null>) | null } | null> {
  let worker: Worker;
  try {
    worker = new Worker(new URL("./framed-stream.worker.ts", import.meta.url), { type: "module" });
  } catch {
    return null;
  }
  const queue: WorkerReply[] = [];
  let wake: (() => void) | null = null;
  const close = () => worker.terminate();
  worker.onmessage = (e: MessageEvent<WorkerReply>) => {
    queue.push(e.data);
    wake?.();
  };
  worker.onerror = () => {
    queue.push({ type: "error", message: "The preview stream reader failed" });
    wake?.();
  };
  signal.addEventListener("abort", close, { once: true });
  // ★Worker の中の fetch は、このタブのプロジェクトを名乗る包み（project-scope.ts）を通らない。URL で名乗る
  //   （名乗らないと、別のプロジェクトの Unity に Scene を描かせていた）
  worker.postMessage({ url: new URL(withProject(url), location.href).href });

  const take = async (): Promise<WorkerReply> => {
    while (!queue.length) {
      if (signal.aborted) return { type: "end" };
      await new Promise<void>((resolve) => {
        wake = resolve;
        signal.addEventListener("abort", () => resolve(), { once: true });
      });
      wake = null;
    }
    return queue.shift()!;
  };

  const first = await take();
  if (first.type === "error") {
    close();
    throw new Error(first.message);
  }
  if (first.type !== "opened") {
    close();
    return { status: 0, next: null };
  }
  if (first.status < 200 || first.status >= 300) {
    close();
    return { status: first.status, next: null };
  }
  return {
    status: first.status,
    next: async () => {
      const m = await take();
      if (m.type === "message") return { header: m.header, body: m.body, receivedAt: m.receivedAt };
      close();
      if (m.type === "error") throw new Error(m.message);
      return null;
    },
  };
}
