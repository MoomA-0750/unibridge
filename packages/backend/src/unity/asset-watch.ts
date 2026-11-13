import fs from "fs";
import path from "path";
import { reportLog } from "../logs/bus.js";
import { jobEvents } from "../jobs/worker.js";
import { projectPathFor } from "../projects/manager.js";
import { isMirrorKey, runInProject } from "../projects/scope.js";
import { createDaemonKeys, peekDaemonRunning } from "./daemon.js";
import { runUnityJob } from "./process.js";

// ---------------------------------------------------------------------------
// 外で書き換えたファイルを Unity に読み込ませる（ふつうの Unity で窓を前に戻したときの読み込みの代わり）。
//
// ★常駐（窓の無い Unity）は、外で描き直したテクスチャ・外で書いたマテリアルを、Unity を起こし直すまで
//   読み込まなかった（2026-11-13、本人の指摘）。初めは Unity の中（Mono の FileSystemWatcher）で見張ったが、
//   知らせが 17〜25 秒遅れて来た。Node の fs.watch（Windows の ReadDirectoryChangesW）で見張り、書き換えが
//   落ち着いたら（0.8 秒）Unity に AssetDatabase.Refresh させる。
//   - 常駐が動いているプロジェクトだけを見る（止まっていれば、次に起きたとき Unity が自分で読み込む）
//   - .meta・スクリプト（コンパイルとドメインの読み直しが要る。保存の口が常駐を起こし直す）は見ない
//   - Unity が仕事で自分で書く種類（シーン・Prefab・マテリアルなど）は、仕事が終わった直後（1.5 秒）なら
//     Unity 自身の保存とみなして読み込まない。絵・モデル・音は、Unity が書かないので、いつでも読み込む
//   - 読み込んで何か取り込んだときだけ、Unity は Scene の配信を描き直させ、NDMF のプレビューを作り直す
// ---------------------------------------------------------------------------

const IGNORED = new Set([".meta", ".cs", ".asmdef", ".asmref", ".dll", ".rsp", ".tmp"]);
/** Unity が仕事の中で自分で書く種類 */
const UNITY_WRITES = new Set([
  ".unity", ".prefab", ".asset", ".anim", ".controller", ".overridecontroller", ".mask", ".mat",
  ".playable", ".lighting", ".physicmaterial", ".signal", ".renderTexture".toLowerCase(),
]);
const SETTLE_MS = 800;
const AFTER_JOB_MS = 1500;
const SCAN_MS = 5000;

type Watch = { watcher: fs.FSWatcher; timer: NodeJS.Timeout | null };
const watches = new Map<string, Watch>();
let lastJobSettledAt = 0;

function onChange(projectId: string, file: string | null): void {
  if (!file) return;
  const ext = path.extname(file).toLowerCase();
  if (!ext || IGNORED.has(ext) || file.includes("~")) return;
  if (UNITY_WRITES.has(ext) && Date.now() - lastJobSettledAt < AFTER_JOB_MS) return;
  const w = watches.get(projectId);
  if (!w) return;
  if (w.timer) clearTimeout(w.timer);
  w.timer = setTimeout(() => {
    w.timer = null;
    void refresh(projectId);
  }, SETTLE_MS);
}

async function refresh(projectId: string): Promise<void> {
  if (!peekDaemonRunning(projectId)) return;
  try {
    await runInProject(projectId, () => runUnityJob({ executeMethod: "UnibridgeTools.RefreshAssets" }, () => {}));
  } catch (e) {
    reportLog("system", `[AssetWatch] ${projectId}: could not refresh after outside changes: ${e instanceof Error ? e.message : String(e)}`, "warn");
  }
}

function sync(): void {
  const live = new Set<string>();
  for (const key of createDaemonKeys()) {
    if (isMirrorKey(key)) continue;
    let running = false;
    try {
      running = peekDaemonRunning(key);
    } catch {
      running = false;
    }
    if (!running) continue;
    live.add(key);
    if (watches.has(key)) continue;
    const assets = path.join(projectPathFor(key), "Assets");
    if (!fs.existsSync(assets)) continue;
    try {
      const watcher = fs.watch(assets, { recursive: true }, (_event, name) => onChange(key, name ? String(name) : null));
      watcher.on("error", () => {
        watcher.close();
        watches.delete(key);
      });
      watches.set(key, { watcher, timer: null });
    } catch (e) {
      // recursive の見張りが使えない（Linux の古い Node など）。外の変化は Unity を起こし直したときに読む
      reportLog("system", `[AssetWatch] cannot watch ${assets}: ${e instanceof Error ? e.message : String(e)}`, "warn");
      live.delete(key);
    }
  }
  for (const [key, w] of watches) {
    if (live.has(key)) continue;
    if (w.timer) clearTimeout(w.timer);
    w.watcher.close();
    watches.delete(key);
  }
}

export function startAssetWatch(): void {
  jobEvents.on("settled", () => {
    lastJobSettledAt = Date.now();
  });
  setInterval(sync, SCAN_MS).unref();
  sync();
}
