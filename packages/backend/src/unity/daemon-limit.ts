import fs from "node:fs";
import path from "node:path";
import { config } from "../config.js";
import { peekQueue } from "../jobs/queue.js";
import { isReadOnlyJob } from "../jobs/quiet.js";
import { reportLog } from "../logs/bus.js";
import { isValidProjectId, runInProject } from "../projects/scope.js";
import { viewerCount } from "../projects/viewers.js";
import { createDaemonKeys, daemonLastUsed, peekDaemonRunning, stopUnityDaemonSaving } from "./daemon.js";
import { park, parkedAt, unpark } from "./limit-parked.js";
import { mustKeepAlive } from "./keep-alive.js";

// ---------------------------------------------------------------------------
// 常駐を立てる数の上限（config.unityDaemon.maxDaemons）。
//
// 常駐はプロジェクトごとに立つ（別のタブ・端末で別のプロジェクトを開ける）。1つで 2〜4GB を使うので、
// 上限を超えたら、一番長く使われていない常駐（仕事が走っていないもの）を、未保存のシーンを保存してから
// 止める。止めたプロジェクトは、次に使ったときにまた起きる。
//
// ★黙って止めていた（2026-11-18、本人の要望で直した）。今は止める前に知らせる:
//   - 開く側: 作業画面は、開くと上限を超えるとき、どれを閉じるかを出して確かめてから Unity を起こす
//     （closePreview）
//   - 閉じられる側: そのプロジェクトを開いている作業画面があれば、すぐには止めず WARN_MS 待つ。
//     その間、作業画面に「…秒後に閉じます」と「閉じずに残す」を出す（limitNotice・keepOpen）。
//     開いている画面が無ければ、知らせる相手がいないのですぐ止める
//   - 閉じたプロジェクトは、画面で「もう一度開く」と言われるまで起こさない（limit-parked.ts）
// ---------------------------------------------------------------------------

const CHECK_MS = 5_000;
/** 開いている作業画面がある常駐を止めるまで待つ時間 */
export const WARN_MS = 30_000;
/** 「閉じずに残す」を押した常駐を、止める候補から外しておく時間 */
const KEEP_MS = 10 * 60_000;
/**
 * backend が起動してからこの間は止めない。★起動し直した直後は、どの常駐も「使った時刻」が無く、
 * 画面が様子を聞き直す前に見張ると、本人が使っている常駐を止めかねない
 */
const GRACE_MS = 60_000;
const startedAt = Date.now();

/** 止めると知らせている常駐 → 止める時刻 */
const pending = new Map<string, number>();
/** 「閉じずに残す」を押された常駐 → 候補から外しておく期限 */
const kept = new Map<string, number>();

/** 常駐の引き継ぎの記録（unity-daemon.json）が置き場にあるプロジェクト */
export function persistedDaemonKeys(): string[] {
  const root = path.join(config.screenshotBaseDir, "projects");
  try {
    return fs
      .readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory() && isValidProjectId(d.name) && fs.existsSync(path.join(root, d.name, "unity-daemon.json")))
      .map((d) => d.name);
  } catch {
    return [];
  }
}

/** 動いている常駐（触れていない、backend の起動し直しの前から動いているものも、引き継ぐ記録から数える） */
export function runningDaemonKeys(): string[] {
  const keys = new Set([...createDaemonKeys(), ...persistedDaemonKeys()]);
  return [...keys].filter((k) => peekDaemonRunning(k));
}

/**
 * 人が頼んだ仕事（取り込み・アップロード・メニューの実行など）が走っているか。
 * ★読むだけの仕事（画面が自動で頼む Hierarchy の読み込み・撮影など）は数えない。開いている画面は
 *   それを絶えず頼むので、数えると知らせた常駐が「仕事中」になって候補から外れ、知らせが別の
 *   常駐へ移っていった（tofu で確かめた）。読むだけの仕事は途中で止まってもやり直す
 */
async function isBusy(key: string): Promise<boolean> {
  const q = peekQueue(key);
  if (!q) return false;
  const active = await q.getActive().catch(() => null);
  if (active === null) return true;
  return active.some((j) => j?.data && !isReadOnlyJob(j.data));
}

/**
 * 止める順に並べた候補。知らせ済みのものを先に（★知らせを見ている画面が様子を聞くと「使った」に
 * なり、毎回別の常駐へ知らせが移っていく）、あとは使っていない順。仕事が走っているもの・
 * 「閉じずに残す」を押されたもの・exclude は外す
 */
