import fs from "node:fs";
import path from "node:path";
import { config } from "../config.js";
import { peekQueue } from "../jobs/queue.js";
import { reportLog } from "../logs/bus.js";
import { isValidProjectId, runInProject } from "../projects/scope.js";
import { createDaemonKeys, daemonLastUsed, peekDaemonRunning, stopUnityDaemonSaving } from "./daemon.js";

// ---------------------------------------------------------------------------
// 常駐を立てる数の上限（config.unityDaemon.maxDaemons）。
//
// 常駐はプロジェクトごとに立つ（別のタブ・端末で別のプロジェクトを開ける）。1つで 2〜4GB を使うので、
// 上限を超えたら、一番長く使われていない常駐（仕事が走っていないもの）を、未保存のシーンを保存してから
// 止める。止めたプロジェクトは、次に使ったときにまた起きる
// ---------------------------------------------------------------------------

const CHECK_MS = 15_000;
/**
 * backend が起動してからこの間は止めない。★起動し直した直後は、どの常駐も「使った時刻」が無く、
 * 画面が様子を聞き直す前に見張ると、本人が使っている常駐を止めかねない
 */
const GRACE_MS = 60_000;
const startedAt = Date.now();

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
let checking = false;

async function enforce(): Promise<void> {
  if (checking || Date.now() - startedAt < GRACE_MS) return;
  checking = true;
  try {
    // 触れていない常駐（backend の起動し直しの前から動いているもの）も、引き継ぐ記録から数える
    const keys = new Set([...createDaemonKeys(), ...persistedDaemonKeys()]);
    const running = [...keys].filter((k) => peekDaemonRunning(k));
    let over = running.length - config.unityDaemon.maxDaemons;
    if (over <= 0) return;
    const byOldest = [...running].sort((a, b) => daemonLastUsed(a) - daemonLastUsed(b));
    for (const key of byOldest) {
      if (over <= 0) break;
      const q = peekQueue(key);
      const busy = q ? (await q.getActiveCount().catch(() => 1)) > 0 : false;
      if (busy) continue;
      reportLog("unity", `[Daemon] 立てておける Unity の数（${config.unityDaemon.maxDaemons}）を超えたので、${key} の Unity を止めます`);
      await runInProject(key, () => stopUnityDaemonSaving("立てておける Unity の数を超えたため")).catch((e) =>
        reportLog("unity", `[Daemon] ${key} の Unity を止められませんでした: ${e instanceof Error ? e.message : String(e)}`, "warn"),
      );
      over -= 1;
    }
  } finally {
    checking = false;
  }
}

export function startDaemonLimit(): void {
  setInterval(() => void enforce(), CHECK_MS).unref();
}
