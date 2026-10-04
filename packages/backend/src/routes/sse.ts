import type { Context } from "hono";
import { streamSSE, type SSEStreamingApi } from "hono/streaming";

/**
 * 中継に圧縮・バッファさせない `streamSSE`。
 *
 * frontendは `/api/*` をNext.jsのdevサーバー経由で中継しており、
 * Next.jsはブラウザの `Accept-Encoding: gzip` を見てSSEまでgzipする。
 * gzipのバッファに溜まると、**一定量たまるかストリームが終わるまで
 * ブラウザに1バイトも届かない**（理由の全文は routes/jobs.ts の logs/stream）。
 *
 * ジョブとログのSSEには付いていたが、プロジェクト作成・clone・VPMの
 * SSEには付いていなかった。プロジェクト作成（数分）では進捗が1行も出ず、
 * 終わっても画面が「作成中…」のまま戻らなかった
 * （`Content-Encoding: gzip` で返っていたのを確認。
 * `dev/active/avatar-kaihen-e2e/findings.md`）。
 * **SSEを新しく足すときは `streamSSE` ではなくこれを使う。**
 */
export function streamSSEUnbuffered(
  c: Context,
  cb: (stream: SSEStreamingApi) => Promise<void>,
  onError?: (e: Error, stream: SSEStreamingApi) => Promise<void>,
): Response {
  c.header("Content-Encoding", "identity");
  c.header("X-Accel-Buffering", "no");
  const res = streamSSE(c, cb, onError);
  // hono の streamSSE が `no-cache` を無条件に代入するので、呼んだあとに上書きする
  res.headers.set("Cache-Control", "no-cache, no-transform");
  return res;
}
