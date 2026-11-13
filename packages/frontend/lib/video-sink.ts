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
  /** meta.seq は配信の通し番号、meta.capturedAt は backend が描き始めた時刻（ms、backend の時計） */
  push(data: Uint8Array, key: boolean, meta?: FrameMeta): void;
  /** 描いた1枚を記録する先（lib/stream-stats.ts） */
  stats: StreamStats | null;
  /**
   * backend に返す番号をこの映し方が決めるか。決めるなら ackSeq を返す（デコードできた1枚の番号。
   * 端末のデコードが追いつかないとき backend が待つ）。決めないなら、受け取った番号を返す
   */
  readonly presentsFrames: boolean;
  /** backend に返す番号（presentsFrames のとき） */
  readonly ackSeq: number;
  /** 映せなくなった理由（デコーダの失敗など）。あれば JPEG に戻す */
  readonly error: Error | null;
  /** 映す大きさが変わったとき（ギズモの位置合わせに使う） */
  onResize: (() => void) | null;
  dispose(): void;
}

import type { StreamStats } from "./stream-stats";

/** poseN はこの1枚を描いた視点の更新番号（Scene。画面が送った時刻を stats が持っている） */
export type FrameMeta = { seq: number; capturedAt?: number; poseN?: number };

/**
 * 描かれないまま止まった（届いているのに描かれない）。映し方が壊れたのではないので、
 * JPEG に落とさずに繋ぎ直す（以前は止まったままで、ページを読み込み直すまで動かなかった）
 */
export class VideoStallError extends Error {
  constructor() {
    super("The video stopped updating");
    this.name = "VideoStallError";
  }
}

/** 届いているのに、この間描かれなければ止まったとみなす */
const STALL_MS = 3000;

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

/**
 * 描く時刻の決め方（WebCodecs）。
 *
 * ★届いたらすぐ（次の requestAnimationFrame で）描いていたら、backend が描き始めた間隔（16〜33ms に
 *   ばらつく）と、届くまでの揺れがそのまま画面に出た。cramgent（Apple Silicon の GPU）から https で
 *   測ると、描いた間隔は中央値 18ms・95% で 50ms、操作から表示までは 61〜89ms に揺れた（2026-11-13）。
 *
 * 今は1枚ずつ「その絵の時刻 ＋ 一定の遅れ」に描く。絵の時刻は:
 *   - 視点を動かした1枚: 画面がその視点を送った時刻（この端末の時計）。絵の動きは視点を送った時刻で
 *     決まるので、これに一定の遅れで揃えると、backend の刻みや届く揺れに関わらず動きが等速に見える
 *   - それ以外（ブラウザ・値の送りなど）: backend が描き始めた時刻（capturedAt。backend の時計なので、
 *     直近で一番早く届いた1枚との差で揃える）
 * 一定の遅れは、届くまでの直近4秒の90%（PLAYOUT_QUANTILE）＋少しの余裕。少しずつしか変えない（下の PLAYOUT_UP…）。
 * 間に合わなかった1枚はすぐ描く
 */
const PLAYOUT_WINDOW_MS = 4000;
/** 揺れに足す余裕（ms） */
const PLAYOUT_MARGIN_MS = 3;
/** 揃えるために足す遅れの上限（ms）。これより揺れるなら、揃えるより速さを取る */
const PLAYOUT_MAX_MS = 60;
/**
 * 何割の絵が間に合うように遅れを決めるか。★97% にすると、Unity の1枚がたまに 100ms を超える
 *   （GPU・メインスレッドの混み）のに合わせて遅れが伸び、操作から表示まで 130〜150ms になった。
 *   間に合わない1割はすぐ描く（その1枚だけ動きが揺れる）
 */
const PLAYOUT_QUANTILE = 0.9;
/**
 * 遅れを変える速さ。★足りないときにすぐ足し・余ったら 1/4 ずつ縮めていたら、遅れがのこぎりの歯のように
 *   上下し、上がるたびに絵が止まり、下がるたびに先へ飛んだ（揺れの中央値 16ms）。1枚ごとに足すのは
 *   4ms まで（0.5 フレームより小さい）、縮めるのは 1 秒に 2ms まで
 */
const PLAYOUT_UP_PER_FRAME_MS = 4;
const PLAYOUT_DOWN_PER_SEC_MS = 2;
/** 直近で一番早く届いた1枚よりこれ以上遅い絵は、揃えずにすぐ描く（ms） */
const PLAYOUT_STALE_MS = 500;

class PlayoutClock {
  private samples: { at: number; d: number }[] = [];
  private delay: number | null = null;
  private lastAt = 0;

