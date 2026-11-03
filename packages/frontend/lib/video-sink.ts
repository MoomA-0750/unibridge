// ---------------------------------------------------------------------------
// Scene・Game の動画（H.264）を映す
//
// backend は1枚ごとに AVCC（4バイト長の NAL の並び）を送り、デコーダの設定（avcC）が
// 変わったときだけその前に設定を送る（routes/preview.ts）。映し方は2通り:
//
//   - **WebCodecs**（https・localhost）: 1枚ずつデコードして canvas に描く。遅延が一番小さい
//   - **MSE**（http）: WebCodecs は安全な接続でしか使えない。tofu へ Tailscale の IP で
//     http のまま繋いでいると WebCodecs は無い。MSE は http でも使えるので、1枚ずつ
//     fMP4 に包んで <video> に流す
//
// どちらも使えなければ null。呼ぶ側は JPEG で頼む。
// ---------------------------------------------------------------------------

export interface VideoSink {
  /** 映す要素（canvas か video）。呼ぶ側が画面に置く */
  readonly element: HTMLCanvasElement | HTMLVideoElement;
  /** 映し方（backend のログに残し、どの端末がどちらで映しているかを見る） */
  readonly kind: "webcodecs" | "mse";
  configure(avcC: Uint8Array, width: number, height: number): void;
  push(data: Uint8Array, key: boolean): void;
  /** 映せなくなった理由（デコーダの失敗など）。あれば JPEG に戻す */
  readonly error: Error | null;
  /** 映す大きさが変わったとき（ギズモの位置合わせに使う） */
  onResize: (() => void) | null;
  dispose(): void;
}

/** 一度映せなかったら、そのページでは以後 JPEG で頼む（何度も失敗させない） */
let broken = false;

export function markVideoBroken(): void {
  broken = true;
}

function codecString(avcC: Uint8Array): string {
  const hex = (n: number) => n.toString(16).padStart(2, "0");
  return `avc1.${hex(avcC[1])}${hex(avcC[2])}${hex(avcC[3])}`;
}

/** 使える映し方を選ぶ。無ければ null */
export function createVideoSink(): VideoSink | null {
  if (broken || typeof window === "undefined") return null;
  if (window.isSecureContext && typeof VideoDecoder !== "undefined") return new WebCodecsSink();
  const MS = mediaSourceClass();
  if (MS && MS.isTypeSupported('video/mp4; codecs="avc1.4D401F"')) return new MseSink(MS);
  return null;
}

// ---------------------------------------------------------------------------
// WebCodecs
// ---------------------------------------------------------------------------

class WebCodecsSink implements VideoSink {
  readonly element = document.createElement("canvas");
  readonly kind = "webcodecs" as const;
  error: Error | null = null;
  onResize: (() => void) | null = null;
  private decoder: VideoDecoder;
  private ctx = this.element.getContext("2d");
  private n = 0;
  /** まだ描いていない最新の1枚（新しいのが来たら、描かずに捨てる） */
  private latest: VideoFrame | null = null;
  /** 最後に受け取った1枚の timestamp。これ以下の1枚は古いので映さない */
  private lastTimestamp = -1;
  private raf = 0;

  constructor() {
    this.decoder = new VideoDecoder({
      // ★届いたたびに描いていたら、スマホ（tailscale serve の https）で前の絵と今の絵が行き来して
      //   見えた。Sora の /rc（1920×1080 で約57fps）と同じく、手元には最新の1枚だけを持ち、描くのは
      //   requestAnimationFrame の中で1回だけにする。デコーダが順番を入れ替えて古い1枚を後から
      //   出しても（端末のデコーダ次第）、番号が戻ったものは映さない
      output: (frame) => {
        if (frame.timestamp <= this.lastTimestamp) {
          frame.close();
          return;
        }
        this.lastTimestamp = frame.timestamp;
        this.latest?.close();
        this.latest = frame;
        if (!this.raf) this.raf = requestAnimationFrame(() => this.draw());
      },
      error: (e) => {
        this.error = e instanceof Error ? e : new Error(String(e));
      },
    });
  }

