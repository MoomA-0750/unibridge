/**
 * Scene が止まっているときに重ねる細かい1枚（と「1枚ずつ」）の画素の上限。
 *
 * 設定（端末ごと）で「自動・4K・1440p・1080p」を選ぶ。既定は自動で、4K から始めて回線に合わせて下げる。
 * 考え方は backend の動画のビットレートの調整（packages/backend/src/unity/rate-control.ts）と同じ:
 *   - 配信の1枚ごとの「送ってから届くまで」（見出しの sentAt との差）の、直近 30 秒の最小を回線そのものの遅れ
 *     （＋時計のずれ）とみなし、直近 9 枚の中央値がそれを超えた分を「途中で溜まっている時間」とする
 *   - 溜まりが 150ms を超えた、または細かい1枚が届くまで 1.5 秒を越えたら1段下げる（1 秒おき）
 *   - 溜まりが 60ms 未満で、細かい1枚も 0.7 秒以内に届いている状態が続けば1段上げる
 *     （上げた後 3 秒、下げた後 8 秒は上げない）。下げるのは速く、上げるのはゆっくり
 * 1080p まで下がったら重ねない（動かしている間の配信と同じ細かさなので、重ねる意味が無い）。
 * （2026-11-19、本人の頼み。c827bad で 4K に仮決めしたもの）
 */

export type StillLimit = "auto" | "3840" | "2560" | "1920";

export const STILL_LIMIT_KEY = "unibridge.preview.still-max";

/** 段（画素数）。0 が一番細かい */
const LEVELS = [3840 * 2160, 2560 * 1440, 1920 * 1080];

export function isStillLimit(v: unknown): v is StillLimit {
  return v === "auto" || v === "3840" || v === "2560" || v === "1920";
}

export function readStillLimit(): StillLimit {
  try {
    const v = localStorage.getItem(STILL_LIMIT_KEY);
    return isStillLimit(v) ? v : "auto";
  } catch {
    return "auto";
  }
}

/** 既定（auto）は保存を消す（操作系・映し方と同じ考え方） */
export function writeStillLimit(v: StillLimit): void {
  try {
    if (v === "auto") localStorage.removeItem(STILL_LIMIT_KEY);
    else localStorage.setItem(STILL_LIMIT_KEY, v);
  } catch {
    // 保存できなくても、この画面の間は効く
  }
}

const OVERUSE_MS = 150;
const UNDERUSE_MS = 60;
const QUEUE_SAMPLES = 9;
const MIN_SAMPLES = 5;
const BASE_WINDOW_MS = 30_000;
const STILL_SLOW_MS = 1500;
const STILL_FAST_MS = 700;
const DECREASE_HOLD_MS = 1000;
const INCREASE_HOLD_MS = 3000;
const RECOVER_HOLD_MS = 8000;

/** 回線に合わせた段。開いている Scene のパネルで共有する（回線は端末で1つ） */
class StillLimiter {
  level = 0;
  private delays: { at: number; ms: number }[] = [];
  private lastStillMs: number | null = null;
  private changedAt = 0;
  private lastWasDecrease = false;

  /** 配信の1枚の「送ってから届くまで」 */
  noteDelay(ms: number | null | undefined, now = performance.now()): void {
    if (typeof ms !== "number" || !Number.isFinite(ms)) return;
    this.delays.push({ at: now, ms });
    while (this.delays.length > 0 && now - this.delays[0].at > BASE_WINDOW_MS) this.delays.shift();
    this.decide(now);
  }

  /** 細かい1枚を頼んでから届くまで（Unity が描く時間を含む） */
  noteStill(ms: number, now = performance.now()): void {
    this.lastStillMs = ms;
    this.decide(now);
  }

  /** 途中で溜まっている時間（分からなければ null） */
  queueMs(): number | null {
    if (this.delays.length < MIN_SAMPLES) return null;
    const base = Math.min(...this.delays.map((d) => d.ms));
    const recent = this.delays.slice(-QUEUE_SAMPLES).map((d) => d.ms).sort((a, b) => a - b);
    return recent[recent.length >> 1] - base;
  }

  private decide(now: number): void {
    const q = this.queueMs();
    const slowStill = this.lastStillMs !== null && this.lastStillMs > STILL_SLOW_MS;
    if ((q !== null && q > OVERUSE_MS) || slowStill) {
      if (this.level < LEVELS.length - 1 && now - this.changedAt >= DECREASE_HOLD_MS) {
        this.level += 1;
        this.changedAt = now;
        this.lastWasDecrease = true;
        // 遅かった1枚で続けて下げない（次の1枚で測り直す）
        this.lastStillMs = null;
      }
      return;
    }
    const calm = (q === null || q < UNDERUSE_MS) && (this.lastStillMs === null || this.lastStillMs < STILL_FAST_MS);
    const hold = this.lastWasDecrease ? RECOVER_HOLD_MS : INCREASE_HOLD_MS;
    if (calm && this.level > 0 && now - this.changedAt >= hold) {
      this.level -= 1;
      this.changedAt = now;
      this.lastWasDecrease = false;
    }
  }
}

export const stillLimiter = new StillLimiter();

/** 細かい1枚の画素数の上限（設定と回線から） */
export function stillMaxPixels(limit: StillLimit): number {
  if (limit === "3840") return LEVELS[0];
  if (limit === "2560") return LEVELS[1];
  if (limit === "1920") return LEVELS[2];
  return LEVELS[stillLimiter.level];
}
