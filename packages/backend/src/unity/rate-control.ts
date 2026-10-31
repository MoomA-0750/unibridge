// ---------------------------------------------------------------------------
// 動画のビットレートを回線に合わせる
//
// 固定のビットレートでは、回線が細いと送り切れない分だけ ack が遅れ、受け取り待ちの
// 枚数（ACK_WINDOW）で描くのが止まって枚数が落ちる。WebRTC（GCC）と同じく、
// **届くまでの時間が延び始めたら1枚あたりの量を減らし、枚数を保つ。**
//
//   - 送った時刻と、その番号の ack が来た時刻の差（届くまでの時間）を測る
//   - 直近の最小値を「回線そのものの遅れ」とみなし、それを超えた分を
//     「途中で溜まっている時間」とする
//   - 溜まりが OVERUSE_MS を超えたら下げる（掛け算で大きく）。溜まりが無い状態が
//     続けば上げる（少しずつ）。下げるのは速く、上げるのはゆっくり
//
// ビットレートは「枠の大きさで決まる上限」に対する割合で持つ。枠の大きさを
// 変えても、回線に合わせた度合いはそのまま引き継ぐ。
//
// **変えるとエンコーダを作り直す**（ffmpeg を起動したままビットレートを変える手段が
// 無い）。最初の1枚はキーフレームで大きいので、変える間隔に下限を置く
// ---------------------------------------------------------------------------

/** これ以上は下げない（960×540 で動きが分かる程度） */
export const MIN_BITRATE = 100_000;

/** 溜まりがこれを超えたら下げる */
const OVERUSE_MS = 150;
/** 溜まりがこれ未満なら、上げてよい */
const UNDERUSE_MS = 40;
const DECREASE = 0.7;
const INCREASE = 1.25;
/** 下げた後、次に下げるまで（下げた後に送った分で判断する） */
const DECREASE_HOLD_MS = 1000;
/** 変えた後、次に上げるまで */
const INCREASE_HOLD_MS = 3000;
/** 上げるには、この間にこれだけの枚数が届いていること（止まっている間は上げない） */
const ACTIVE_WINDOW_MS = 2000;
const ACTIVE_MIN_ACKS = 10;
/** 回線そのものの遅れを取る期間 */
const BASE_WINDOW_MS = 30_000;

type Sent = { seq: number; at: number };

export class RateController {
  /** 上限に対する割合（MIN_BITRATE〜上限） */
  private ratio = 1;
  private sent: Sent[] = [];
  private acked = 0;
  /** 直近の届くまでの時間 [時刻, ms] */
  private delays: Array<[number, number]> = [];
  /** 溜まり（指数平滑） */
  private queueMs = 0;
  private lastChange = 0;
  /** 最後に変えた後に送った最初の番号。これより前の分は判断に使わない */
  private changeSeq = 0;

  /** 今のビットレート。`max` は枠の大きさで決まる上限 */
  bitrate(max: number): number {
    return Math.round(Math.max(Math.min(MIN_BITRATE, max), max * this.ratio));
  }

  onSent(seq: number, now: number): void {
    this.sent.push({ seq, at: now });
    // ack が来ないまま溜まり続けないように
    if (this.sent.length > 120) this.sent.splice(0, this.sent.length - 120);
  }

  onAck(ack: number, now: number): void {
    if (ack <= this.acked) return;
    this.acked = ack;
    let latest: Sent | null = null;
    while (this.sent.length && this.sent[0].seq <= ack) latest = this.sent.shift()!;
    if (!latest) return;
    const d = now - latest.at;
    this.delays.push([now, d]);
    while (this.delays.length && now - this.delays[0][0] > BASE_WINDOW_MS) this.delays.shift();
    if (latest.seq >= this.changeSeq) this.queueMs = this.queueMs * 0.7 + (d - this.baseMs()) * 0.3;
  }

  /**
   * 受け取りが止まっている（受け取り待ちの枚数が上限に達した）ときに呼ぶ。
   * ack が来ないので onAck では測れないが、送った分が溜まっている証拠になる
   */
  onStall(now: number): void {
    const oldest = this.sent.find((s) => s.seq >= this.changeSeq);
    if (oldest) this.queueMs = Math.max(this.queueMs, now - oldest.at - this.baseMs());
  }

  /**
   * 割合を見直す。変えたら true（呼ぶ側がエンコーダを作り直す）。
   * `nextSeq` は次に送る番号
   */
  update(now: number, max: number, nextSeq: number): boolean {
    const before = this.bitrate(max);
    const minRatio = Math.min(1, MIN_BITRATE / max);
    if (this.queueMs > OVERUSE_MS && now - this.lastChange >= DECREASE_HOLD_MS && this.ratio > minRatio) {
      this.ratio = Math.max(minRatio, this.ratio * DECREASE);
    } else if (
      this.queueMs < UNDERUSE_MS &&
      now - this.lastChange >= INCREASE_HOLD_MS &&
      this.ratio < 1 &&
      this.recentAcks(now) >= ACTIVE_MIN_ACKS
    ) {
      this.ratio = Math.min(1, this.ratio * INCREASE);
    } else {
      return false;
    }
    if (this.bitrate(max) === before) return false;
    this.lastChange = now;
    this.changeSeq = nextSeq;
    this.queueMs = 0;
    return true;
  }

  private baseMs(): number {
    let base = Infinity;
    for (const [, v] of this.delays) base = Math.min(base, v);
    return Number.isFinite(base) ? base : 0;
  }

  private recentAcks(now: number): number {
    let n = 0;
    for (const [t] of this.delays) if (now - t <= ACTIVE_WINDOW_MS) n += 1;
    return n;
  }
}
