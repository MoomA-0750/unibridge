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

// ---------------------------------------------------------------------------
// Unity のログファイルから失敗原因を抜き出す
//
// Unity は -logFile に出力するため、stdout/stderr を拾っているだけでは
// 「exit code 1」しか分からず、原因（例外メッセージ等）がAPIに出てこなかった。
// リモートから使うのが本製品の目的なので、原因究明のたびにサーバーの
// unity.log を直接見に行くのでは意味がない。
// ---------------------------------------------------------------------------

/** ログ中で「原因」とみなす行のパターン */
const ERROR_PATTERNS = [
  /\[UnibridgeTools\].*(failed|not specified|パースに失敗)/i,
  /^\s*\w*(Exception|Error):/,
  /error CS\d+/,
  /Unhandled Exception/i,
];

/**
 * Unityは終了時に必ずアロケータの統計を大量に吐く。末尾を見せる際に
 * これが埋め尽くすと何の役にも立たないので落とす
 */
const NOISE_PATTERNS = [
  /^\s*\[ALLOC_/,
  /^\s*(Peak|Requested|Used|Large) /,
  /^##utp:/,
  /^\s*Overflow /,
];

const MAX_ERROR_LINES = 15;
const MAX_TAIL_LINES = 20;

type UnityLogExcerpt = {
  /** 原因として最も確からしい1行（Errorメッセージに載せる） */
  summary: string | null;
  /** ユーザーに提示する抜粋行 */
  lines: string[];
};

/**
 * Unityのログから、エラーらしき行と末尾の文脈を抜き出す。
 * ログが巨大（数万行）になるため全部は返さない。
 */
export function extractUnityLogExcerpt(logPath: string): UnityLogExcerpt {
  let raw: string;
  try {
    raw = fs.readFileSync(logPath, "utf-8");
  } catch {
    return { summary: null, lines: [`(Unityのログを読めませんでした: ${logPath})`] };
  }

  const all = raw.split(/\r?\n/);
  const errors = all.filter((l) => ERROR_PATTERNS.some((re) => re.test(l)));

  const lines: string[] = [];

  if (errors.length > 0) {
    lines.push("--- Unityログ中のエラー ---");
    lines.push(...errors.slice(0, MAX_ERROR_LINES));
    if (errors.length > MAX_ERROR_LINES) {
      lines.push(`(ほか${errors.length - MAX_ERROR_LINES}件のエラー行は省略)`);
    }
  } else {
    // エラーらしき行を拾えなかった場合のみ末尾を出す。
    // エラーが取れているのに末尾も足すと、Unityの終了時統計で埋まって読みにくい
    const tail = all
      .filter((l) => l.trim() && !NOISE_PATTERNS.some((re) => re.test(l)))
      .slice(-MAX_TAIL_LINES);
    lines.push("--- Unityログ中にエラー行が見つかりませんでした。末尾を表示します ---");
    lines.push(...tail);
  }

  lines.push(`(全文: ${logPath})`);

  return { summary: errors.length > 0 ? errors[0].trim() : null, lines };
}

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
