// ---------------------------------------------------------------------------
// 動画のビットレートを回線に合わせる
//
// 固定のビットレートでは、回線が細いと送り切れない分だけ ack が遅れ、受け取り待ちの
// 枚数（ACK_WINDOW）で描くのが止まって枚数が落ちる（400kbps に絞った中継で、
// 20fps が 15fps になり、約300ms の遅れが溜まった）。WebRTC（GCC）と同じく、
// **届くまでの時間が延び始めたら1枚あたりの量を減らし、枚数を保つ。**
//
//   - 1枚ごとの「送ってから届くまでの時間」を受け手に測ってもらう（見出しの sentAt と
//     受け取った時刻の差。ack と一緒に返ってくる）。**ack が backend に届くまでの時間は
//     使わない。** ブラウザは ack を視点の更新と同じ POST に乗せ、同時に送る数を
//     絞っているので、回線が空いていても ack は 0.4〜0.9秒遅れて届いた（tofu。
//     これで測ると、空いている回線でも最低まで下げてしまった）
//   - 受け手の時計は backend とずれているが、ずれは一定なので、直近の最小値を
//     「回線そのものの遅れ（＋時計のずれ）」とみなし、それを超えた分を
//     「途中で溜まっている時間」とする（WebRTC の GCC と同じく、差の伸びだけを見る）
//   - **溜まりは直近の数枚の中央値で見る。** ブラウザで受け取ると、空いた回線でも
//     1枚ずつは 0〜200ms 揺れた（中継・ブラウザの描画の都合。tofu）。平均では揺れを
//     詰まりと取り違えて下げ続けた。詰まりは続くが、揺れは続かない
//   - 溜まりが OVERUSE_MS を超えたら 0.85 倍に下げる（1秒おき）。
//     **届いた量に合わせて1回で下げることはしない。** 絵が止まっている間や
//     流し始めは送る量そのものが少なく、それに合わせると空いた回線でも一気に下げた
//   - 溜まりが無い状態が続けば上げる。下げるのは速く、上げるのはゆっくり
//
// ビットレートは「枠の大きさで決まる上限」に対する割合で持つ。枠の大きさを
// 変えても、回線に合わせた度合いはそのまま引き継ぐ。
//
// **変えるとエンコーダを作り直す**（ffmpeg を起動したままビットレートを変える手段が
// 無い）。最初の1枚はキーフレームで大きく、それ自体が一時的に溜まりを作るので、
// 変えた直後の数枚は判断に使わず、変える間隔にも下限を置く
// ---------------------------------------------------------------------------

/** これ以上は下げない（960×540 で動きが分かる程度） */
export const MIN_BITRATE = 100_000;

/** 溜まりがこれを超えたら下げる */
const OVERUSE_MS = 150;
/** 溜まりがこれ未満なら、上げてよい */
const UNDERUSE_MS = 60;
/** 溜まりを見る枚数（中央値） */
const QUEUE_SAMPLES = 9;
/** 判断に要る枚数 */
const MIN_SAMPLES = 5;
const DECREASE = 0.85;
const INCREASE = 1.3;
/** 変えた後、次に下げるまで */
const DECREASE_HOLD_MS = 1000;
/** 上げた後、次に上げるまで */
const INCREASE_HOLD_MS = 3000;
/** 下げた後、次に上げるまで（すぐ戻して溜まりを作り直さない） */
const RECOVER_HOLD_MS = 8000;
/** 変えた直後に判断に使わない枚数（キーフレームの分） */
const SETTLE_FRAMES = 4;
/** 上げるには、この間にこれだけの枚数が届いていること（止まっている間は上げない） */
const ACTIVE_WINDOW_MS = 2000;
const ACTIVE_MIN_ACKS = 10;
/** 回線そのものの遅れを取る期間 */
const BASE_WINDOW_MS = 30_000;

type Sent = { seq: number; at: number };

export class RateController {
  /** 上限に対する割合 */
  private ratio = 1;
  /** 送ってまだ ack が来ていない分 */
  private inflight: Sent[] = [];
  /** 直近に届いた分 [時刻, 届くまでの ms] */
  private ackLog: Array<[number, number]> = [];
  private acked = 0;
  /** 変えた後に届いた分の溜まり（新しい順に QUEUE_SAMPLES 枚） */
  private queue: number[] = [];
  private lastChange = 0;
  private lastDecrease = -Infinity;
  /** この番号より前の分は判断に使わない（変えた直後の分） */
  private judgeFrom = 0;

  /** 今のビットレート。`max` は枠の大きさで決まる上限 */
  bitrate(max: number): number {
    return Math.round(Math.max(Math.min(MIN_BITRATE, max), max * this.ratio));
  }

  onSent(seq: number, now: number): void {
    this.inflight.push({ seq, at: now });
    // ack が来ないまま溜まり続けないように
    if (this.inflight.length > 120) this.inflight.splice(0, this.inflight.length - 120);
  }

  /** `delay` は受け手が測った届くまでの ms。無ければ（古い受け手）ack が届いた時刻で測る */
  onAck(ack: number, now: number, delay: number | null): void {
    if (ack <= this.acked) return;
    this.acked = ack;
    let latest: Sent | null = null;
    while (this.inflight.length && this.inflight[0].seq <= ack) latest = this.inflight.shift()!;
    if (!latest) return;
    const d = delay ?? now - latest.at;
    this.ackLog.push([now, d]);
    while (this.ackLog.length && now - this.ackLog[0][0] > BASE_WINDOW_MS) this.ackLog.shift();
    if (latest.seq < this.judgeFrom) return;
    this.queue.push(d - this.baseMs());
    if (this.queue.length > QUEUE_SAMPLES) this.queue.shift();
  }

  /**
   * 割合を見直す。`nextSeq` は次に送る番号。
   * 変えたら true（呼ぶ側は、次の1枚から新しいビットレートで符号化する）
   */
  update(now: number, max: number, nextSeq: number): boolean {
    if (this.queue.length < MIN_SAMPLES) return false;
    const queueMs = median(this.queue);
    const before = this.bitrate(max);
    const minRatio = Math.min(1, MIN_BITRATE / max);
    if (queueMs > OVERUSE_MS && now - this.lastChange >= DECREASE_HOLD_MS && this.ratio > minRatio) {
      this.ratio = Math.max(minRatio, this.ratio * DECREASE);
      this.lastDecrease = now;
    } else if (
      queueMs < UNDERUSE_MS &&
      now - this.lastChange >= INCREASE_HOLD_MS &&
      now - this.lastDecrease >= RECOVER_HOLD_MS &&
      this.ratio < 1 &&
      this.recentAcks(now) >= ACTIVE_MIN_ACKS
    ) {
      this.ratio = Math.min(1, this.ratio * INCREASE);
    } else {
      return false;
    }
    if (this.bitrate(max) === before) return false;
    this.lastChange = now;
    this.judgeFrom = nextSeq + SETTLE_FRAMES;
    this.queue = [];
    return true;
  }

  private baseMs(): number {
    let base = Infinity;
    for (const [, d] of this.ackLog) base = Math.min(base, d);
    return Number.isFinite(base) ? base : 0;
  }

  private recentAcks(now: number): number {
    let n = 0;
    for (const [t] of this.ackLog) if (now - t <= ACTIVE_WINDOW_MS) n += 1;
    return n;
  }
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[s.length >> 1];
}