  /** 時刻 t の絵がデコードできた（now）。描く時刻を返す（揃えられない古い絵は now） */
  due(t: number, now: number): number {
    const d = now - t;
    // ★つないだ直後の1枚は、前に変えた視点（数秒前）で描かれる。これを測りに入れると遅れが数秒になり、
    //   縮めるのはゆっくりなので、以後の絵がずっと先に回されて描かれず、止まったとみなして繋ぎ直しを
    //   繰り返した（2026-11-13、cramgent の実測）。揃えられないほど古い絵は、測らずにすぐ描く
    if (this.samples.length && d > this.samples.reduce((m, x) => Math.min(m, x.d), Infinity) + PLAYOUT_STALE_MS) return now;
    if (!this.samples.length && d > PLAYOUT_STALE_MS) return now;
    this.samples.push({ at: now, d });
    while (this.samples.length && now - this.samples[0].at > PLAYOUT_WINDOW_MS) this.samples.shift();
    const ds = this.samples.map((x) => x.d).sort((a, b) => a - b);
    const base = ds[0];
    const pq = ds[Math.min(ds.length - 1, Math.floor(ds.length * PLAYOUT_QUANTILE))];
    const want = base + Math.min(PLAYOUT_MAX_MS, pq - base) + PLAYOUT_MARGIN_MS;
    if (this.delay === null) {
      this.delay = want;
    } else if (want > this.delay) {
      this.delay = Math.min(want, this.delay + PLAYOUT_UP_PER_FRAME_MS);
    } else if (this.delay - want > PLAYOUT_MAX_MS) {
      // 大きく余っている（遅れの元が無くなった）。ゆっくり縮めると何秒も遅れたままになるので、一度に縮める
      this.delay = want;
    } else {
      const dt = Math.min(500, now - this.lastAt);
      this.delay = Math.max(want, this.delay - (PLAYOUT_DOWN_PER_SEC_MS * dt) / 1000);
    }
    this.lastAt = now;
    return t + this.delay;
  }

  get value(): number | null {
    return this.delay;
  }

  reset(): void {
    this.samples = [];
    this.delay = null;
  }
}

class WebCodecsSink implements VideoSink {
  readonly element = document.createElement("canvas");
  readonly kind = "webcodecs" as const;
  readonly presentsFrames = true;
  error: Error | null = null;
  onResize: (() => void) | null = null;
  stats: StreamStats | null = null;
  private decoder: VideoDecoder;
  private lastPushAt = 0;
  private lastDrawAt = 0;
  private ctx = this.element.getContext("2d");
  private n = 0;
  /** 描く時刻を待っている1枚（時刻の順） */
  private waiting: { frame: VideoFrame; due: number }[] = [];
  /** 最後に受け取った1枚の timestamp。これ以下の1枚は古いので映さない */
  private lastTimestamp = -1;
  private raf = 0;
  /** 通し番号 → その1枚の時刻（FrameMeta） */
  private meta = new Map<number, FrameMeta>();
  /** 視点を送った時刻で揃える時計と、backend が描き始めた時刻で揃える時計 */
  private poseClock = new PlayoutClock();
  private captureClock = new PlayoutClock();
  private lastPoseN = 0;
  private lastDue = 0;
  /**
   * デコードできた最新の番号。★描いた番号を返していたら、描く時刻まで手元に置く分（数枚）だけ ack が
   *   遅れ、backend が ACK_WINDOW で待って描き始めの間隔が乱れた。デコードの列が伸びるのを止めるには
   *   デコードできた番号で足りる（手元に置くのは最大4枚）
   */
  ackSeq = 0;

  constructor() {
    this.decoder = new VideoDecoder({
      // デコーダが順番を入れ替えて古い1枚を後から出しても（端末のデコーダ次第）、番号が戻ったものは映さない
      output: (frame) => {
        if (frame.timestamp <= this.lastTimestamp) {
          frame.close();
          return;
        }
        this.lastTimestamp = frame.timestamp;
        const seq = Math.round(frame.timestamp / 1000);
        this.ackSeq = seq;
        const m = this.meta.get(seq);
        this.meta.delete(seq);
        const now = performance.now();
        const poseAt = m?.poseN && m.poseN > this.lastPoseN ? this.stats?.poseSentAt(m.poseN) : undefined;
        let due = now;
        if (poseAt !== undefined) {
          this.lastPoseN = m!.poseN!;
          due = this.poseClock.due(poseAt, now);
        } else if (m?.capturedAt !== undefined && !m.poseN) {
          due = this.captureClock.due(m.capturedAt, now);
        }
        // 前の1枚より先には描かない（時計が切り替わったときに順番が入れ替わらないように）
        due = Math.max(due, this.lastDue);
        this.lastDue = due;
        this.waiting.push({ frame, due });
        // 端末のデコーダは手元に置ける1枚の数が限られる（使い切ると次をデコードしない）。古いものから捨てる
        while (this.waiting.length > 8) this.waiting.shift()!.frame.close();
        this.schedule();
      },
      error: (e) => {
        this.error = e instanceof Error ? e : new Error(String(e));
      },
    });
  }

