import { spawn, type ChildProcess } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { config } from "../config.js";
import { requireCurrentProjectPath } from "../projects/manager.js";
import { extractUnityLogExcerpt } from "./log.js";
import { isDaemonRunning, runViaDaemon, stopUnityDaemon } from "./daemon.js";

// 従来ここに定義していたが、常駐の起動失敗時にも使うため log.ts へ移した。
// 既存の import 経路を壊さないよう再エクスポートする
export { extractUnityLogExcerpt } from "./log.js";
export { stopUnityDaemon } from "./daemon.js";

// ---------------------------------------------------------------------------
// Unity の終了コードのうち「実質成功」とみなすもの
// 1073741845 (0x40000015) は Unity がスレッド強制終了時に返す OS 例外コードで、
// スクリーンショットの保存など処理自体は完了している場合がある。
// ログに "Screenshot saved" が残っていれば成功と扱う。
// ---------------------------------------------------------------------------
const TOLERATED_EXIT_CODES = new Set([
  1073741845, // 0x40000015 — スレッド abort による擬似エラー
]);

// ---------------------------------------------------------------------------
// Unity プロセス管理
//
// 通常の操作は常駐Unity（unity/daemon.ts）へHTTPで投げる。25秒の実処理は
// 0.000秒で、残り全部が起動と終了のオーバーヘッドだったため
// （dev/done/phase3-unity-latency-spike/）。
//
// 「毎回起動する」従来の方式も残してある。AssetDatabase.Refresh() を伴う
// インポート処理はドメインリロードを起こし、常駐の待ち受けと処理中の
// リクエストを飛ばしてしまうため。
// ---------------------------------------------------------------------------

let runningProcess: ChildProcess | null = null;

export type UnityJobOptions = {
  /** 実行するメソッド名（例: "UnibridgeTools.DumpHierarchy"） */
  executeMethod: string;
  /** 追加の引数（["-scenePath", "Assets/x.unity"] の形式） */
  extraArgs?: string[];
  /**
   * true の場合、常駐を使わず毎回Unityを起動し直す。
   *
   * AssetDatabase.Refresh() を呼ぶ処理（FBX・unitypackageのインポート）向け。
   * ドメインリロードで常駐の待ち受けが飛ぶうえ、インポート後のプロジェクト状態を
   * 常駐が知らないままになるため、素直に起動し直す方が確実。
   */
  requiresFreshDomain?: boolean;
};

/**
 * Unity で処理を1つ実行する。
 * 常駐へ投げるか、毎回起動するかは options.requiresFreshDomain で決まる。
 */
export async function runUnityJob(
  options: UnityJobOptions,
  onLog?: (line: string) => void
): Promise<void> {
  const projectPath = requireCurrentProjectPath();

  if (config.unityDaemon.enabled && !options.requiresFreshDomain) {
    await runViaDaemon(
      { method: options.executeMethod, args: options.extraArgs ?? [] },
      projectPath,
      onLog
    );
    return;
  }

  // 同一プロジェクトでUnityを2つ起動することはできない（ロックファイル）。
  // 起動し直す方式を使う前に常駐を落とす
  await stopUnityDaemon("Unityを起動し直す処理を実行するため");
  await runUnitySpawn(options, projectPath, onLog);
}

/**
 * Unity Editor をバッチモードで起動し、指定のメソッドを実行して終了させる（従来方式）。
 */
async function runUnitySpawn(
  options: UnityJobOptions,
  projectPath: string,
  onLog?: (line: string) => void
): Promise<void> {
  if (runningProcess) {
    throw new Error("Unity process is already running");
  }

  // スクリーンショット出力先を確保
  fs.mkdirSync(config.screenshotDir, { recursive: true });

  const unityLogPath = path.join(config.screenshotDir, "unity.log");

  const args = [
    "-batchmode",
    "-force-vulkan",
    "-projectPath",
    projectPath,
    "-executeMethod",
    options.executeMethod,
    "-logFile",
    unityLogPath,
    ...(options.extraArgs ?? []),
    "-quit",
  ];

  // Linux のみ Xvfb でラップ（Windows は不要）。
  // -a (--auto-servernum) 無しだとディスプレイ番号99固定になり、前回起動が
  // 異常終了してロックが残っていた場合などに「Server is already active for
  // display 99」で起動自体が失敗する。空いている番号を自動選択させる
  const [cmd, cmdArgs] =
    os.platform() === "linux"
      ? ["xvfb-run", ["-a", config.unityEditorPath, ...args]]
      : [config.unityEditorPath, args];

  onLog?.(`[Unity] spawn: ${cmd} ${cmdArgs.join(" ")}`);

  // Unity 子プロセスに UNIBRIDGE_SCREENSHOT_DIR を渡す。
  // C# 側は Environment.GetEnvironmentVariable("UNIBRIDGE_SCREENSHOT_DIR") で参照する。
  const childEnv = {
    ...process.env,
    UNIBRIDGE_SCREENSHOT_DIR: config.screenshotDir,
  };

  // ログを蓄積して「成功相当」の判定に使う
  const logLines: string[] = [];

  return new Promise((resolve, reject) => {
    const proc = spawn(cmd, cmdArgs, { stdio: "pipe", env: childEnv });
    runningProcess = proc;

    const handleLine = (chunk: Buffer) => {
      for (const line of chunk.toString().split(/\r?\n/)) {
        const trimmed = line.trim();
        if (trimmed) {
          logLines.push(trimmed);
          onLog?.(trimmed);
        }
      }
    };

    proc.stdout?.on("data", handleLine);
    proc.stderr?.on("data", handleLine);

    proc.on("close", (code) => {
      runningProcess = null;

      if (code === 0) {
        resolve();
        return;
      }

      // 擬似エラーコード: ログに成功マーカーがあれば成功扱い
      if (code !== null && TOLERATED_EXIT_CODES.has(code)) {
        const hasSuccessMarker = logLines.some(
          (l) => l.includes("Screenshot saved") ||
                 l.includes("imported") ||
                 l.includes("saved")
        );
        if (hasSuccessMarker) {
          onLog?.(`[Unity] exit code ${code} (tolerated) — 処理は完了しています`);
          resolve();
          return;
        }
      }

      // 失敗した場合は Unity のログから原因を抜き出してユーザーに見せる。
      // onLog 経由でジョブのログに載せると SSE / GET /api/jobs/:id にも出る
      const excerpt = extractUnityLogExcerpt(unityLogPath);
      for (const line of excerpt.lines) onLog?.(line);

      reject(
        new Error(
          excerpt.summary
            ? `Unity exited with code ${code}: ${excerpt.summary}`
            : `Unity exited with code ${code} (詳細は上のUnityログ抜粋を参照)`
        )
      );
    });

    proc.on("error", (err) => {
      runningProcess = null;
      reject(err);
    });
  });
}

/** 現在 Unity プロセスが動いているか（常駐・使い捨てのどちらも含む） */
export function isUnityRunning(): boolean {
  return runningProcess !== null || isDaemonRunning();
}

/** 実行中の Unity を終了させる */
export async function killUnity(): Promise<void> {
  if (runningProcess) {
    runningProcess.kill("SIGTERM");
    runningProcess = null;
  }
  await stopUnityDaemon("停止を要求されたため");
}