  private draw(): void {
    this.raf = 0;
    const frame = this.latest;
    this.latest = null;
    if (!frame) return;
    const c = this.element;
    if (c.width !== frame.displayWidth || c.height !== frame.displayHeight) {
      c.width = frame.displayWidth;
      c.height = frame.displayHeight;
      this.onResize?.();
    }
    this.ctx?.drawImage(frame, 0, 0);
    frame.close();
  }

  configure(avcC: Uint8Array): void {
    this.decoder.configure({ codec: codecString(avcC), description: avcC, optimizeForLatency: true });
  }

  push(data: Uint8Array, key: boolean): void {
    if (this.decoder.state !== "configured") return;
    this.decoder.decode(
      new EncodedVideoChunk({ type: key ? "key" : "delta", timestamp: (this.n++ * 1e6) / 30, data }),
    );
  }

  dispose(): void {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.latest?.close();
    this.latest = null;
    if (this.decoder.state !== "closed") this.decoder.close();
  }
}

// ---------------------------------------------------------------------------
// MSE（1枚ずつ fMP4 に包んで流す）
// ---------------------------------------------------------------------------

type MediaSourceCtor = typeof MediaSource;

function mediaSourceClass(): MediaSourceCtor | null {
  // iPhone の Safari は ManagedMediaSource だけを持つ（17.1 以降）
  const w = window as unknown as { ManagedMediaSource?: MediaSourceCtor; MediaSource?: MediaSourceCtor };
  return w.ManagedMediaSource ?? w.MediaSource ?? null;
}

/**
 * 90kHz で 60fps。backend は 30fps（1枚ずつ頼むとき）か 60fps（つなぎっぱなしの線のとき）で流す。
 * 短く振っておけば、遅く届いても末尾で待つだけで遅れは溜まらない（速く振りすぎるより安全）
 */
const TIMESCALE = 90000;
const FRAME_DURATION = 1500;

class MseSink implements VideoSink {
  readonly element = document.createElement("video");
  readonly kind = "mse" as const;
  error: Error | null = null;
  onResize: (() => void) | null = null;
  private ms: MediaSource;
  private sb: SourceBuffer | null = null;
  private queue: Uint8Array[] = [];
  private opened: Promise<void>;
  private codec = "";
  private seq = 0;
  private dts = 0;
  /** キーフレームの時刻（秒）。捨てるときの切れ目に使う */
  private keyTimes: number[] = [];
  private url: string;

  constructor(MS: MediaSourceCtor) {
    const v = this.element;
    v.muted = true;
    v.playsInline = true;
    v.autoplay = true;
    v.disablePictureInPicture = true;
    // ManagedMediaSource は、これが無いと再生させてもらえない
    (v as unknown as { disableRemotePlayback: boolean }).disableRemotePlayback = true;
    v.addEventListener("resize", () => this.onResize?.());
    this.ms = new MS();
    this.url = URL.createObjectURL(this.ms);
    v.src = this.url;
    this.opened = new Promise((resolve) =>
      this.ms.addEventListener("sourceopen", () => resolve(), { once: true }),
    );
  }

  configure(avcC: Uint8Array, width: number, height: number): void {
    const init = initSegment(avcC, width, height);
    const codec = codecString(avcC);
    void this.opened.then(() => {
      if (this.error) return;
      try {
        if (!this.sb) {
          this.codec = codec;
          this.sb = this.ms.addSourceBuffer(`video/mp4; codecs="${codec}"`);
          this.sb.addEventListener("updateend", () => this.flush());
          this.sb.addEventListener("error", () => {
            this.error = new Error("The browser could not play the video stream");
          });
        } else if (codec !== this.codec) {
          this.codec = codec;
          this.sb.changeType(`video/mp4; codecs="${codec}"`);
        }
        this.enqueue(init);
      } catch (e) {
        this.error = e instanceof Error ? e : new Error(String(e));
      }
    });
  }

  push(data: Uint8Array, key: boolean): void {
    const seg = mediaSegment(++this.seq, this.dts, data, key);
    if (key) this.keyTimes.push(this.dts / TIMESCALE);
    this.dts += FRAME_DURATION;
    void this.opened.then(() => this.enqueue(seg));
  }