  private schedule(): void {
    if (!this.raf && this.waiting.length) this.raf = requestAnimationFrame((t) => this.draw(t));
  }

  private draw(rafTime: number): void {
    this.raf = 0;
    // この画面の書き換えで見えるまでに、描く時刻が来るもののうち一番新しいもの（半フレーム先まで）
    // rafTime はこの書き換えの時刻（vsync に揃っている）。描いた時刻にもこれを使う（呼ばれた時刻は揺れる）
    const horizon = rafTime + 8;
    let pick = -1;
    for (let i = 0; i < this.waiting.length; i++) if (this.waiting[i].due <= horizon) pick = i;
    if (pick >= 0) {
      for (let i = 0; i < pick; i++) this.waiting[i].frame.close();
      const { frame } = this.waiting[pick];
      this.waiting.splice(0, pick + 1);
      const c = this.element;
      if (c.width !== frame.displayWidth || c.height !== frame.displayHeight) {
        c.width = frame.displayWidth;
        c.height = frame.displayHeight;
        this.onResize?.();
      }
      this.ctx?.drawImage(frame, 0, 0);
      // timestamp は通し番号から振っている（push）
      this.stats?.onPresented(Math.round(frame.timestamp / 1000), rafTime);
      this.lastDrawAt = performance.now();
      frame.close();
    }
    this.schedule();
  }

  configure(avcC: Uint8Array): void {
    this.decoder.configure({ codec: codecString(avcC), description: avcC, optimizeForLatency: true });
  }

  push(data: Uint8Array, key: boolean, meta?: FrameMeta): void {
    if (this.decoder.state !== "configured") return;
    const now = performance.now();
    if (this.lastDrawAt && this.lastPushAt && now - this.lastDrawAt > STALL_MS && now - this.lastPushAt < 500) {
      this.error = new VideoStallError();
    }
    // 間が空いた（止まっていた）後は、遅れを測り直す（止まる前の揺れを持ち越さない）
    if (this.lastPushAt && now - this.lastPushAt > 1000) {
      this.poseClock.reset();
      this.captureClock.reset();
    }
    this.lastPushAt = now;
    if (!this.lastDrawAt) this.lastDrawAt = now;
    // timestamp に通し番号を入れる（描いたときに、どの1枚かを記録するため）
    const seq = meta?.seq ?? ++this.n;
    if (meta) {
      this.meta.set(seq, meta);
      if (this.meta.size > 64) this.meta.delete(this.meta.keys().next().value!);
    }
    this.decoder.decode(new EncodedVideoChunk({ type: key ? "key" : "delta", timestamp: seq * 1000, data }));
  }

  /** 今の一定の遅れ（計測用） */
  get playoutDelay(): { pose: number | null; capture: number | null } {
    return { pose: this.poseClock.value, capture: this.captureClock.value };
  }

