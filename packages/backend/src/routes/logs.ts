import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import {
  LOG_SOURCES,
  clearLogs,
  readLogs,
  subscribeLogs,
  type LogEntry,
} from "../logs/bus.js";
import { isUnityRunning, runUnityJob } from "../unity/process.js";
import { CodedError } from "../api-errors.js";

// ---------------------------------------------------------------------------
// /api/logs — 集約されたログを読む
//
// 中身の説明は logs/bus.ts。
// ---------------------------------------------------------------------------

export const logsRouter = new Hono();

// ---------------------------------------------------------------------------
// GET    /api/logs/unity?since=<seq> → { running, cleared, last, skipped, items[] }
// DELETE /api/logs/unity             → Unity の Console を消す
//
// Unity の Console と同じもの（UnibridgeConsole.cs が常駐の中に控えたログ。スタックトレースつき）。
// ★常駐が動いていなければ起こさない（見ているだけで Unity が起きないように）。読み出しは
//   無操作の計時を始め直さない（開いておくだけで常駐が止まらなくならないように）
// ---------------------------------------------------------------------------
const CONSOLE_LINE = /^\[UnibridgeConsole\] (\{.*\})$/;

logsRouter.get("/unity", async (c) => {
  if (!isUnityRunning()) return c.json({ running: false, cleared: 0, last: 0, skipped: false, items: [] });
  const since = parseSince(c.req.query("since")) ?? 0;
  let got: unknown = null;
  try {
    await runUnityJob(
      { executeMethod: "UnibridgeTools.ReadUnityConsole", idempotent: true, passive: true, failInModal: true, extraArgs: ["-since", String(since)] },
      (line) => {
        const m = CONSOLE_LINE.exec(line);
        if (m) got = JSON.parse(m[1]);
      },
    );
  } catch (e) {
    if (e instanceof CodedError) return c.json(e.body(), 409);
    return c.json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
  return c.json({ running: true, ...((got as object | null) ?? { cleared: 0, last: since, skipped: false, items: [] }) });
});

logsRouter.delete("/unity", async (c) => {
  if (!isUnityRunning()) return c.json({ cleared: true });
  try {
    await runUnityJob({ executeMethod: "UnibridgeTools.ClearUnityConsole", passive: true }, () => {});
  } catch (e) {
    if (e instanceof CodedError) return c.json(e.body(), 409);
    return c.json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
  return c.json({ cleared: true });
});

/** `?since=` を読む。数値でなければ「最初から」とみなす */
function parseSince(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

/** スナップショット。パネルを開いた時に**過去分も**出すために使う */
logsRouter.get("/", (c) => {
  const snapshot = readLogs(parseSince(c.req.query("since")));
  return c.json({ ...snapshot, sources: LOG_SOURCES });
});

/** 画面の「消す」 */
logsRouter.delete("/", (c) => {
  clearLogs();
  return c.json({ cleared: true });
});

// ---------------------------------------------------------------------------
// SSE: 新しい行の配信
// GET /api/logs/stream?since=<seq>
//
// **接続すると、溜まっている分が先に流れてから続きが来る。**
// そのため画面は過去分を別途取りに行かなくてよい。
//
// イベント種別:
//   hello     — 接続直後に1回 { dropped, capacity }
//   log       — 新しい1行（LogEntry をそのままJSONで）
//   gap       — since の続きが既に捨てられていた（間が抜けている）
//   heartbeat — 生存確認（30秒ごと）
//
// **`id:` に seq を載せる。** ブラウザの EventSource は切断時に自動再接続し、
// 最後に受け取った `id` を `Last-Event-ID` ヘッダで送り返してくるので、
// それを since として扱えば取りこぼしも二重表示も起きない。
// ---------------------------------------------------------------------------
logsRouter.get("/stream", (c) => {
  // **中継が圧縮・バッファしないよう明示する。**
  // 付け忘れるとNext.jsのdevサーバーがgzipのバッファに溜め込み、
  // 一定量たまるまでブラウザに1バイトも届かない（routes/jobs.ts に詳細）。
  // ログはまさに「疎に出続ける」ものなので、ここを外すと沈黙する
  c.header("Content-Encoding", "identity");
  c.header("X-Accel-Buffering", "no");

  // 再接続時はブラウザが送ってくる Last-Event-ID を優先する
  const since =
    parseSince(c.req.header("Last-Event-ID")) ?? parseSince(c.req.query("since"));

  const res = streamSSE(c, async (stream) => {
    // 溜まっている分を先に流してから購読に移る。
    // **購読を先に張る**ことで、その間に届いた行を落とさない。
    // 先に張ると溜まっている分と重複しうるが、それは seq で弾ける
    // （落とすのは取り返せないが、重複は消せる）
    const pending: LogEntry[] = [];
    const unsubscribe = subscribeLogs((entry) => {
      pending.push(entry);
    });

    try {
      const snapshot = readLogs(since);

      // **捨てた件数と上限を最初に伝える。**
      // 黙って捨てると「出ているはずのログが無い」という別の嘘になる
      await stream.writeSSE({
        event: "hello",
        data: JSON.stringify({
          dropped: snapshot.dropped,
          capacity: snapshot.capacity,
        }),
      });

      if (snapshot.gap) {
        await stream.writeSSE({
          event: "gap",
          data: JSON.stringify({ dropped: snapshot.dropped }),
        });
      }

      let lastSeq = since ?? 0;
      const write = async (entry: LogEntry) => {
        await stream.writeSSE({
          id: String(entry.seq),
          event: "log",
          data: JSON.stringify(entry),
        });
        lastSeq = entry.seq;
      };

      for (const entry of snapshot.entries) await write(entry);

      let heartbeat = 0;
      const POLL_MS = 300;
      const HEARTBEAT_EVERY = Math.ceil(30_000 / POLL_MS);

      while (!stream.closed) {
        if (pending.length > 0) {
          const batch = pending.splice(0, pending.length);
          for (const entry of batch) {
            // 溜まっている分を流している最中に届いたものは重複しうる
            if (entry.seq <= lastSeq) continue;
            await write(entry);
          }
          heartbeat = 0;
          continue;
        }

        heartbeat++;
        if (heartbeat >= HEARTBEAT_EVERY) {
          await stream.writeSSE({ event: "heartbeat", data: String(Date.now()) });
          heartbeat = 0;
        }

        await stream.sleep(POLL_MS);
      }
    } finally {
      // 途中で投げても購読は必ず外す（残すとバッファが解放されない）
      unsubscribe();
    }
  });

  res.headers.set("Cache-Control", "no-cache, no-transform");
  return res;
});
