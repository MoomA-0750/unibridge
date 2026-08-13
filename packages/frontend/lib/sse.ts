import { ApiError } from "./api";

/**
 * POSTボディ付きのSSEを読むための共通ヘルパー。
 *
 * ブラウザ標準の`EventSource`はGETしか送れないため、VPM install/remove/update-all
 * のような「POSTでSSEを返す」backendエンドポイントには使えない。
 * `fetch`のReadableStreamを手動で`\n\n`区切りにパースする。
 */
export type SseEvent = { event: string; data: string };

export async function* streamSSE(
  path: string,
  init: { method: "POST" | "DELETE"; body?: unknown },
): AsyncGenerator<SseEvent> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: init.method,
      headers: init.body !== undefined ? { "Content-Type": "application/json" } : undefined,
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
  } catch (e) {
    throw new ApiError(0, `Could not reach the backend (${path})`, e, "unreachable", {
      path,
    });
  }

  if (!res.ok || !res.body) {
    const text = await res.text().catch(() => "");
    throw new ApiError(res.status, text || res.statusText, text);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let sepIndex: number;
    while ((sepIndex = buffer.indexOf("\n\n")) !== -1) {
      const rawEvent = buffer.slice(0, sepIndex);
      buffer = buffer.slice(sepIndex + 2);

      let eventName = "message";
      const dataLines: string[] = [];
      for (const line of rawEvent.split("\n")) {
        if (line.startsWith("event:")) eventName = line.slice(6).trim();
        else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
      }
      if (dataLines.length > 0) {
        yield { event: eventName, data: dataLines.join("\n") };
      }
    }
  }
}
