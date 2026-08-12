import chokidar, { type FSWatcher } from "chokidar";
import path from "path";
import { EventEmitter } from "events";
import { reportLog } from "../logs/bus.js";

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

  // chokidar v4は`ignored`の文字列パターンをグロブとしてではなく
  // 「完全一致」でしか見ない（v3までのanymatch/picomatchベースのグロブ対応が
  // v4で削除された）。そのため`"<root>/Temp/**"`のような文字列を渡しても
  // 実際のファイルパスとは絶対に一致せず、無視されるはずのTemp配下が
  // そのまま監視対象になってしまう（Unity実行中にロックされEBUSYの原因。
  // 「バックスラッシュのせい」という誤診断でフォワードスラッシュに直しただけの
  // 対応では直らないことを実機で確認した。関数マッチャーで判定する）
  const ignoredTopLevelDirs = new Set(["Library", "Temp", "Logs", "obj"]);
  const isInIgnoredDir = (testPath: string): boolean => {
    const rel = path.relative(projectPath, testPath).replace(/\\/g, "/");
    const firstSegment = rel.split("/")[0];
    return ignoredTopLevelDirs.has(firstSegment);
  };

  const watcher = chokidar.watch(projectPath, {
    ignored: [
      // Library・Temp はビルド成果物なので無視
      isInIgnoredDir,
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
    // Unity実行中、Temp配下のロックファイル（UnityLockfile・FSTimeGet-*等）に対する
    // 監視開始が稀にEBUSY/EPERMで失敗することがある。`ignored`で無視対象にしている
    // ディレクトリ配下でのこの種のエラーは無害（実際にUnityジョブの成否には影響しない
    // ことを実機で確認済み）なので、ログを汚さないよう黙らせる。無視対象外での
    // エラーは引き続き出力する
    const errPath = (err as NodeJS.ErrnoException & { path?: string }).path;
    if (errPath && isInIgnoredDir(errPath)) return;
    reportLog("project", `[Watcher] error: ${err}`, "error");
  });

  watcher.on("ready", () => {
    reportLog("project", `[Watcher] watching: ${projectPath}`);
    watchEmitter.emit("ready", { projectPath });
  });

  currentWatcher = watcher;
}

export async function stopWatcher(): Promise<void> {
  if (currentWatcher) {
    await currentWatcher.close();
    currentWatcher = null;
    currentProjectPath = null;
    reportLog("project", "[Watcher] stopped");
  }
}

export function getWatchedProject(): string | null {
  return currentProjectPath;
}
