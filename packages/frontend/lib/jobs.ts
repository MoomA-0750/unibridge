import { UiError, type MessageKey } from "./i18n";

/**
 * ジョブの完了を待つ（SSEのdoneイベント）。
 * 進捗ログを使わない短い操作向けの最小版。
 *
 * **元は `HierarchyContext` の中にあった。** L2でメニューのパネルからも
 * 必要になったので出した。コンテキストの内側に置いたままにすると、
 * パネルがコンテキストを「状態のため」ではなく「関数を借りるため」に
 * import することになる。
 */
export function awaitJobDone(jobId: string, failKey: MessageKey): Promise<void> {
  const es = new EventSource(`/api/jobs/${jobId}/logs/stream`);
  return new Promise<void>((resolve, reject) => {
    es.addEventListener("done", (ev) => {
      const data = JSON.parse((ev as MessageEvent).data) as {
        state: "completed" | "failed";
        reason?: string;
      };
      es.close();
      if (data.state === "completed") resolve();
      else reject(data.reason ? new Error(data.reason) : new UiError(failKey));
    });
    es.addEventListener("error", () => {
      es.close();
      reject(new UiError("job.stream_disconnected"));
    });
  });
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
  const es = new EventSource(`/api/jobs/${jobId}/logs/stream`);
  return new Promise<T | null>((resolve, reject) => {
    es.addEventListener("done", (ev) => {
      const data = JSON.parse((ev as MessageEvent).data) as {
        state: "completed" | "failed";
        reason?: string;
        result?: T;
      };
      es.close();
      if (data.state === "completed") resolve(data.result ?? null);
      else reject(data.reason ? new Error(data.reason) : new UiError(failKey));
    });
    es.addEventListener("error", () => {
      es.close();
      reject(new UiError("job.stream_disconnected"));
    });
  });
}
