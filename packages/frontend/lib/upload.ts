import { ApiError } from "./api";

/**
 * チャンクアップロード専用のクライアント。
 *
 * `lib/api.ts`の`request<T>()`はJSON前提（Content-Type固定・text()で受けてJSONパース）
 * で作られており、生バイナリ送信・進捗コールバックを無理に共通化すると
 * かえって読みにくくなるため、ここでは独立したヘルパーにしている。
 */

const CHUNK_SIZE = 4 * 1024 * 1024; // 4MB

async function postJson<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const raw = await res.text();
  const parsed = raw ? safeJsonParse(raw) : undefined;
  if (!res.ok) {
    const message =
      parsed && typeof parsed === "object" && "error" in parsed
        ? String((parsed as { error: unknown }).error)
        : res.statusText;
    throw new ApiError(res.status, message, parsed);
  }
  return parsed as T;
}

function safeJsonParse(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

/**
 * ファイルをチャンク分割してアップロードする。
 * `onProgress`は0〜1の割合で呼ばれる。
 * 送信中に例外が発生した場合、サーバー側の一時ファイルは残るが
 * 最終配置先には触れない（backend側の設計で保証されている）。
 */
export async function uploadFile(
  relPath: string,
  file: File,
  onProgress?: (ratio: number) => void,
): Promise<void> {
  const { uploadId } = await postJson<{ uploadId: string }>(
    "/api/files/upload/start",
    { path: relPath, size: file.size },
  );

  let sent = 0;
  for (let offset = 0; offset < file.size; offset += CHUNK_SIZE) {
    const chunk = file.slice(offset, offset + CHUNK_SIZE);
    const res = await fetch(`/api/files/upload/${uploadId}/chunk`, {
      method: "PUT",
      headers: { "Content-Type": "application/octet-stream" },
      body: chunk,
    });
    if (!res.ok) {
      const raw = await res.text();
      const parsed = safeJsonParse(raw);
      const message =
        parsed && typeof parsed === "object" && "error" in parsed
          ? String((parsed as { error: unknown }).error)
          : res.statusText;
      throw new ApiError(res.status, message, parsed);
    }
    sent += chunk.size;
    onProgress?.(sent / file.size);
  }

  await postJson(`/api/files/upload/${uploadId}/complete`, {});
}
