import net from "net";

// ---------------------------------------------------------------------------
// 常駐の Unity へつなぎっぱなしにする、Scene・Game の配信用の線（`/preview-stream`）。
//
// `/run` で1枚ずつ頼むと、1枚ごとに接続・列・ファイルの読み書き・GPU 待ちを払い、
// 30fps が天井だった（docs/decisions.md 2026-11-03）。ここでは線を1本張ったまま、
// 1行ずつ「この引数で1枚」を送り、Unity が AsyncGPUReadback で読めた順に画素を返す。
// 頼んだ順に返るので、返事は先頭から順に解決する。
//
// Unity → こちら: [4バイト長][JSON の見出し][4バイト長][画素] の繰り返し
//   見出し: {id, ok, width, height, format: "rgba" | "rgb24", renderMs, readbackMs} か {id, ok:false, error}
// ---------------------------------------------------------------------------

export type StreamedFrame = {
  buf: Buffer;
  width: number;
  height: number;
  format: "rgba" | "rgb24" | "nv12";
  /** Unity のメインスレッドで描くのに掛かった時間 */
  renderMs: number;
  /** 頼んでから画素が読めるまで（GPU の遅れを含む） */
  readbackMs: number;
  /** Unity が頼みを受け取ってから描き始めるまで（メインスレッドの tick 待ち） */
  queueMs: number;
};

type Waiter = { id: number; resolve: (f: StreamedFrame) => void; reject: (e: Error) => void };

export class UnityFrameStream {
  readonly port: number;
  private socket: net.Socket;
  private buf: Buffer = Buffer.alloc(0);
  /**
   * まだつないでいない断片。★届くたびに Buffer.concat していたら、1枚 3.7MB（1280×720 の RGBA）を
   *   64KB ごとに全部コピーし直すことになり、1280×720 で 24fps まで落ちた。足りる分が揃ってからつなぐ
   */
  private pending: Buffer[] = [];
  private pendingBytes = 0;
  /** 次の1件を読み切るのに要るバイト数（分からなければ 0） */
  private need = 0;
  private headerDone = false;
  private nextId = 1;
  private waiters: Waiter[] = [];
  private failed: Error | null = null;
  private ready: Promise<void>;

  constructor(port: number) {
    this.port = port;
    this.socket = net.connect(port, "127.0.0.1");
    this.socket.setNoDelay(true);
    this.ready = new Promise((resolve, reject) => {
      this.socket.once("connect", () => {
        this.socket.write("GET /preview-stream HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n");
        resolve();
      });
      this.socket.once("error", reject);
    });
    this.ready.catch(() => undefined);
    this.socket.on("data", (chunk: Buffer) => this.onData(chunk));
    this.socket.on("error", (e) => this.fail(e));
    this.socket.on("close", () => this.fail(new Error("The Unity frame stream was closed")));
  }

  get closed(): boolean {
    return this.failed !== null;
  }

  /** 1枚頼む。`args` は `RenderPreviewFrame` と同じ形（-out・-quality は要らない） */
  async request(args: string[], timeoutMs = 5000): Promise<StreamedFrame> {
    if (this.failed) throw this.failed;
    await this.ready;
    if (this.failed) throw this.failed;
    const id = this.nextId++;
    return new Promise<StreamedFrame>((resolve, reject) => {
      const timer = setTimeout(() => {
        // 1枚が返らないなら線ごと捨てる（順番で対応を取っているので、抜けたら後ろがずれる）
        this.fail(new Error("Unity did not return a frame in time"));
      }, timeoutMs);
      this.waiters.push({
        id,
        resolve: (f) => {
          clearTimeout(timer);
          resolve(f);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.socket.write(JSON.stringify({ id, args }) + "\n");
    });
  }

  close(): void {
    this.fail(new Error("closed"));
  }

  private fail(e: Error): void {
    if (!this.failed) this.failed = e;
    const waiters = this.waiters;
    this.waiters = [];
    for (const w of waiters) w.reject(this.failed);
    this.socket.destroy();
  }

  private onData(chunk: Buffer): void {
    this.pending.push(chunk);
    this.pendingBytes += chunk.length;
    if (this.buf.length + this.pendingBytes < this.need) return;
    this.buf = Buffer.concat([this.buf, ...this.pending]);
    this.pending = [];
    this.pendingBytes = 0;
    this.need = 0;
    if (!this.headerDone) {
      const end = this.buf.indexOf("\r\n\r\n");
      if (end < 0) return;
      const status = this.buf.subarray(0, end).toString("latin1").split("\r\n")[0] ?? "";
      if (!/^HTTP\/1\.\d 200/.test(status)) {
        this.fail(new Error(`The Unity frame stream was refused: ${status}`));
        return;
      }
      this.buf = this.buf.subarray(end + 4);
      this.headerDone = true;
    }
    while (this.buf.length >= 4) {
      const headLen = this.buf.readUInt32BE(0);
      if (this.buf.length < 8 + headLen) return;
      const bodyLen = this.buf.readUInt32BE(4 + headLen);
      if (this.buf.length < 8 + headLen + bodyLen) {
        this.need = 8 + headLen + bodyLen;
        return;
      }
      const header = JSON.parse(this.buf.subarray(4, 4 + headLen).toString("utf-8")) as Record<string, unknown>;
      const body = this.buf.subarray(8 + headLen, 8 + headLen + bodyLen);
      this.buf = this.buf.subarray(8 + headLen + bodyLen);
      const w = this.waiters.shift();
      if (!w) continue;
      if (header.id !== w.id) {
        this.fail(new Error(`The Unity frame stream got out of order (${String(header.id)} != ${w.id})`));
        return;
      }
      if (header.ok !== true) {
        w.reject(new Error(String(header.error ?? "Unity could not render the frame")));
        continue;
      }
      w.resolve({
        buf: body,
        width: Number(header.width),
        height: Number(header.height),
        format: header.format === "rgb24" ? "rgb24" : header.format === "nv12" ? "nv12" : "rgba",
        renderMs: Number(header.renderMs) || 0,
        readbackMs: Number(header.readbackMs) || 0,
        queueMs: Number(header.queueMs) || 0,
      });
    }
  }
}
