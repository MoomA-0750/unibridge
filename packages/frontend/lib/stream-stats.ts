// ---------------------------------------------------------------------------
// 映像の配信の実測（Scene・Game・ブラウザ）。
//
// ★画面の fps は「受け取った枚数」で、実際に描かれた枚数と合っていなかった（2026-11-13、本人の指摘）。
//   ここでは配信ごとに、受け取った・描いた（video は requestVideoFrameCallback、canvas は描いた時）・
//   視点の更新を送った時刻を記録し、次を出す:
//   - 描いた fps（直近1秒）と、描いた間隔の分布（中央値・95%・99%・最大）
//   - 止まった回数（描いた間隔が 200ms を超えた）
//   - 操作から表示まで（視点の更新 n を送ってから、n 以降で描かれた1枚が描かれるまで）
// 時刻はどれもこの端末の時計（performance.now）なので、サーバーとの時計のずれは入らない。
// 計測の道具（scripts/stream-bench.mjs）は window.__ubStream から読む
// ---------------------------------------------------------------------------

type Presented = { seq: number; t: number };

const KEEP = 4000;

export class StreamStats {
  /** 受け取った1枚: 番号 → 受け取った時刻・視点の更新番号 */
  private received = new Map<number, { t: number; poseN: number; server?: Record<string, number> }>();
  private presented: Presented[] = [];
  private poseSent = new Map<number, number>();
  /** 視点の更新ごとの、操作から表示まで（ms） */
  private motionToPhoton: number[] = [];
  private lastPresentedPoseN = 0;
  private lastPresentedSeq = 0;

  constructor(readonly name: string) {}

  /** 最後に描いた1枚の番号 */
  get presentedSeq(): number {
    return this.lastPresentedSeq;
  }

  /** 視点の更新 n を送った時刻（この端末の時計）。分からなければ undefined */
  poseSentAt(n: number): number | undefined {
    return this.poseSent.get(n);
  }

  /** 視点の更新 n を送った。t はその視点にした時刻（分からなければ送った時刻） */
  onPoseSent(n: number, t = performance.now()): void {
    this.poseSent.set(n, t);
    if (this.poseSent.size > KEEP) this.poseSent.delete(this.poseSent.keys().next().value!);
  }

  /** server は backend が見出しに載せた所要時間など（sentAt・capturedAt・unityMs・encodeMs…） */
  onReceived(seq: number, poseN: number | undefined, server?: Record<string, number>): void {
    this.received.set(seq, { t: performance.now(), poseN: poseN ?? 0, server });
    if (this.received.size > KEEP) this.received.delete(this.received.keys().next().value!);
  }

  /** seq の1枚が描かれた（t は描かれた時刻。分かれば expectedDisplayTime） */
  onPresented(seq: number, t = performance.now()): void {
    if (seq <= this.lastPresentedSeq) return;
    this.lastPresentedSeq = seq;
    this.presented.push({ seq, t });
    if (this.presented.length > KEEP) this.presented.splice(0, this.presented.length - KEEP);
    const poseN = this.received.get(seq)?.poseN ?? 0;
    if (poseN > this.lastPresentedPoseN) {
      // この1枚で初めて映った視点の更新（間の更新は追い越されたので、最後のものの送った時刻で測る）
      const sent = this.poseSent.get(poseN);
      if (sent !== undefined) {
        this.motionToPhoton.push(t - sent);
        if (this.motionToPhoton.length > KEEP) this.motionToPhoton.shift();
      }
      this.lastPresentedPoseN = poseN;
    }
  }

  /** 直近 windowMs に受け取った枚数から出した fps */
  receivedFps(windowMs = 1000): number {
    const now = performance.now();
    let n = 0;
    for (const r of this.received.values()) if (now - r.t <= windowMs) n++;
    return Math.round((n * 1000) / windowMs);
  }

  /** 直近 windowMs に描いた枚数から出した fps */
  presentedFps(windowMs = 1000): number {
    const now = performance.now();
    let n = 0;
    for (let i = this.presented.length - 1; i >= 0 && now - this.presented[i].t <= windowMs; i--) n++;
    return Math.round((n * 1000) / windowMs);
  }

  /** 生の記録（計測の道具が詳しく調べるとき） */
  dump() {
    return {
      received: [...this.received.entries()].map(([seq, r]) => ({ seq, ...r })),
      presented: this.presented,
      poseSent: [...this.poseSent.entries()].map(([n, t]) => ({ n, t })),
    };
  }

  reset(): void {
    this.presented = [];
    this.motionToPhoton = [];
  }

  /**
   * 配信をつなぎ直した。★1枚の通し番号と視点の更新番号はつなぐごとに 1 から振り直すので、前の番号を
   *   持ち越すと「前に描いた番号以下」として描いた1枚を数えなかった。描けている fps が 0 に見え、
   *   backend に 1fps と知らせて送る速さを落とした（2026-11-13、cramgent の実測）
   */
  newConnection(): void {
    this.received.clear();
    this.poseSent.clear();
    this.lastPresentedSeq = 0;
    this.lastPresentedPoseN = 0;
  }

  summary() {
    const p = this.presented;
    const gaps: number[] = [];
    for (let i = 1; i < p.length; i++) gaps.push(p[i].t - p[i - 1].t);
    const span = p.length > 1 ? p[p.length - 1].t - p[0].t : 0;
    return {
      name: this.name,
      frames: p.length,
      fps: span > 0 ? +(((p.length - 1) * 1000) / span).toFixed(1) : 0,
      interval: dist(gaps),
      stalls: gaps.filter((g) => g > 200).length,
      // 受け取ったのに描かれなかった数（描く前に次が来て捨てた・時刻で飛ばした）
      skipped: p.length > 1 ? p[p.length - 1].seq - p[0].seq + 1 - p.length : 0,
      motionToPhoton: dist(this.motionToPhoton),
    };
  }
}

function dist(xs: number[]) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const q = (f: number) => +s[Math.min(s.length - 1, Math.floor(f * s.length))].toFixed(1);
  return { n: s.length, p50: q(0.5), p95: q(0.95), p99: q(0.99), max: +s[s.length - 1].toFixed(1) };
}

/** 開いている配信の実測（名前ごと）。計測の道具が読む */
const registry = new Map<string, StreamStats>();

/** 名前の実測を返す。つなぐたびに呼ぶ（番号を振り直したことにする） */
export function streamStats(name: string): StreamStats {
  let s = registry.get(name);
  if (!s) {
    s = new StreamStats(name);
    registry.set(name, s);
  }
  s.newConnection();
  return s;
}

if (typeof window !== "undefined") {
  (window as unknown as { __ubStream: unknown }).__ubStream = {
    names: () => [...registry.keys()],
    summary: (name?: string) => (name ? registry.get(name)?.summary() : [...registry.values()].map((s) => s.summary())),
    reset: () => registry.forEach((s) => s.reset()),
    dump: (name: string) => registry.get(name)?.dump(),
  };
}
