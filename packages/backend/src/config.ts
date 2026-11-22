import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import { activeProjectId } from "./projects/scope.js";
import dotenv from "dotenv";

// ---------------------------------------------------------------------------
// .env をロード（packages/backend/.env が存在すれば読み込む）
// ---------------------------------------------------------------------------
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const _envFile = path.resolve(__dirname, "..", ".env");
dotenv.config({ path: _envFile });

// ---------------------------------------------------------------------------
// 環境変数から設定を読み込む。未設定の場合はデフォルト値を使用。
// ---------------------------------------------------------------------------

/** Windows 絶対パスを安全に解決する（CWD が誤って付与されないようにする） */
function resolveAbsolute(p: string): string {
  if (path.isAbsolute(p)) return path.normalize(p);
  return path.resolve(p);
}

/**
 * `UNITY_EDITOR_PATH` 未設定時の既定値。
 *
 * どのOSでもUnity Hub経由インストールの標準的な位置を指すだけで、バージョンまでは
 * 当てられない。**実際には `.env` で明示するのが前提**で、これは
 * 「設定を忘れた時にそれらしいエラーが出る」ための値。
 *
 * macOSではEditorが `.app` バンドルで、実行ファイルはその中の
 * `Contents/MacOS/Unity`（`Unity.app` を直接指しても起動しない）。
 */
function defaultUnityEditorPath(): string {
  switch (os.platform()) {
    case "win32":
      return "C:\\Program Files\\Unity\\Hub\\Editor\\2022.3.22f1\\Editor\\Unity.exe";
    case "darwin":
      return "/Applications/Unity/Hub/Editor/2022.3.22f1/Unity.app/Contents/MacOS/Unity";
    default:
      return "/usr/bin/unity-editor";
  }
}

