/**
 * 押し出し型のストリームの1件（`[4バイト長][JSONの見出し][4バイト長][本体]`）。
 * Scene のプレビュー（routes/preview.ts）と画面の中のブラウザ（routes/browser.ts）で使う。
 * 読む側は frontend の `lib/api.ts` の `readFramedStream`
 */
export function packMessage(header: object, body?: Buffer): Uint8Array {
  const head = Buffer.from(JSON.stringify(header), "utf-8");
  const data = body ?? Buffer.alloc(0);
  const out = Buffer.alloc(8 + head.length + data.length);
  out.writeUInt32BE(head.length, 0);
  head.copy(out, 4);
  out.writeUInt32BE(data.length, 4 + head.length);
  data.copy(out, 8 + head.length);
  return out;
}
