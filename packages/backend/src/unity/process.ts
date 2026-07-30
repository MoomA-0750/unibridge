import { spawn, type ChildProcess } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { config } from "../config.js";
import { requireCurrentProjectPath } from "../projects/manager.js";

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
// ---------------------------------------------------------------------------

let runningProcess: ChildProcess | null = null;

export type UnityJobOptions = {
  /** -executeMethod に渡すメソッド名 */
  executeMethod: string;
  /** 追加の引数（カスタムパラメータ用） */
  extraArgs?: string[];
};

/**
 * Unity Editor をバッチモードで起動し、指定のメソッドを実行する。
 */
export async function runUnityJob(
  options: UnityJobOptions,
  onLog?: (line: string) => void
): Promise<void> {
  if (runningProcess) {
    throw new Error("Unity process is already running");
  }

  // 現在のプロジェクトを取得（未選択なら例外）
  const projectPath = requireCurrentProjectPath();

  // スクリーンショット出力先を確保
  fs.mkdirSync(config.screenshotDir, { recursive: true });

  const args = [
    "-batchmode",
    "-force-vulkan",
    "-projectPath",
    projectPath,
    "-executeMethod",
    options.executeMethod,
    "-logFile",
    path.join(config.screenshotDir, "unity.log"),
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

      reject(new Error(`Unity exited with code ${code}`));
    });

    proc.on("error", (err) => {
      runningProcess = null;
      reject(err);
    });
  });
}

/** 現在 Unity プロセスが動いているか */
export function isUnityRunning(): boolean {
  return runningProcess !== null;
}

/** 実行中の Unity プロセスを強制終了 */
export function killUnity(): void {
  if (runningProcess) {
    runningProcess.kill("SIGTERM");
    runningProcess = null;
  }
}