  dispose(): void {
    this.queue = [];
    this.element.removeAttribute("src");
    this.element.load();
    URL.revokeObjectURL(this.url);
  }

  private enqueue(seg: Uint8Array): void {
    this.queue.push(seg);
    this.flush();
  }

  private flush(): void {
    const sb = this.sb;
    if (!sb || sb.updating || this.error) return;
    this.seekToLive();
    const next = this.queue.shift();
    if (!next) {
      this.trim(sb);
      return;
    }
    try {
      sb.appendBuffer(next as Uint8Array<ArrayBuffer>);
    } catch (e) {
      this.error = e instanceof Error ? e : new Error(String(e));
    }
  }

  /**
   * 再生位置を最新の1枚へ寄せる。
   *
   * 時刻は 30fps で振っているが、届くのは描けた順（多くは30fpsより遅い）。
   * 遅ければ末尾で止まって待ち、次の1枚が来たらすぐ映る。速く溜まったときは
   * 古い分を見せずに飛ばす（遅れを溜めない）
   */
  private seekToLive(): void {
    const v = this.element;
    const b = v.buffered;
    if (b.length === 0) return;
    const end = b.end(b.length - 1);
    const lag = end - v.currentTime;
    // ★遅れるたびに currentTime を末尾へ動かしていた。動かすとブラウザは前のキーフレーム
    //   （600枚に1枚）から解き直し、その間に古い絵が出て、前の絵と今の絵が行き来して見える。
    //   ふだんは再生を少し速めて追いつき、大きく遅れたとき（1秒超）だけ飛ぶ
    if (lag > 1 || v.currentTime < b.start(b.length - 1)) {
      v.currentTime = Math.max(b.start(b.length - 1), end - 0.01);
      v.playbackRate = 1;
    } else {
      const rate = lag > 0.1 ? Math.min(2, 1 + lag * 2) : 1;
      if (v.playbackRate !== rate) v.playbackRate = rate;
    }
    if (v.paused) void v.play().catch(() => undefined);
  }

  /**
   * 見終わった分を捨てる（溜め続けると上限で追加できなくなる）。
   *
   * **キーフレームの手前までしか捨てない。** 途中で切ると、ブラウザはそこから次の
   * キーフレームまでを（前の絵が無いと解けないので）まとめて捨てる。キーフレームは
   * 600枚に1枚なので、映している分まで消えて絵が十数秒止まった
   */
  private trim(sb: SourceBuffer): void {
    const v = this.element;
    // ★配信を閉じた直後（プロジェクトの切り替えなど）は SourceBuffer が外されていて、
    //   buffered を読むと例外になる（画面に「1 Issue」として出た）。そのときは何もしない
    let b: TimeRanges;
    try {
      b = sb.buffered;
    } catch {
      return;
    }
    if (!b.length) return;
    let cut: number | undefined;
    for (const t of this.keyTimes) if (t <= v.currentTime - 1) cut = t;
    if (cut === undefined || cut - b.start(0) <= 10) return;
    try {
      sb.remove(0, cut);
      const keep = cut;
      this.keyTimes = this.keyTimes.filter((t) => t >= keep);
    } catch {
      // 次の機会に捨てる
    }
  }
}

// ---------------------------------------------------------------------------
// fMP4 の箱。1本の映像トラックだけの最小限
// ---------------------------------------------------------------------------

function box(type: string, ...parts: Uint8Array[]): Uint8Array {
  const size = 8 + parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(size);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, size);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  let off = 8;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

/** 数値を大きい桁から順に並べる（[値, バイト数] の並び） */
function bytes(...fields: [number, number][]): Uint8Array {
  const out = new Uint8Array(fields.reduce((n, [, len]) => n + len, 0));
  let off = 0;
  for (const [value, len] of fields) {
    for (let i = len - 1; i >= 0; i--) out[off + (len - 1 - i)] = Math.floor(value / 2 ** (8 * i)) & 0xff;
    off += len;
  }
  return out;
}

