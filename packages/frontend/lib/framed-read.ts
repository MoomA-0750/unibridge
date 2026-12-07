/**
 * 押し出し型のストリーム（`[4バイト長][JSONの見出し][4バイト長][本体]` の繰り返し）を1件ずつ読む。
 * Scene のプレビューと画面の中のブラウザで使う（backend の stream-pack.ts と対）。
 *
 * ★この読み方は Worker（framed-stream.worker.ts）からも読み込む。画面の部品（project-scope.ts など）を
 *   import しないこと。Turbopack はクライアント向けの組み立てで `typeof window === "undefined"` の
 *   守りを消すので、Worker の読み込みが `window is not defined` で落ち、映像が始まらなかった（2026-12-07）
 */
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
