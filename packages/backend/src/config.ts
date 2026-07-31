import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import dotenv from "dotenv";

// ---------------------------------------------------------------------------
// .env をロード（packages/backend/.env が存在すれば読み込む）
// ---------------------------------------------------------------------------
const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "..", ".env") });

// ---------------------------------------------------------------------------
// 環境変数から設定を読み込む。未設定の場合はデフォルト値を使用。
// ---------------------------------------------------------------------------

/** Windows 絶対パスを安全に解決する（CWD が誤って付与されないようにする） */
function resolveAbsolute(p: string): string {
  if (path.isAbsolute(p)) return path.normalize(p);
  return path.resolve(p);
}

// projectsRoot を先に確定させてサムネイルディレクトリのデフォルト値に使う
const _projectsRoot = resolveAbsolute(
  process.env.PROJECTS_ROOT ??
  (process.env.UNITY_PROJECT_PATH
    ? path.dirname(process.env.UNITY_PROJECT_PATH)
    : path.join(os.homedir(), "UnityProjects"))
);

export const config = {
  /** サーバーがListenするポート */
  port: Number(process.env.PORT ?? 3001),

  /** Redis接続情報 */
  redis: {
    host: process.env.REDIS_HOST ?? "127.0.0.1",
    port: Number(process.env.REDIS_PORT ?? 6379),
  },

  /** Unity Editor の実行ファイルパス */
  unityEditorPath: resolveAbsolute(
    process.env.UNITY_EDITOR_PATH ??
    (os.platform() === "win32"
      ? "C:\\Program Files\\Unity\\Hub\\Editor\\2022.3.22f1\\Editor\\Unity.exe"
      : "/usr/bin/unity-editor")
  ),

  /**
   * 常駐Unity（unity/daemon.ts）の設定。
   *
   * 毎回起動する方式では1操作あたり約25秒かかり、その100%が起動と終了の
   * オーバーヘッドだった（実処理は0.000秒）。常駐させると0.32秒になる代わりに
   * RSS 2.0GBを占有し続けるため、アイドル時に落とす折衷にしている。
   */
  unityDaemon: {
    /** false にすると全操作が従来の「毎回起動」方式に戻る（退避経路） */
    enabled: (process.env.UNITY_DAEMON_ENABLED ?? "true") !== "false",

    /** 無操作でこの時間が過ぎたら常駐を終了させ、2GBを解放する */
    idleMs: Number(process.env.UNITY_DAEMON_IDLE_MS ?? 10 * 60 * 1000),

    /**
     * 待ち受けが立つまで待つ上限。
     * 温起動は約20秒だが、冷起動（Libraryの再生成を伴う場合）は271秒かかった
     * 実績があるため長めに取る
     */
    startupTimeoutMs: Number(process.env.UNITY_DAEMON_STARTUP_TIMEOUT_MS ?? 5 * 60 * 1000),

    /** 1リクエストの上限 */
    requestTimeoutMs: Number(process.env.UNITY_DAEMON_REQUEST_TIMEOUT_MS ?? 5 * 60 * 1000),
  },

  /**
   * 全 Unity プロジェクトを置く親ディレクトリ。
   * UNITY_PROJECT_PATH が指定されている場合はその親を使う（後方互換）。
   */
  projectsRoot: _projectsRoot,

  /** プロジェクトごとのサムネイル画像を保存するディレクトリ */
  thumbnailsDir: resolveAbsolute(
    process.env.THUMBNAIL_DIR ?? path.join(_projectsRoot, ".unibridge-thumbnails")
  ),

  /** スクリーンショットの出力先ディレクトリ */
  screenshotDir: resolveAbsolute(
    process.env.SCREENSHOT_DIR ??
    path.join(os.tmpdir(), "unibridge", "screenshots")
  ),

  /** アップロード中のチャンクを溜める一時ディレクトリ（完了時に最終配置先へrenameする） */
  uploadsTempDir: resolveAbsolute(
    process.env.UPLOADS_TEMP_DIR ??
    path.join(os.tmpdir(), "unibridge", "uploads")
  ),

  /** Gitea サーバーのベース URL */
  giteaBaseUrl: process.env.GITEA_BASE_URL ?? "http://localhost:3000",

  /** Gitea アクセストークン */
  giteaToken: process.env.GITEA_TOKEN ?? "",
} as const;

// 起動時ログ
console.log("[Config] UNITY_EDITOR_PATH:", config.unityEditorPath);
console.log("[Config] PROJECTS_ROOT    :", config.projectsRoot);
console.log("[Config] THUMBNAIL_DIR    :", config.thumbnailsDir);
console.log("[Config] SCREENSHOT_DIR   :", config.screenshotDir);