const MATRIX = bytes([0x10000, 4], [0, 4], [0, 4], [0, 4], [0x10000, 4], [0, 4], [0, 4], [0, 4], [0x40000000, 4]);

function initSegment(avcC: Uint8Array, width: number, height: number): Uint8Array {
  const ftyp = box("ftyp", new TextEncoder().encode("isom"), bytes([0x200, 4]), new TextEncoder().encode("isomiso2avc1iso6mp41"));
  const mvhd = box(
    "mvhd",
    bytes([0, 4], [0, 4], [0, 4], [1000, 4], [0, 4], [0x10000, 4], [0x100, 2], [0, 2], [0, 8]),
    MATRIX,
    new Uint8Array(24),
    bytes([2, 4]),
  );
  const tkhd = box(
    "tkhd",
    bytes([3, 4], [0, 4], [0, 4], [1, 4], [0, 4], [0, 4], [0, 8], [0, 2], [0, 2], [0, 2], [0, 2]),
    MATRIX,
    bytes([width * 0x10000, 4], [height * 0x10000, 4]),
  );
  const mdhd = box("mdhd", bytes([0, 4], [0, 4], [0, 4], [TIMESCALE, 4], [0, 4], [0x55c4, 2], [0, 2]));
  const hdlr = box(
    "hdlr",
    bytes([0, 4], [0, 4]),
    new TextEncoder().encode("vide"),
    new Uint8Array(12),
    new TextEncoder().encode("VideoHandler\0"),
  );
  const avc1 = box(
    "avc1",
    new Uint8Array(6),
    bytes([1, 2]),
    new Uint8Array(16),
    bytes([width, 2], [height, 2], [0x480000, 4], [0x480000, 4], [0, 4], [1, 2]),
    new Uint8Array(32),
    bytes([0x18, 2], [0xffff, 2]),
    box("avcC", avcC),
  );
  const stbl = box(
    "stbl",
    box("stsd", bytes([0, 4], [1, 4]), avc1),
    box("stts", bytes([0, 4], [0, 4])),
    box("stsc", bytes([0, 4], [0, 4])),
    box("stsz", bytes([0, 4], [0, 4], [0, 4])),
    box("stco", bytes([0, 4], [0, 4])),
  );
  const minf = box(
    "minf",
    box("vmhd", bytes([1, 4], [0, 8])),
    box("dinf", box("dref", bytes([0, 4], [1, 4]), box("url ", bytes([1, 4])))),
    stbl,
  );
  const trak = box("trak", tkhd, box("mdia", mdhd, hdlr, minf));
  const mvex = box("mvex", box("trex", bytes([0, 4], [1, 4], [1, 4], [0, 4], [0, 4], [0, 4])));
  const moov = box("moov", mvhd, trak, mvex);
  const out = new Uint8Array(ftyp.length + moov.length);
  out.set(ftyp);
  out.set(moov, ftyp.length);
  return out;
}

function mediaSegment(seq: number, dts: number, data: Uint8Array, key: boolean): Uint8Array {
  const mfhd = box("mfhd", bytes([0, 4], [seq, 4]));
  // default-base-is-moof
  const tfhd = box("tfhd", bytes([0x020000, 4], [1, 4]));
  const tfdt = box("tfdt", bytes([0x01000000, 4], [dts, 8]));
  // 同期点は depends_on=2、それ以外は depends_on=1 かつ non-sync
  const flags = key ? 0x02000000 : 0x01010000;
  const trunSize = 8 + 4 + 4 + 4 + 4 + 4 + 4;
  const moofSize = 8 + mfhd.length + 8 + tfhd.length + tfdt.length + trunSize;
  const trun = box("trun", bytes([0x000701, 4], [1, 4], [moofSize + 8, 4], [FRAME_DURATION, 4], [data.length, 4], [flags, 4]));
  const moof = box("moof", mfhd, box("traf", tfhd, tfdt, trun));
  const mdat = box("mdat", data);
  const out = new Uint8Array(moof.length + mdat.length);
  out.set(moof);
  out.set(mdat, moof.length);
  return out;
}
