import { UiError, type MessageKey } from "./i18n";

/**
 * 「スクリプトのコンパイルエラーで Unity が処理を始められなかった」という失敗の理由を読む
 * （backend の UnityCompileError の文面）。当てはまらなければ null
 */
export function compileErrorOf(reason: string | undefined): { error: string; more: number } | null {
  const m = /Unity could not run the job because scripts have compile errors: (.*?)(?: \(and (\d+) more\))?$/.exec(
    reason ?? "",
  );
  return m ? { error: m[1], more: Number(m[2] ?? 0) } : null;
}

/**
 * backend と取り決めた前置きの付いた失敗の理由を、辞書のキーにする（当てはまらなければ null）。
 * 前置きは英語で固定（`interrupted_by_restart:` は jobs/worker.ts）
 */
export function knownFailureKey(reason: string | null | undefined): MessageKey | null {
  if (reason?.startsWith("interrupted_by_restart:")) return "job.interrupted_by_restart";
  return null;
}

/**
 * ベイクの進み具合の行（worker.ts の `[UnibridgeBake] <lighting|occlusion> <pct>% (<秒>s)`）を画面の言葉にする。
 * 当てはまらない行は null
 */
export function bakeProgressText(
  line: string | null | undefined,
  t: (key: MessageKey, params?: Record<string, string | number>) => string,
): string | null {
  const m = line ? /^\[UnibridgeBake\] (lighting|occlusion) (\d+)% \((\d+)s\)$/.exec(line) : null;
  return m ? t(m[1] === "lighting" ? "bake.progress_lighting" : "bake.progress_occlusion", { percent: m[2], seconds: m[3] }) : null;
}

/** ジョブの失敗の理由を画面の言葉にする（コンパイルエラーだけは訳して、場所を出す） */
export function jobFailureError(reason: string | undefined, failKey: MessageKey): Error {
  const compile = compileErrorOf(reason);
  if (compile) return new UiError(compile.more > 0 ? "job.compile_errors_more" : "job.compile_errors", compile);
  const known = knownFailureKey(reason);
  if (known) return new UiError(known);
  return reason ? new Error(reason) : new UiError(failKey);
}

// ---------------------------------------------------------------------------
// ジョブの終わりを待つ。
//
// ★**接続が切れただけで「失敗しました」と言わない。**
//
//   以前はSSEの `error` が飛んだ瞬間に `job.stream_disconnected` で
//   rejectしていた。`error` は**ジョブの失敗ではなく接続の話**でしかないので、
//   一瞬切れただけで画面には「失敗」が出て、**ユーザーはもう一度押す**。
//   レシピ（L4）もメニュー実行（L2）も**べき等ではない**ので、
//   押し直すとコンポーネントが2つ付く。
//
//   なので接続が切れたら、**ジョブの状態そのものを見に行く**。
//   まだ走っていれば待ち続け、終わっていればその結果を返す。
//   状態すら読めない時だけ諦めるが、そのときも「失敗しました」ではなく
//   **「確かめられませんでした。まだ走っているかもしれません」**と言う。
//
//   同じ保険が `UploadContext` には既にある（数分かかるアップロードで
//   **SSEが無言で死ぬ**ことが実測されたため）。あちらは進捗ログの
//   取りこぼしも埋める必要があるので実装は別のまま、考え方だけ揃えてある。
// ---------------------------------------------------------------------------

/** 状態を見に行く間隔（長く走っているジョブ） */
const POLL_INTERVAL_MS = 700;
/**
 * 投入した直後は細かく見る。★常駐の Unity なら取り出し・書き込みは 50ms 前後で終わるのに、
 * 300ms 待ってから見に行っていたので、1回の操作が「書く → 木 → Inspector」で 1 秒近くかかっていた
 */
const FAST_POLL_MS = 30;
/** 細かく見るのはここまで（そのあとは間を広げる） */
const FAST_POLL_FOR_MS = 1500;
const MID_POLL_MS = 150;
const MID_POLL_FOR_MS = 5000;

/**
 * 何回続けて状態を読めなければ諦めるか。
 *
 * **「読めない」は「失敗した」ではない**（backendが落ちている・
 * ネットワークが切れている、のどちらでも起きる）ので、
 * 諦めるときの文面も分けてある。
 */
/** 状態が読めない時間がこれを超えたら諦める（以前の「2秒×10回」と同じ） */
const MAX_UNREADABLE_MS = 20_000;

type JobOutcome = {
  state: "completed" | "failed";
  reason?: string;
  result?: unknown;
};

type JobSnapshot =
  | { kind: "running" }
  | { kind: "done"; outcome: JobOutcome }
  /** キューに記録が無い（古い実行は消える）。**結果は分からない** */
  | { kind: "gone" }
  /** 状態を読めなかった。**まだ走っているかもしれない** */
  | { kind: "unreadable" };

