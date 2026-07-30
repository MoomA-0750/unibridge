import chokidar, { type FSWatcher } from "chokidar";
import path from "path";
import { EventEmitter } from "events";

// ---------------------------------------------------------------------------
// プロジェクトファイル監視モジュール
//
// - 現在のプロジェクトディレクトリを chokidar で監視する
// - 変更イベントを EventEmitter で配信し、SSE エンドポイントが購読する
// - プロジェクト切り替え時は既存の Watcher を閉じて新しく作り直す
// ---------------------------------------------------------------------------

/** 監視対象の拡張子 */
const WATCHED_EXTENSIONS = new Set([
  ".unity", ".prefab", ".asset", ".mat",
  ".cs", ".shader", ".hlsl", ".cginc",
  ".json", ".yaml", ".yml",
  ".fbx", ".png", ".jpg",
]);

export type WatchEvent = {
  type: "add" | "change" | "unlink" | "addDir" | "unlinkDir";
  /** プロジェクトルートからの相対パス（Unix スラッシュ） */
  path: string;
  /** ミリ秒タイムスタンプ */
  timestamp: number;
};

// ---------------------------------------------------------------------------
// シングルトン状態
// ---------------------------------------------------------------------------

let currentWatcher: FSWatcher | null = null;
let currentProjectPath: string | null = null;
export const watchEmitter = new EventEmitter();
watchEmitter.setMaxListeners(100); // SSE 接続数分のリスナーを許可

// ---------------------------------------------------------------------------
// Watcher の起動・停止
// ---------------------------------------------------------------------------

export async function startWatcher(projectPath: string): Promise<void> {
  if (currentProjectPath === projectPath && currentWatcher) return;

  await stopWatcher();

  currentProjectPath = projectPath;

  // chokidarのignoredグロブマッチングはフォワードスラッシュ前提。
  // Windowsではpath.joinがバックスラッシュを返すため、素通しすると
  // パターンが一切マッチせずLibrary/Temp配下もそのまま監視されてしまう
  // （Unity実行中にTemp配下がロックされEBUSYの原因になる。Phase 0で確認済み）
  const toGlob = (...segments: string[]) =>
    path.join(...segments).replace(/\\/g, "/");

  const watcher = chokidar.watch(projectPath, {
    ignored: [
      // Library・Temp はビルド成果物なので無視
      toGlob(projectPath, "Library", "**"),
      toGlob(projectPath, "Temp", "**"),
      toGlob(projectPath, "Logs", "**"),
      toGlob(projectPath, "obj", "**"),
      /(^|[/\\])\../,  // 隠しファイル
    ],
    persistent: true,
    ignoreInitial: true,   // 起動時の既存ファイルは無視（変更のみ通知）
    usePolling: false,
    awaitWriteFinish: {
      stabilityThreshold: 300,
      pollInterval: 100,
    },
  });

  const emit = (type: WatchEvent["type"], filePath: string) => {
    // 監視対象拡張子のみ通知（ディレクトリイベントは拡張子チェックなし）
    const ext = path.extname(filePath).toLowerCase();
    if (
      type !== "addDir" && type !== "unlinkDir" &&
      !WATCHED_EXTENSIONS.has(ext)
    ) {
      return;
    }

    const relative = path.relative(projectPath, filePath).replace(/\\/g, "/");
    const event: WatchEvent = { type, path: relative, timestamp: Date.now() };
    watchEmitter.emit("change", event);
  };

  watcher.on("add",       (p) => emit("add", p));
  watcher.on("change",    (p) => emit("change", p));
  watcher.on("unlink",    (p) => emit("unlink", p));
  watcher.on("addDir",    (p) => emit("addDir", p));
  watcher.on("unlinkDir", (p) => emit("unlinkDir", p));

  watcher.on("error", (err) => {
    console.error("[Watcher] error:", err);
  });

  watcher.on("ready", () => {
    console.log(`[Watcher] watching: ${projectPath}`);
    watchEmitter.emit("ready", { projectPath });
  });

  currentWatcher = watcher;
}

export async function stopWatcher(): Promise<void> {
  if (currentWatcher) {
    await currentWatcher.close();
    currentWatcher = null;
    currentProjectPath = null;
    console.log("[Watcher] stopped");
  }
}

export function getWatchedProject(): string | null {
  return currentProjectPath;
}
