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

/** ジョブの失敗の理由を画面の言葉にする（コンパイルエラーだけは訳して、場所を出す） */
export function jobFailureError(reason: string | undefined, failKey: MessageKey): Error {
  const compile = compileErrorOf(reason);
  if (compile) return new UiError(compile.more > 0 ? "job.compile_errors_more" : "job.compile_errors", compile);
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

/** 状態を見に行く間隔。SSEが正常なら決着はそちらでつくので、短くしなくてよい */
const POLL_INTERVAL_MS = 2000;

/**
 * 何回続けて状態を読めなければ諦めるか。
 *
 * **「読めない」は「失敗した」ではない**（backendが落ちている・
 * ネットワークが切れている、のどちらでも起きる）ので、
 * 諦めるときの文面も分けてある。
 */
const MAX_UNREADABLE = 10;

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

async function readJob(jobId: string): Promise<JobSnapshot> {
  try {
    const res = await fetch(`/api/jobs/${jobId}`);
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
  return new Promise<T | null>((resolve, reject) => {
    const es = new EventSource(`/api/jobs/${jobId}/logs/stream`);
    let settled = false;
    let unreadable = 0;

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      es.close();
      window.clearInterval(poll);
      fn();
    };

    const settleWith = (outcome: JobOutcome) =>
      finish(() => {
        if (outcome.state === "completed") {
          resolve((outcome.result as T | undefined) ?? null);
        } else {
          reject(jobFailureError(outcome.reason, failKey));
        }
      });

    const poll = window.setInterval(() => {
      void (async () => {
        const snapshot = await readJob(jobId);
        if (snapshot.kind === "done") {
          settleWith(snapshot.outcome);
          return;
        }
        if (snapshot.kind === "gone") {
          // 記録ごと消えている。**「失敗した」とは言えない**
          finish(() => reject(new UiError("job.record_gone")));
          return;
        }
        if (snapshot.kind === "unreadable") {
          unreadable += 1;
          // ★諦めるときも**失敗とは言わない**（押し直すと二重に適用されるため）
          if (unreadable >= MAX_UNREADABLE) finish(() => reject(new UiError("job.lost_track")));
          return;
        }
        // まだ走っている。読めたのだから数え直す
        unreadable = 0;
      })();
    }, POLL_INTERVAL_MS);

    es.addEventListener("done", (ev) => {
      const data = JSON.parse((ev as MessageEvent).data) as JobOutcome;
      settleWith(data);
    });

    // ★**ここでrejectしない。** 接続の話であって、ジョブの話ではない。
    //   EventSourceは自分で張り直そうとするし、張り直せなくても
    //   上の `poll` が状態を見に行って決着させる。
    //   ただし**終わっていたなら待たせない**ので、その場で1回だけ見に行く
    es.addEventListener("error", () => {
      void (async () => {
        const snapshot = await readJob(jobId);
        if (snapshot.kind === "done") settleWith(snapshot.outcome);
      })();
    });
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