/** Chromium 系のブラウザを OS の決まった場所から探す。見つからなければ先頭の候補を返す（起動時に失敗が出る） */
function defaultBrowserExecutable(): string {
  const env = process.env;
  const candidates =
    os.platform() === "win32"
      ? [
          path.join(env.ProgramFiles ?? "C:\\Program Files", "Google\\Chrome\\Application\\chrome.exe"),
          path.join(env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", "Google\\Chrome\\Application\\chrome.exe"),
          path.join(env.LOCALAPPDATA ?? "", "Google\\Chrome\\Application\\chrome.exe"),
          path.join(env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", "Microsoft\\Edge\\Application\\msedge.exe"),
          path.join(env.ProgramFiles ?? "C:\\Program Files", "Microsoft\\Edge\\Application\\msedge.exe"),
        ]
      : os.platform() === "darwin"
        ? [
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            "/Applications/Chromium.app/Contents/MacOS/Chromium",
            "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
          ]
        : ["/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable"];
  return candidates.find((p) => fs.existsSync(p)) ?? candidates[0];
}

// projectsRoot を先に確定させてサムネイルディレクトリのデフォルト値に使う
const _projectsRoot = resolveAbsolute(
  process.env.PROJECTS_ROOT ??
  (process.env.UNITY_PROJECT_PATH
    ? path.dirname(process.env.UNITY_PROJECT_PATH)
    : path.join(os.homedir(), "UnityProjects"))
);

/**
 * unibridge自身の設定・データの置き場。
 *
 * 以前は `PROJECTS_ROOT` 直下に `.unibridge-*` を4つ置いていたが、
 * **リポジトリを並べているだけのディレクトリが散らかる**のと、
 * ディレクトリ構造の違うWindowsでも同じルールにできることから
 * ホーム直下に集約した（2026-08-12にユーザーが決定）。
 * 旧い場所からの移行は `config-migration.ts` が起動時に行う。
 *
 * **Unityプロジェクトの中には置けない**（`.meta`が生えてアセット扱いになる）。
 * この制約は移動後も変わらない。
 */
const _configDir = resolveAbsolute(
  process.env.UNIBRIDGE_CONFIG_DIR ?? path.join(os.homedir(), ".unibridge")
);

const _screenshotBaseDir = resolveAbsolute(
  process.env.SCREENSHOT_DIR ??
  path.join(os.tmpdir(), "unibridge", "screenshots")
);
const madeScreenshotDirs = new Set<string>();

/** そのプロジェクトの Unity の結果の置き場（config.screenshotDir の、要求に依らない版） */
export function screenshotDirFor(projectId: string): string {
  const dir = path.join(_screenshotBaseDir, "projects", projectId);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export const config = {
  /**
   * 設定を読んでいる `.env` の場所。
   * 設定パネルは値を**読み取り専用**で出す（2026-08-12のQ5-a）ので、
   * 「変えたいならここ」と画面から言えるようにパスを持っておく。
   */
  envFile: _envFile,

  /** サーバーがListenするポート */
  port: Number(process.env.PORT ?? 3001),

  /** unibridge自身の設定・データの置き場（既定 `~/.unibridge`） */
  configDir: _configDir,

  /** 選択中のプロジェクト等の状態 */
  stateFile: resolveAbsolute(
    process.env.STATE_FILE ?? path.join(_configDir, "state.json")
  ),

  // VPMレジストリの自前一覧（`vpm-registries.json` / `VPM_REGISTRIES_FILE`）は
  // 廃止した。リポジトリの登録先は vrc-get 側だけで、自前ファイルに書いても
  // パッケージの解決には使われなかった（2026-08-12にユーザーが決定）

  /**
   * ログ集約（`logs/bus.ts`）。
   *
   * **メモリ上のリングバッファだけで、ファイルには残さない**
   * （2026-08-12にユーザーが決定。本家Unityのコンソールと同じく、
   * サーバーを再起動したら消えてよい）。
   * 1行あたり数百バイトなので、2000件でも1MB前後にしかならない。
   */
  logs: {
    maxEntries: Number(process.env.LOG_MAX_ENTRIES ?? 2000),
  },

  /** Redis接続情報 */
  redis: {
    host: process.env.REDIS_HOST ?? "127.0.0.1",
    port: Number(process.env.REDIS_PORT ?? 6379),
    /** 認証のある Redis（既に立ててあるものを使うとき）。無ければ未設定 */
    password: process.env.REDIS_PASSWORD || undefined,
  },

  /** Unity Editor の実行ファイルパス */
  unityEditorPath: resolveAbsolute(
    process.env.UNITY_EDITOR_PATH ?? defaultUnityEditorPath()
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

    /**
     * 同時に立てておける常駐の数（プロジェクトごとに1つ）。超えたら、一番長く使われていないもの
     * （仕事の走っていないもの）を保存して止める。1つで 2〜4GB を使う
     */
    maxDaemons: Math.max(1, Number(process.env.UNITY_MAX_DAEMONS ?? 3)),

    /** 無操作でこの時間が過ぎたら常駐を終了させ、2GBを解放する */
    idleMs: Number(process.env.UNITY_DAEMON_IDLE_MS ?? 10 * 60 * 1000),

    /**
     * GUI常駐でのアイドル上限（L3）。
     *
     * **10分は対話に合っていない。** L3の使い方は「撮る → 絵を見る → 考える →
     * 押す」で、人が絵を見ている時間は普通に10分を超える。超えると窓も
     * `Selection` も消え、次は温起動20秒（冷起動は実績271秒）から。
     * batchの1リクエスト完結とは前提が違うので、別の値を持たせる。
     *
     * それでも**無制限にはしない**。2GBを抱えたUnityが実画面に居座り続ける
     */
    guiIdleMs: Number(process.env.UNITY_DAEMON_GUI_IDLE_MS ?? 60 * 60 * 1000),

    /**
     * 常駐を起動するモード（L3）。**既定は batch のまま**。
     *
     * GUIにすると `EditorWindow` を撮って操作できるようになる代わりに、
     * 壊れ方が変わる。いちばん効くのは `EditorUtility.DisplayDialog` で、
     * batchでは即座に否定側を返すのに（F13）、**GUIでは
     * `EditorApplication.update` ごと止まり、Unityの中からは復旧できない**（F22-9）。
     * だから GUI を選ぶときは下の `freezeMs` の監視が対で要る。
     *
     * 切り替えは常駐単位。リクエストごとに要求する形にすると、モード不一致の
     * たびに再起動（温起動20秒・冷起動は実績271秒）が挟まる
     */
    mode: (process.env.UNITY_DAEMON_MODE ?? "batch") === "gui" ? "gui" : "batch",

    /**
     * GUI常駐で「メインスレッドが止まった」と判定するまでの時間。
     *
     * **`ping` では判定できない。** `/ping` も `/status` も受信スレッドが直接
     * 答えるので（D19）、固まっていても `ok` を返し続ける。逆にドメインリロード中は
     * 待ち受けが畳まれて ping が落ちるが、これは異常ではない。
     * だから `/status` の `lastTickAgoMs`（メインスレッドの鼓動）だけで判定する。
     *
     * **これは「手が空いているのに止まっている」場合の閾値。**
     * リクエストの実行中（`busy`）には適用しない。ポンプは
     * `EditorApplication.update` の中から処理本体を**同期で**呼ぶので、
     * 長い処理の最中は鼓動もろとも止まる＝「固まった」と見分けが付かない。
     * 60秒で殺すと、正常に働いている10分の処理を毎回クラッシュ扱いで潰す。
     * 実行中は下の `busyFreezeMs` を使う
     */
    freezeMs: Number(process.env.UNITY_DAEMON_FREEZE_MS ?? 60 * 1000),

    /**
     * リクエストの実行中に「メインスレッドが止まった」と判定するまでの時間。
     *
     * 実行中は「長い処理」と「`DisplayDialog` で固まった」を鼓動では区別できない。
     * だから**どちらのタイムアウトよりも後ろ**に置く:
     * Unity側が10分（`DaemonRequestTimeoutMs`）、backend側が11分
     * （`requestTimeoutMs`）で諦めるので、それを過ぎてなお鼓動が無いなら
     * 待っている人はもう居ない＝殺してよい。
     *
     * `daemonCurrentMethod` はメインスレッドの `finally` で消えるため、
     * 固まったままだと `busy` は永久に `true` のまま残る（＝この経路が唯一の出口）
     */
    busyFreezeMs: Number(process.env.UNITY_DAEMON_BUSY_FREEZE_MS ?? 12 * 60 * 1000),

    /** 凍結監視の間隔 */
    freezeCheckMs: Number(process.env.UNITY_DAEMON_FREEZE_CHECK_MS ?? 10 * 1000),

    /**
     * GUI常駐で ping が落ちてから「本当に駄目だ」と決めるまでの猶予。
     *
     * **GUIのUnityは自分でスクリプト変更を検知して再コンパイルする。**
     * ドメインリロード中は `beforeAssemblyReload` で待ち受けが畳まれるので
     * ping は接続拒否になるが、これは正常な経過であって死んだのではない。
     * 猶予を置かないと、リロードのたびに常駐を殺して起動し直すことになる
     * （温起動20秒・冷起動は実績271秒）。
     *
     * batchのUnityはスクリプト変更を検知しないのでリロードは起きず、猶予は不要
     */
    reloadGraceMs: Number(process.env.UNITY_DAEMON_RELOAD_GRACE_MS ?? 60 * 1000),

    /**
     * 待ち受けが立つまで待つ時間。
     * 温起動は約20秒だが、冷起動（Libraryの再生成を伴う場合）は271秒かかった
     * 実績があるため長めに取る。
     * **これを過ぎても、Unityのログが伸び続けている間は待つ**（`startupStallMs`）。
     * Libraryの無いプロジェクトの初回は5分を超える（Windowsで実測。読み込みの途中で打ち切っていた）
     */
    startupTimeoutMs: Number(process.env.UNITY_DAEMON_STARTUP_TIMEOUT_MS ?? 5 * 60 * 1000),

    /** `startupTimeoutMs` を過ぎた後、ログが伸びないまま何ミリ秒たったら諦めるか */
    startupStallMs: Number(process.env.UNITY_DAEMON_STARTUP_STALL_MS ?? 2 * 60 * 1000),

    /** ログが伸び続けていても、起動を待つのはここまで */
    startupHardLimitMs: Number(process.env.UNITY_DAEMON_STARTUP_HARD_LIMIT_MS ?? 60 * 60 * 1000),

    /**
     * 1リクエストの上限。
     *
     * **Unity側の上限（UnibridgeTools.cs の DaemonRequestTimeoutMs = 10分）より
     * 必ず長くする。** 以前は逆で、backendが5分で先に諦めていた。すると
     * `runViaDaemon` の catch が「通信に失敗した」と解釈して、**まだ作業中の
     * Unityを SIGKILL してから同じ処理をもう一度投げていた**（D20）。
     *
     * こちらが後から諦めるようにしておけば、詰まった場合でもUnityが自分の
     * タイムアウトで「失敗した」と正しい形のレスポンスを返し、backendは
     * それを結果として扱える。殺すのも再試行するのも要らなくなる
     */
    requestTimeoutMs: Number(process.env.UNITY_DAEMON_REQUEST_TIMEOUT_MS ?? 11 * 60 * 1000),
  },

  /**
   * 全 Unity プロジェクトを置く親ディレクトリ。
   * UNITY_PROJECT_PATH が指定されている場合はその親を使う（後方互換）。
   */
  projectsRoot: _projectsRoot,

  /** プロジェクトごとのサムネイル画像を保存するディレクトリ（中は `<id>.png`） */
  thumbnailsDir: resolveAbsolute(
    process.env.THUMBNAIL_DIR ?? path.join(_configDir, "thumbnails")
  ),

  /**
   * 操作履歴（書き込むジョブの前に対象ファイルを控える）の置き場所。中は `<id>/`。
   *
   * **Unityプロジェクトの中には絶対に置かない**（`.meta` が生えてUnityが
   * アセットとして取り込む事故になる）。
   */
  historyDir: resolveAbsolute(
    process.env.HISTORY_DIR ?? path.join(_configDir, "history")
  ),

  /**
   * プロジェクトごとに残す履歴の件数。超えた分は古いものから控えのファイルごと消す。
   * 1操作あたりの控えは実測で最大160.7KB（Plum.prefab）なので、200件でも32MB程度。
   */
  historyMaxEntries: Number(process.env.HISTORY_MAX_ENTRIES ?? 200),

  /**
   * 画面の中のブラウザ（browser/session.ts）。ログインしたままの状態（Cookie など）と、
   * 落としたファイルを置く。ふつうのブラウザのプロファイルと同じで、パスワードは持たない
   */
  browserDir: resolveAbsolute(
    process.env.BROWSER_DIR ?? path.join(_configDir, "browser")
  ),

  /** 画面の中のブラウザに使う Chromium（Chrome・Edge も可）。指定が無ければ OS の決まった場所から探す */
  browserExecutable: process.env.BROWSER_EXECUTABLE ?? defaultBrowserExecutable(),

  /**
   * アップロード用の写し（projects/mirror.ts）。アップロードはプロジェクトの写しで別の Unity を立てて
   * 走らせ、その間も元のプロジェクトの Unity で編集を続けられるようにする。写しは 1 プロジェクトにつき
   * Library を含めて数 GB
   */
  uploadMirror: {
    enabled: (process.env.UNIBRIDGE_UPLOAD_MIRROR ?? "true") !== "false",
    dir: resolveAbsolute(process.env.UNIBRIDGE_MIRRORS_DIR ?? path.join(_configDir, "mirrors")),
  },

  /** Unity の結果（スクリーンショット・ダンプ）の置き場の親。プロジェクトごとにこの下を分ける */
  screenshotBaseDir: _screenshotBaseDir,

  /**
   * Unity の結果（スクリーンショット・Hierarchy などのダンプ・常駐の状態）の置き場。
   * ★要求のプロジェクトごとに分ける（`<親>/projects/<id>`）。1つの置き場を共有していたので、
   *   別のプロジェクトを同時に開くと、互いの Hierarchy を読んでしまう
   */
  get screenshotDir(): string {
    const id = activeProjectId();
    if (!id) return _screenshotBaseDir;
    const dir = path.join(_screenshotBaseDir, "projects", id);
    if (!madeScreenshotDirs.has(dir)) {
      fs.mkdirSync(dir, { recursive: true });
      madeScreenshotDirs.add(dir);
    }
    return dir;
  },

  /** アップロード中のチャンクを溜める一時ディレクトリ（完了時に最終配置先へrenameする） */
  uploadsTempDir: resolveAbsolute(
    process.env.UPLOADS_TEMP_DIR ??
    path.join(os.tmpdir(), "unibridge", "uploads")
  ),

  /**
   * VRChatアバターのアップロード（unity/upload.ts）。
   *
   * タスク1の実測（gco実機）: prepare 33秒 / execute はプロセス全体197.7秒
   * （正味118秒 = 採番0.9 + 同意0.5 + ビルド69.5 + アップロード46.9）。
   * 実アバターやQuest（Androidへ切り替えるとアセットが全再インポートされる）は
   * これより大幅に長くなりうるので、上限は余裕を持たせてある。
   */
  upload: {
    /** prepare（読み取りだけ・batchmode）を強制終了するまでの時間 */
    prepareTimeoutMs: Number(process.env.UPLOAD_PREPARE_TIMEOUT_MS ?? 10 * 60 * 1000),
    /** 下調べを元のプロジェクトの常駐で走らせる（できなければ写しの Unity）。UNIBRIDGE_PREPARE_IN_DAEMON=false で止める */
    prepareInDaemon: process.env.UNIBRIDGE_PREPARE_IN_DAEMON !== "false",

    /**
     * 送り先が2つ以上の上書きで、送り先ごとの写しで並べてビルドする（送信は1件ずつ）。
     * 既定は切る（試して決めるまで）。UNIBRIDGE_UPLOAD_PARALLEL=true で入れる
     */
    parallel: (process.env.UNIBRIDGE_UPLOAD_PARALLEL ?? "false") === "true",

    /** execute（ビルド＋アップロード・GUIモード）を強制終了するまでの時間 */
    executeTimeoutMs: Number(process.env.UPLOAD_EXECUTE_TIMEOUT_MS ?? 30 * 60 * 1000),

    /** 残骸レコードの削除（DeleteAvatarRecord）。実測2.2秒 */
    deleteRecordTimeoutMs: Number(process.env.UPLOAD_DELETE_RECORD_TIMEOUT_MS ?? 5 * 60 * 1000),

    /**
     * Unity側の自前タイムアウト（-uploadTimeout）を、backendがkillする時刻より
     * どれだけ手前に置くか。
     *
     * Unityが自分で気づいて終われば、採番したレコードの後始末が結果JSONの
     * orphanRecordId として返ってくる。backendのkillが先に来るとその情報が
     * 失われる（ログから拾い直す羽目になる）ので、Unityに先に諦めさせる。
     */
    unityTimeoutMarginMs: Number(process.env.UPLOAD_UNITY_TIMEOUT_MARGIN_MS ?? 2 * 60 * 1000),
  },

  /** Gitea サーバーのベース URL */
  giteaBaseUrl: process.env.GITEA_BASE_URL ?? "http://localhost:3000",

  /** Gitea アクセストークン */
  giteaToken: process.env.GITEA_TOKEN ?? "",
} as const;

// 起動時ログ
console.log("[Config] UNITY_EDITOR_PATH:", config.unityEditorPath);
console.log("[Config] PROJECTS_ROOT    :", config.projectsRoot);
console.log("[Config] CONFIG_DIR       :", config.configDir);
console.log("[Config] BROWSER          :", config.browserExecutable);
console.log("[Config] THUMBNAIL_DIR    :", config.thumbnailsDir);
console.log("[Config] SCREENSHOT_DIR   :", config.screenshotDir);
console.log("[Config] HISTORY_DIR      :", config.historyDir);