/** backend に終わるまで待ってもらう長さ（backend の上限は 3 秒）。★長く握ると、ブラウザの同時接続（6本）を
 *  待ちだけで使い切る（前に常時接続で詰まった）。短いジョブはこの間に終わる */
const SERVER_WAIT_MS = 1500;

async function readJob(jobId: string, wait = false): Promise<JobSnapshot> {
  try {
    // ★待ってもらう聞き方（終わったらすぐ返る）。ログは要らないので付けさせない
    const res = await fetch(`/api/jobs/${jobId}${wait ? `?wait=${SERVER_WAIT_MS}&logs=0` : "?logs=0"}`);
    if (res.status === 404) return { kind: "gone" };
    if (!res.ok) return { kind: "unreadable" };
    const job = (await res.json()) as {
      state?: string;
      failedReason?: string;
      result?: unknown;
    };
    if (job.state === "completed") {
      return { kind: "done", outcome: { state: "completed", result: job.result } };
    }
    if (job.state === "failed") {
      return { kind: "done", outcome: { state: "failed", reason: job.failedReason } };
    }
    // waiting / active / delayed など。**まだ終わっていない**
    return { kind: "running" };
  } catch {
    return { kind: "unreadable" };
  }
}

/**
 * ジョブ1件の終わりを待つ本体。
 *
 * 正常時はSSEの `done` で決まり、**状態を見に行く経路は使われない**
 * （見に行くのは、接続が切れたときと、SSEが無言で死んだとき）。
 */
function watchJob<T>(jobId: string, failKey: MessageKey): Promise<T | null> {
  // ★常時接続（EventSource）は使わない。ブラウザは同じサーバーへの接続を6本までしか張らないので、
  //   待っているジョブが何件かあるだけで本数を使い切り、ほかの要求（状態・窓の取得など）が出せなく
  //   なった（Unity がダイアログで止まってジョブが進まないとき、iPad で画面ごと止まった）。
  //   短い問い合わせを繰り返す。最初は早めに見て、あとは間を空ける
  return new Promise<T | null>((resolve, reject) => {
    /** 続けて読めなくなった時刻（読めたら null に戻す） */
    let unreadableSince: number | null = null;
    const started = Date.now();
    const nextDelay = () => {
      const elapsed = Date.now() - started;
      return elapsed < FAST_POLL_FOR_MS ? FAST_POLL_MS : elapsed < MID_POLL_FOR_MS ? MID_POLL_MS : POLL_INTERVAL_MS;
    };
    const tick = async () => {
      const asked = Date.now();
      const snapshot = await readJob(jobId, true);
      // backend が待ってから返した（まだ走っている）なら、すぐ聞き直す。待たずに返った（古い backend・
      // 読めなかった）なら、今までどおり間を空ける
      const waited = Date.now() - asked >= SERVER_WAIT_MS - 200;
      if (snapshot.kind === "done") {
        const outcome = snapshot.outcome;
        if (outcome.state === "completed") resolve((outcome.result as T | undefined) ?? null);
        else reject(jobFailureError(outcome.reason, failKey));
        return;
      }
      if (snapshot.kind === "gone") {
        // 記録ごと消えている。**「失敗した」とは言えない**
        reject(new UiError("job.record_gone"));
        return;
      }
      if (snapshot.kind === "unreadable") {
        unreadableSince ??= Date.now();
        // ★諦めるときも**失敗とは言わない**（押し直すと二重に適用されるため）
        if (Date.now() - unreadableSince >= MAX_UNREADABLE_MS) {
          reject(new UiError("job.lost_track"));
          return;
        }
      } else {
        unreadableSince = null;
      }
      window.setTimeout(() => void tick(), waited ? 0 : nextDelay());
    };
    void tick();
  });
}

/**
 * ジョブの完了を待つ（SSEのdoneイベント）。
 * 進捗ログを使わない短い操作向けの最小版。
 *
 * **元は `HierarchyContext` の中にあった。** L2でメニューのパネルからも
 * 必要になったので出した。コンテキストの内側に置いたままにすると、
 * パネルがコンテキストを「状態のため」ではなく「関数を借りるため」に
 * import することになる。
 */
export async function awaitJobDone(jobId: string, failKey: MessageKey): Promise<void> {
  await watchJob<unknown>(jobId, failKey);
}

/**
 * ジョブの完了を待って**戻り値を受け取る**。
 *
 * `awaitJobDone` との違いは戻り値だけ。押した結果（何件受け取られたか、
 * 押したせいでどの窓が開いたか）はログに書ける形ではないので、
 * backendが `done` イベントに `result` を載せて返す。
 * 載っていなければ null（**戻り値を持たないジョブもある**）
 */
export function awaitJobResult<T>(jobId: string, failKey: MessageKey): Promise<T | null> {
  return watchJob<T>(jobId, failKey);
}