  dispose(): void {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    for (const w of this.waiting) w.frame.close();
    this.waiting = [];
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
 * 時刻は 90kHz。★以前は 1/60 秒ずつ固定で振っていた。届くのは描けた順（30fps 前後）なので、再生位置が
 * すぐ末尾に追いつき、1枚ごとに「待つ → 再生」を繰り返していた（Firefox で止まり・カクつき・動かなく
 * なる原因と見た）。今は backend が描き始めた時刻（capturedAt）の間隔で振り、届く揺れの分だけ遅れて
 * 再生する（目標の遅れを保つように再生の速さを少しだけ変える）
 */
const TIMESCALE = 90000;
const FRAME_DURATION = 1500;
/** 目標の遅れの下限・上限（秒） */
const MIN_TARGET_LAG = 0.03;
/** 描き始めた時刻がこれより空いたら、止まっていたとみなして時刻を詰める（ms） */
const GAP_MS = 200;
const MAX_TARGET_LAG = 0.25;

/** 調べるための窓口（?ubdebug=1 のとき PreviewPanel が backend へ送る） */
export function sinkDiagnostics(sink: VideoSink | null): Record<string, unknown> | null {
  if (!(sink instanceof MseSink)) return sink ? { kind: sink.kind } : null;
  const v = sink.element;
  const buffered = v.buffered.length ? [v.buffered.start(0), v.buffered.end(v.buffered.length - 1)] : [];
  return { kind: sink.kind, ...sink.diag, ...sink.internals(), currentTime: v.currentTime, paused: v.paused, readyState: v.readyState, rate: v.playbackRate, buffered };
}

class MseSink implements VideoSink {
  readonly element = document.createElement("video");
  readonly kind = "mse" as const;
  // ★MSE は再生を始める前に数枚溜めるので、描いた番号を返すと backend が描くのを待って互いに止まった。
  //   受け取った番号を返し、遅れは再生の速さで詰める（seekToLive）
  readonly presentsFrames = false;
  readonly ackSeq = 0;
  error: Error | null = null;
  onResize: (() => void) | null = null;
  stats: StreamStats | null = null;
  /** 1枚ごとの時刻（90kHz）と通し番号。描いた1枚を requestVideoFrameCallback の mediaTime から引く */
  private times: { dts: number; seq: number }[] = [];
  /** 描き始めた時刻の間隔の平均（ms）。1枚の長さにする */
  private interval = 33;
  private lastCapturedAt: number | null = null;
  private lastReceivedAt: number | null = null;
  /** 届く間隔と描いた間隔の差の揺れ（秒、指数平均） */
  private jitter = 0.02;
  private lastPushAt = 0;
  private lastPresentAt = 0;
  /** 調べるための数（?ubdebug=1 のとき backend へ送る。iPhone で fps が 0 のままの件） */
  readonly diag = { rvfc: false, callbacks: 0, matched: 0, lastMediaTime: 0, firstDts: -1, lastDts: -1, displayVsNow: 0 };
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
    this.watchPresented();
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

  push(data: Uint8Array, key: boolean, meta?: FrameMeta): void {
    const now = performance.now();
    if (this.lastPresentAt && now - this.lastPresentAt > STALL_MS && now - this.lastPushAt < 500) {
      this.error = new VideoStallError();
    }
    this.lastPushAt = now;
    if (!this.lastPresentAt) this.lastPresentAt = now;
    // 時刻: 前の1枚の終わりに続けて振り、1枚の長さは描き始めた時刻の間隔の平均にする。
    // ★描き始めた時刻をそのまま使うと、止まっていた分の隙間で再生が止まり、前の1枚との間隔を長さに
    //   すると次の1枚と時刻が重なって、ブラウザが重なった1枚とそれに頼る後ろの絵を捨てた（溜まる分が
    //   0.1 秒から増えず、描かれなかった。2026-11-13 の実測）。続けて振れば重ならず、隙間もできない
    const cap = meta?.capturedAt;
    if (typeof cap === "number") {
      if (this.lastCapturedAt !== null) {
        const gap = cap - this.lastCapturedAt;
        // 止まっていた間（絵が変わらず送られなかった）の間隔は平均に入れない
        if (gap > 0 && gap < GAP_MS) this.interval = this.interval * 0.8 + gap * 0.2;
        if (this.lastReceivedAt !== null && gap < GAP_MS) {
          const d = Math.abs((now - this.lastReceivedAt) - gap) / 1000;
          this.jitter = this.jitter * 0.9 + d * 0.1;
        }
      }
      this.lastCapturedAt = cap;
      this.lastReceivedAt = now;
    }
    const duration = Math.round(Math.min(100, Math.max(8, this.interval)) * (TIMESCALE / 1000));
    const dts = this.dts;
    const seg = mediaSegment(++this.seq, dts, data, key, duration);
    if (key) this.keyTimes.push(dts / TIMESCALE);
    this.times.push({ dts, seq: meta?.seq ?? this.seq });
    if (this.times.length > 600) this.times.splice(0, this.times.length - 600);
    this.dts = dts + duration;
    void this.opened.then(() => this.enqueue(seg));
  }

  /** 描いた1枚を記録する（requestVideoFrameCallback。無いブラウザでは記録しない） */
  private watchPresented(): void {
    const v = this.element as HTMLVideoElement & {
      requestVideoFrameCallback?: (cb: (now: number, meta: { mediaTime: number; expectedDisplayTime: number }) => void) => number;
    };
    if (typeof v.requestVideoFrameCallback !== "function") return;
    this.diag.rvfc = true;
    const onFrame = (_now: number, meta: { mediaTime: number; expectedDisplayTime: number }) => {
      this.lastPresentAt = performance.now();
      const t = Math.round(meta.mediaTime * TIMESCALE);
      this.diag.callbacks++;
      this.diag.lastMediaTime = meta.mediaTime;
      this.diag.displayVsNow = Math.round(meta.expectedDisplayTime - performance.now());
      this.diag.firstDts = this.times[0]?.dts ?? -1;
      this.diag.lastDts = this.times[this.times.length - 1]?.dts ?? -1;
      // mediaTime 以下で一番近い1枚
      let lo = 0;
      let hi = this.times.length - 1;
      let found = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (this.times[mid].dts <= t + 2) {
          found = mid;
          lo = mid + 1;
        } else hi = mid - 1;
      }
      if (found >= 0) {
        this.diag.matched++;
        // ★iPhone の Safari の expectedDisplayTime は performance.now() と別の時計（実測で 25 万秒ずれていた）。
        //   そのまま渡すと描いた1枚がすべて「ずっと前」に数えられ、fps が 0 のままだった（2026-11-13）。
        //   1 秒以上離れていたら、いまの時刻で数える
        const now = performance.now();
        const at = Math.abs(meta.expectedDisplayTime - now) < 1000 ? meta.expectedDisplayTime : now;
        this.stats?.onPresented(this.times[found].seq, at);
      }
      if (this.element.isConnected || this.sb) v.requestVideoFrameCallback!(onFrame);
    };
    v.requestVideoFrameCallback(onFrame);
  }

  dispose(): void {
    this.queue = [];
    this.element.removeAttribute("src");
    this.element.load();
    URL.revokeObjectURL(this.url);
  }

  /** 調べるための中身（sinkDiagnostics） */
  internals(): Record<string, unknown> {
    return {
      queue: this.queue.length,
      hasSb: !!this.sb,
      updating: this.sb?.updating ?? null,
      error: this.error ? String(this.error.message ?? this.error) : null,
      msState: this.ms.readyState,
      streaming: (this.ms as unknown as { streaming?: boolean }).streaming ?? null,
      pushes: this.seq,
      sincePushMs: this.lastPushAt ? Math.round(performance.now() - this.lastPushAt) : null,
    };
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
    // 目標の遅れ: 届く揺れの2倍＋20ms（30〜250ms）。これより遅れたら少し速く、進みすぎたら少し遅く
    // 再生して、末尾で止まって待つことも、遅れが溜まることも避ける
    const target = Math.min(MAX_TARGET_LAG, Math.max(MIN_TARGET_LAG, this.jitter * 2 + 0.02));
    // ★遅れるたびに currentTime を末尾へ動かしていた。動かすとブラウザは前のキーフレーム
    //   （600枚に1枚）から解き直し、その間に古い絵が出て、前の絵と今の絵が行き来して見える。
    //   ふだんは再生の速さで寄せ、大きく遅れたとき（1秒超）だけ飛ぶ
    if (lag > 1 || v.currentTime < b.start(b.length - 1)) {
      v.currentTime = Math.max(b.start(b.length - 1), end - target);
      v.playbackRate = 1;
    } else {
      const rate = lag > target + 0.03 ? Math.min(1.5, 1 + (lag - target) * 3) : lag < target * 0.5 ? 0.9 : 1;
      if (Math.abs(v.playbackRate - rate) > 0.02) v.playbackRate = rate;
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

function mediaSegment(seq: number, dts: number, data: Uint8Array, key: boolean, duration = FRAME_DURATION): Uint8Array {
  const mfhd = box("mfhd", bytes([0, 4], [seq, 4]));
  // default-base-is-moof
  const tfhd = box("tfhd", bytes([0x020000, 4], [1, 4]));
  const tfdt = box("tfdt", bytes([0x01000000, 4], [dts, 8]));
  // 同期点は depends_on=2、それ以外は depends_on=1 かつ non-sync
  const flags = key ? 0x02000000 : 0x01010000;
  const trunSize = 8 + 4 + 4 + 4 + 4 + 4 + 4;
  const moofSize = 8 + mfhd.length + 8 + tfhd.length + tfdt.length + trunSize;
  const trun = box("trun", bytes([0x000701, 4], [1, 4], [moofSize + 8, 4], [duration, 4], [data.length, 4], [flags, 4]));
  const moof = box("moof", mfhd, box("traf", tfhd, tfdt, trun));
  const mdat = box("mdat", data);
  const out = new Uint8Array(moof.length + mdat.length);
  out.set(moof);
  out.set(mdat, moof.length);
  return out;
}