async function candidates(running: string[], exclude?: string): Promise<string[]> {
  const now = Date.now();
  for (const [k, until] of kept) if (until <= now) kept.delete(k);
  const ordered = [...running]
    // Claude が返答しているプロジェクトは閉じない（誰も画面を開いていなくても。unity/keep-alive.ts）
    .filter((k) => k !== exclude && !kept.has(k) && !mustKeepAlive(k))
    .sort((a, b) => Number(pending.has(b)) - Number(pending.has(a)) || daemonLastUsed(a) - daemonLastUsed(b));
  const out: string[] = [];
  for (const k of ordered) if (!(await isBusy(k))) out.push(k);
  return out;
}

let checking = false;

async function enforce(): Promise<void> {
  if (checking || Date.now() - startedAt < GRACE_MS) return;
  checking = true;
  try {
    const running = runningDaemonKeys();
    // 閉じた印が付いたまま動いているもの（別の道で起きた）は、印を外す（止めている途中のものは除く）
    for (const k of running) if ((parkedAt(k) ?? Infinity) < Date.now() - 120_000) unpark(k);
    let over = running.length - config.unityDaemon.maxDaemons;
    if (over <= 0) {
      if (pending.size > 0) reportLog("unity", "[Daemon] Unity の数が上限に収まったので、閉じる知らせを取り下げます");
      pending.clear();
      return;
    }
    const chosen = (await candidates(running)).slice(0, over);
    // 選ばれなくなったもの（仕事が始まった・残すと言われた）の知らせは取り下げる
    for (const k of [...pending.keys()]) if (!chosen.includes(k)) pending.delete(k);
    const now = Date.now();
    for (const key of chosen) {
      if (over <= 0) break;
      const viewers = viewerCount(key);
      const at = pending.get(key);
      if (viewers > 0 && at === undefined) {
        pending.set(key, now + WARN_MS);
        reportLog(
          "unity",
          `[Daemon] 立てておける Unity の数（${config.unityDaemon.maxDaemons}）を超えたので、${Math.round(WARN_MS / 1000)} 秒後に ${key} の Unity を閉じます（開いている画面に知らせました）`,
        );
        continue;
      }
      if (viewers > 0 && at !== undefined && at > now) continue;
      pending.delete(key);
      reportLog("unity", `[Daemon] 立てておける Unity の数（${config.unityDaemon.maxDaemons}）を超えたので、${key} の Unity を閉じます`);
      // ★止める前に印を付ける。止め終わってから付けると、止めている間に待っていた頼みが、
      //   印の付く前に Unity を起こし直した（tofu で確かめた）
      park(key);
      await runInProject(key, () => stopUnityDaemonSaving("立てておける Unity の数を超えたため")).catch((e) => {
        unpark(key);
        reportLog("unity", `[Daemon] ${key} の Unity を閉じられませんでした: ${e instanceof Error ? e.message : String(e)}`, "warn");
      });
      over -= 1;
    }
  } finally {
    checking = false;
  }
}

/**
 * 今 key を開くと閉じることになる常駐。開いても上限に収まる・key が動いているなら null。
 * 閉じられるものが無い（全部が仕事中など）ときは key: null で返す（上限を超えたまま開く）
 */
export async function closePreview(key: string): Promise<{ max: number; running: number; key: string | null; viewers: number } | null> {
  const running = runningDaemonKeys();
  if (running.includes(key) || running.length < config.unityDaemon.maxDaemons) return null;
  const victim = (await candidates(running, key))[0] ?? null;
  return { max: config.unityDaemon.maxDaemons, running: running.length, key: victim, viewers: victim ? viewerCount(victim) : 0 };
}

/** 作業画面に出す、上限で閉じる知らせ（閉じる予定・閉じた）。無ければ null */
export function limitNotice(key: string): { state: "closing"; at: number } | { state: "closed"; at: number } | null {
  const at = pending.get(key);
  if (at !== undefined) return { state: "closing", at };
  const c = parkedAt(key);
  return c !== undefined ? { state: "closed", at: c } : null;
}

/** 「閉じずに残す」。しばらく候補から外し、ほかの常駐を閉じる */
export function keepOpen(key: string): void {
  pending.delete(key);
  kept.set(key, Date.now() + KEEP_MS);
  reportLog("unity", `[Daemon] ${key} の Unity を閉じずに残します（ほかの Unity を閉じます）`);
}

/** 「もう一度開く」。閉じた印を外し、次の操作で起こせるようにする */
export function dismissClosedNotice(key: string): void {
  unpark(key);
}

export function startDaemonLimit(): void {
  setInterval(() => void enforce(), CHECK_MS).unref();
}
