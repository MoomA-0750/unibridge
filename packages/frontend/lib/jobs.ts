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
