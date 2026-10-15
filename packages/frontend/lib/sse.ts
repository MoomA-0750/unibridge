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
  /** GET は、ページを更新したあとに操作の記録を流し直すとき（`lib/operations.ts`） */
  init: { method: "POST" | "DELETE" | "GET"; body?: unknown },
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
    // backend の `{ error, code, params }` なら、コードで訳せるように渡す（同じ操作が走っている等）
    let parsed: { error?: string; code?: string; params?: Record<string, string | number> } | null = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
    if (parsed?.code) {
      throw new ApiError(res.status, parsed.error ?? res.statusText, parsed, parsed.code, parsed.params);
    }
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
