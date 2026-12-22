import { perfRecord } from "../perf/trace.js";
import { execFile, execFileSync, spawn } from "child_process";
import { promisify } from "node:util";
import { cacheServerArgs } from "./cache-server.js";
import crypto from "crypto";
import { CodedError } from "../api-errors.js";
import fs from "fs";
import http from "http";
import net from "net";
import os from "os";
import path from "path";
import { config } from "../config.js";
import { wrapForHiddenDesktop } from "./windows-hidden.js";
import { watchLinuxStartupDialogs } from "./linux-dialogs.js";
import { watchAdbHang } from "./adb-hang.js";
import { pushLog, reportLog, type OnLog } from "../logs/bus.js";
import { snapshotBeforeGuiLaunch } from "./gui-writes.js";
import { EDITOR_SCRIPTS, destPath, editorScriptWrites } from "../projects/editor-scripts.js";
import { graphicsApiArg } from "./graphics.js";
import { getCurrentProject } from "../projects/manager.js";
import { detectUnityLicenseFailure, extractUnityLogExcerpt } from "./log.js";
import { unityCodedError } from "./coded-error.js";
import { enqueueWithModal } from "./modal-queue.js";
import { activeProjectId, runInProject } from "../projects/scope.js";
import { parkedAt } from "./limit-parked.js";
import { mustKeepAlive } from "./keep-alive.js";

// ---------------------------------------------------------------------------
// 常駐Unityのライフサイクル管理
//
// 従来は操作のたびに Unity -batchmode ... -quit を起動していたが、25秒の
// 100%が起動(17〜21秒)と終了(約6秒)のオーバーヘッドで実処理は0.000秒だった
// （dev/done/phase3-unity-latency-spike/ の実測）。Unityを起動したままにして
// HTTPで指示を投げることで、この25秒を毎回払わずに済む（実測0.32秒）。
//
// 代わりに必要になるのがこのライフサイクル管理:
//   - 遅延起動（最初の1回だけ起動時間を払う）
//   - アイドル終了（常駐はRSS 2.0GBを占有するため）
//   - 死活監視と再起動
//   - プロジェクト切替・スクリプト更新の検知
//   - backend再起動をまたいだ引き継ぎ
// ---------------------------------------------------------------------------

/** Unity側のレスポンス（UnibridgeTools.cs の DaemonResponse と対応） */
type DaemonRunResponse = {
  ok: boolean;
  exitCode: number;
  elapsedMs: number;
  logs?: string[];
};

type DaemonState = {
  /** 待ち受けポート */
  port: number;
  /**
   * Unity本体のプロセスID（常駐が /ping で自分から名乗る）。
   *
   * spawnで得られるpidはLinuxでは xvfb-run のもので、しかもUnityは自前で
   * setsid() するため、こちらのプロセスグループをkillしてもUnity本体には届かない
   * （実機で確認: 無応答の常駐を強制終了できず、次の起動がロックで失敗した）。
   * 死活監視も強制終了もこのpidを使う
   */
  unityPid: number;
  /** spawnで起動したプロセス（Linuxでは xvfb-run）。Xvfbの後始末のために併せて落とす */
  launcherPid: number;
  /** 起動時のプロジェクトパス。切り替わったら起動し直す */
  projectPath: string;
  /** 配置済みUnity側スクリプトのスタンプ。変わったら起動し直す */
  toolsStamp: string;
  /**
   * この常駐がどちらのモードで起動したか（D22）。
   *
   * batchmode と GUI では**同じメソッドでも振る舞いが違う**。実測でも、
   * batchmode では `DisplayDialog` が即座に否定側を返し（F13）、
   * `delayCall` が自動で回らないため `Menu.GetChecked` が1手ずれる（F11）。
   * GUI では逆に、モーダルが本当に出て人を待つ可能性がある。
   *
   * つまり「今のUnityがどちらか」は結果の解釈に影響する。記録しておかないと、
   * backendを再起動して引き継いだ常駐のモードが分からなくなる
   */
  mode: DaemonMode;
  idleTimer: NodeJS.Timeout | null;
  /** GUIモードのときだけ動く凍結監視（L3）。batchでは null のまま */
  freezeTimer: NodeJS.Timeout | null;
};


// ---------------------------------------------------------------------------
// 常駐が外で変わったファイルを読み込んだ（UnibridgeTools の見張り）。数が増えたら知らせる
// （Scene の配信は、視点や値が変わらないと描き直さないので、読み込んだ絵が出ない）
// ---------------------------------------------------------------------------
const seenOutsideRefreshes = new Map<number, number>();
let outsideRefreshListener: (() => void) | null = null;

export function onOutsideAssetRefresh(fn: () => void): void {
  outsideRefreshListener = fn;
}

function noteOutsideRefreshes(port: number, n: number | undefined): void {
  if (typeof n !== "number") return;
  const prev = seenOutsideRefreshes.get(port);
  seenOutsideRefreshes.set(port, n);
  if (prev !== undefined && n > prev) outsideRefreshListener?.();
}

export type DaemonMode = "batch" | "gui";

/** 引き継ぎ用の状態ファイルの中身 */
type PersistedState = Pick<
  DaemonState,
  "port" | "unityPid" | "launcherPid" | "projectPath" | "toolsStamp" | "mode"
>;

/** 横取りした DisplayDialog（題・文・ボタン）。画面のダイアログでそのまま出して答える */
export type UnityDialog = { title: string; message: string; buttons: string[] };


/**
 * 常駐そのものが起動できなかった。
 *
 * **文面で見分けていたのをやめてクラスにした。** 元は
 * `e.message.startsWith("常駐Unityの起動に失敗")` で分岐していたので、
 * 文面を englishにした瞬間に**エラーも出ないまま再試行の分岐が変わる**
 * ところだった（`UploadContext` のログ行照合と同じ形の罠）。
 */
export class DaemonStartupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DaemonStartupError";
  }
}

export type DaemonStatus = {
  state: "stopped" | "starting" | "stopping" | "running";
  /** running のときだけ。常駐の Unity のプロセス番号（入れ替わったことを画面が見分けるため） */
  pid?: number;
  /** running のときだけ。どのプロジェクトの常駐が生きているか */
  projectPath?: string;
  /**
   * running のときだけ。どちらのモードで起動しているか。
   * **「今は batch なので EditorWindow は扱えない」を画面に書くために要る**（L3）
   */
  mode?: DaemonMode;
};

// ---------------------------------------------------------------------------
// 実行
// ---------------------------------------------------------------------------

export type DaemonJob = {
  /** "UnibridgeTools.DumpHierarchy" のような名前（プレフィックスは省略可） */
  method: string;
  /** コマンドラインと同じ形式（["-scenePath", "Assets/x.unity"]） */
  args: string[];
  /**
   * 2回実行しても結果が変わらない処理か（D20）。
   *
   * **既定は false（＝安全側）**。読み取り専用の処理（DumpHierarchy・
   * プレビュー撮影など）にだけ明示的に true を付ける。
   *
   * true でない処理は、Unityに届いた可能性がある限り再試行しない。
   * 「メニュー項目を実行する」のような処理は、届いた後に接続が切れただけでも
   * 再試行すると2回実行されうる
   */
  idempotent?: boolean;
  /**
   * モーダル（ツールの確認ダイアログ）が開いている間も通す処理か。
   *
   * 窓の一覧・撮影・入力だけに付ける。モーダルを開いた要求は Unity の中で止まって
   * いて、`chain` もそれを待っている。**ここを待つと、ダイアログを撮ることも
   * 押すこともできない**（出口がキャンセルだけになる）。Unity側も同じ3つだけを
   * 入れ子で実行する（`PumpModalPassthrough`）
   */
  modalPassthrough?: boolean;
  /** 無操作の計時を始め直さない（見ているだけの読み出し） */
  passive?: boolean;
  /**
   * 画面が待っている読み取り・差し替え。順番を待つ間にダイアログが開いたら `unity_in_modal` で断る
   * （後ろに積んだままだと、ブラウザの接続を持ち続ける。`modal-queue.ts`）。裏の仕事には付けない
   */
  failInModal?: boolean;
};

// ---------------------------------------------------------------------------
// 常駐 Unity の実体（プロジェクトごと）
// ★このファイルの状態（下の let など）はプロジェクトごとに持つ。中身を createDaemon() で包み、
//   書き出す関数は、今の要求のプロジェクト（projects/scope.ts）の実体へ回す。
//   1つだけ持っていた頃は、別のプロジェクトを開くとこの状態を入れ替えていた（前の Unity を止めていた）
// ---------------------------------------------------------------------------
function createDaemon() {


  /**
   * これから起動する常駐のモード（D22 / L3）。**既定は batch。**
   *
   * 以前はここが `const DAEMON_MODE = "batch"` だったが、**この定数は状態の記録に
   * しか使われておらず、起動引数の `-batchmode` は `launch()` にベタ書きだった**。
   * 「定数を切り替えればGUIになる」は成り立たなかったので、`launch()` 側にも
   * 分岐を入れたうえで、ここは設定を読むだけにしている。
   *
   * モードは**常駐単位**。リクエストごとに要求する形にすると、モード不一致の
   * たびに再起動が挟まる
   */
  function wantedMode(): DaemonMode {
    return modeOverride ?? (config.unityDaemon.mode === "gui" ? "gui" : "batch");
  }

  /**
   * 画面から一時的に切り替えたモード（`POST /api/unity/mode`）。
   *
   * **保存しない。** backend が起動し直せば `.env` の `UNITY_DAEMON_MODE` に戻る。
   * 設定の出どころを `.env` 1つに保つため（設定パネルを読み取り専用にした
   * 2026-08-12 Q5-a と同じ理由）
   */
  let modeOverride: DaemonMode | null = null;

  /** 次に起動するときのモード。`config.unityDaemon.mode` を直接読まずにこれを使う */
  function getWantedMode(): DaemonMode {
    return wantedMode();
  }

  function setModeOverride(mode: DaemonMode): void {
    modeOverride = mode === (config.unityDaemon.mode === "gui" ? "gui" : "batch") ? null : mode;
  }

  /**
   * 次に常駐を起こすときの送り先（-buildTarget）。メニューバーで切り替えたとき。
   * Unity は送り先を Library に覚えるので、一度起こせば以後は付けなくても同じ送り先で起きる
   */
  let buildTargetOverride: string | null = null;
  function setBuildTargetOverride(target: string | null): void {
    buildTargetOverride = target;
  }

  let daemon: DaemonState | null = null;

  /**
   * 起動処理の進行中を表す。複数のリクエストが同時に来ても
   * Unityを2つ起動しないようにする（同一プロジェクトでの多重起動はUnityの
   * ロックファイルで失敗する）
   */
  let starting: Promise<DaemonState> | null = null;

  /**
   * 終了処理の進行中を表す。終了を待たずに次の起動を始めると、
   * 同じプロジェクトでUnityが2つ動く瞬間ができてしまう
   */
  let stopping: Promise<void> | null = null;

  /** リクエストの直列化。BullMQのconcurrencyは1だが、多重呼び出しにも耐えるようにする */
  let chain: Promise<unknown> = Promise.resolve();

  /**
   * 常駐が最後に答えた時刻。直前に答えていれば、次の要求の前の `/ping` を省く
   * （Scene の配信は1コマごとに `/ping` と `/run` の2往復をしていた）
   */
  let lastAnsweredAt = 0;
  const SKIP_PING_MS = 1000;

  function stateFilePath(): string {
    return path.join(config.screenshotDir, "unity-daemon.json");
  }

  function daemonLogPath(): string {
    return path.join(config.screenshotDir, "unity-daemon.log");
  }

  /**
   * `-executeMethod` で呼ぶクラスに対応する、プロジェクト側の配置先。
   * unibridgeの `unity-editor/<クラス名>.cs` をここへコピーして使う。
   */
  function editorScriptPath(projectPath: string, className: string): string {
    return path.join(projectPath, "Assets", "Editor", `${className}.cs`);
  }

  /**
   * 配置済みのUnity側スクリプトの「版」を表す文字列。
   *
   * バッチモードのUnityはスクリプトの変更を検知しないため、ファイルを置き直しても
   * 常駐は古いコードのまま動き続ける（調査で実測確認済みの罠）。
   * この文字列が変わったら常駐を起動し直す。
   *
   * **中身のハッシュにしてある**（D21）。以前は UnibridgeTools.cs 1本の
   * mtime + サイズだけを見ていたが、これには2つ穴があった:
   *
   *   - **他のスクリプトの変更を見ていない。** UnibridgeUpload.cs を直しても
   *     常駐は古いまま。スクリプトを分割（UnibridgeCatalog.cs 等）すると
   *     この穴がそのまま広がるので、分割の前提条件として直す
   *   - **mtimeとサイズは当てにならない。** 同じ長さの書き換え（定数の値を
   *     変える等）でmtimeが保たれるコピー方法（rsync -t・git checkout）だと
   *     すり抜ける
   *
   * 対象は `EDITOR_SCRIPTS`。スクリプトを増やしたらそちらに足すだけで、
   * この判定は自動で追随する。
   */
  /**
   * 版を読み直す間隔。Unity を呼ぶたび（Scene の配信なら毎秒20回）に 10本・約650KB を読んで
   * sha256 を取り、そのたびに backend が止まっていた。unibridge が置き直したとき
   * （`editorScriptWrites` が進む）はすぐ読み直す。外から書き換えたことに気づくのが最大これだけ遅れる
   */
  const TOOLS_STAMP_TTL_MS = 1000;
  let toolsStampCache: { projectPath: string; writes: number; at: number; stamp: string } | null = null;

  function readToolsStamp(projectPath: string): string {
    const now = Date.now();
    const c = toolsStampCache;
    if (c && c.projectPath === projectPath && c.writes === editorScriptWrites && now - c.at < TOOLS_STAMP_TTL_MS) {
      return c.stamp;
    }
    const stamp = readToolsStampNow(projectPath);
    toolsStampCache = { projectPath, writes: editorScriptWrites, at: now, stamp };
    return stamp;
  }

  function readToolsStampNow(projectPath: string): string {
    const hash = crypto.createHash("sha256");
    for (const name of EDITOR_SCRIPTS) {
      hash.update(name);
      try {
        hash.update(fs.readFileSync(destPath(projectPath, name)));
      } catch {
        // 置かれていないことも「版」の一部。置かれた瞬間にスタンプが変わる
        hash.update("missing");
      }
    }
    return hash.digest("hex").slice(0, 16);
  }

  /**
   * 起動を待っている間、Unityが何をしているかを流す間隔。
   *
   * **冷起動（`Library` の再生成を伴う）は実測4分以上かかる。** その間、
   * 画面には「Unity: 起動中…」と「進捗はログで」しか出ておらず、
   * **肝心のログが1行も増えていなかった**（2026-08-14に実測。ログは11行のまま、
   * 一方Unity側のログは9399行まで伸びてアセットを取り込んでいた）。
   * 案内した先が空なのは、S5で直したはずの形の再発。
   */
  const STARTUP_HEARTBEAT_MS = 10_000;

  /**
   * Unityのログの最後の1行を読む。
   *
   * **全部は流さない。** 冷起動では取り込みの行が数千行出るので、
   * そのままバスへ流すとログパネルが埋まる（バスはメモリだけで上限がある）。
   * 「いま何をしているか」が分かればいいので、定期的に末尾の1行だけを見る。
   */
  function lastUnityLogLine(logPath: string): string | null {
    try {
      const fd = fs.openSync(logPath, "r");
      try {
        const size = fs.fstatSync(fd).size;
        const len = Math.min(8192, size);
        if (len === 0) return null;
        const buf = Buffer.alloc(len);
        fs.readSync(fd, buf, 0, len, size - len);
        const lines = buf
          .toString("utf-8")
          .split("\n")
          .map((l) => l.trim())
          .filter(Boolean);
        return lines[lines.length - 1] ?? null;
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      return null;
    }
  }

  function isProcessAlive(pid: number): boolean {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * 強制終了。
   *
   * Unity本体は自分でsetsid()して独立したプロセスグループになるため、
   * まずUnityのpidを直接落とす。そのうえで xvfb-run 側のグループも落として
   * Xvfbが残らないようにする（順序を逆にするとUnityが取り残される）。
   */
  /**
   * そのプロジェクトの AssetImportWorker（Unity の取り込み用の補助プロセス）を落とす。
   * ★本体を強制終了しても補助は別のグループに居て取り残され、シェーダーのコンパイラごと
   *   メモリを使い続けていた（2026-10-06 に2組、半日残っていた）。Linux / macOS だけ
   */
  function killImportWorkers(projectPath: string): void {
    if (os.platform() === "win32" || !projectPath) return;
    let out = "";
    try {
      out = execFileSync("ps", ["-eo", "pid=,args="], { encoding: "utf-8" });
    } catch {
      return;
    }
    for (const line of out.split("\n")) {
      const m = /^\s*(\d+)\s+(.*)$/.exec(line);
      if (!m) continue;
      const args = m[2];
      if (!args.includes("AssetImportWorker") || !args.includes(`-projectPath ${projectPath}`)) continue;
      const pid = Number(m[1]);
      for (const target of [-pid, pid]) {
        try {
          process.kill(target, "SIGKILL");
        } catch {
          // すでに終了している・グループが無い
        }
      }
    }
  }

  function forceKill(state: Pick<DaemonState, "unityPid" | "launcherPid"> & { projectPath?: string }): void {
    const kill = (pid: number, group: boolean) => {
      if (pid <= 0) return;
      try {
        process.kill(group && os.platform() !== "win32" ? -pid : pid, "SIGKILL");
      } catch {
        // すでに終了している
      }
    };

    kill(state.unityPid, false);
    // ★Unity本体のグループも落とす。Unityは setsid() するので pgid == 本体の pid で、
    //   シェーダーコンパイラや（GUI常駐では）unityhub-bin はそのグループに居る。
    //   本体だけ落とすと子が孤児として残り、**子がロックファイルを持ち続けるので
    //   次からそのプロジェクトを開けなくなる**（2026-10-05、GUI常駐を止めた後に実測）
    kill(state.unityPid, true);
    kill(state.launcherPid, false);
    kill(state.launcherPid, true);
    if (state.projectPath) killImportWorkers(state.projectPath);
  }

  function findFreePort(): Promise<number> {
    return new Promise((resolve, reject) => {
      const srv = net.createServer();
      srv.once("error", reject);
      srv.listen(0, "127.0.0.1", () => {
        const addr = srv.address();
        const port = typeof addr === "object" && addr !== null ? addr.port : 0;
        srv.close(() => (port > 0 ? resolve(port) : reject(new Error("Could not find a free port"))));
      });
    });
  }

  // ---------------------------------------------------------------------------
  // 常駐へのHTTPリクエスト
  // ---------------------------------------------------------------------------

  // ★fetch ではなく http で送る。fetch（Node 内蔵の undici）は応答のヘッダを**5分**しか
  //   待たず、こちらのタイムアウト（requestTimeoutMs は11分）より先に "fetch failed" で
  //   切れていた。ツールの窓のボタンから重い処理が走ると（FaceEmo の Apply）、Unity 側では
  //   まだ動いているのに失敗扱いになり、常駐まで止めていた
  async function requestDaemon<T>(
    port: number,
    endpoint: string,
    body: unknown,
    timeoutMs: number
  ): Promise<T> {
    const payload = JSON.stringify(body ?? {});
    return await new Promise<T>((resolve, reject) => {
      const req = http.request(
        {
          host: "127.0.0.1",
          port,
          path: endpoint,
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Content-Length": Buffer.byteLength(payload),
          },
          signal: AbortSignal.timeout(timeoutMs),
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c: Buffer) => chunks.push(c));
          res.on("end", () => {
            try {
              resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")) as T);
            } catch (e) {
              reject(e);
            }
          });
          res.on("error", reject);
        }
      );
      req.on("error", reject);
      req.end(payload);
    });
  }

  /**
   * 生きていて応答するかを確かめ、応答したらUnity本体のpidを返す。
   * 応答しなければ null。
   */
  async function ping(port: number, timeoutMs = 2000): Promise<number | null> {
    try {
      const r = await requestDaemon<{ ok: boolean; pid?: number }>(port, "/ping", {}, timeoutMs);
      return r.ok === true ? (r.pid ?? 0) : null;
    } catch {
      return null;
    }
  }

  /**
   * GUI常駐向けの ping。**落ちてもすぐには諦めない。**
   *
   * GUIのUnityは自分でスクリプト変更を検知して再コンパイルし、その間
   * `beforeAssemblyReload` で待ち受けを畳む（`UnibridgeTools.cs` の `StopListening`）。
   * つまり**接続拒否は正常な経過でもある**。batchでは起きないので猶予は要らない。
   *
   * プロセスが本当に消えていれば `isProcessAlive` が先に弾くので、
   * ここで待つのは「生きてはいるが応答しない」場合だけ
   */
  async function pingWithReloadGrace(
    port: number,
    unityPid: number,
    onLog?: (line: string) => void
  ): Promise<number | null> {
    const first = await ping(port, 3000);
    if (first !== null) return first;

    const deadline = Date.now() + config.unityDaemon.reloadGraceMs;
    let told = false;
    while (Date.now() < deadline) {
      if (!isProcessAlive(unityPid)) return null;
      if (!told) {
        told = true;
        onLog?.(
          "[UnityDaemon] 常駐が応答しません。ドメインリロード中の可能性があるので待ちます"
        );
      }
      await new Promise((r) => setTimeout(r, 1000));
      const again = await ping(port, 3000);
      if (again !== null) {
        onLog?.("[UnityDaemon] 常駐が戻りました（ドメインリロードだったようです）");
        return again;
      }
    }
    return null;
  }

  // ---------------------------------------------------------------------------
  // 起動・停止
  // ---------------------------------------------------------------------------

  function clearIdleTimer(): void {
    if (daemon?.idleTimer) {
      clearTimeout(daemon.idleTimer);
      daemon.idleTimer = null;
    }
  }

  type DaemonLiveStatus = NonNullable<Awaited<ReturnType<typeof daemonStatus>>>;

  /**
   * `/status` を読む。**`ping` と違い、メインスレッドが回っているかまで分かる。**
   * 応答が無ければ null（＝ドメインリロード中かもしれないので、異常とは決めない）
   */
  async function daemonStatus(
    port: number,
    timeoutMs = 2000
  ): Promise<{
    lastTickAgoMs: number;
    busy: boolean;
    method: string | null;
    elapsedMs: number;
    dirtyScenes: string | null;
    dirtyScenePaths: string[];
    inModal: boolean;
    dialog: UnityDialog | null;
    playState: string;
    paused: boolean;
    activeBuildTarget: string;
    /** NDMF のプレビュー（none: 無い・分からない / ready / building） */
    ndmfPreview: string;
  } | null> {
    try {
      const r = await requestDaemon<{
        ok: boolean;
        lastTickAgoMs?: number;
        busy?: boolean;
        method?: string | null;
        elapsedMs?: number;
        dirtyScenes?: string | null;
        dirtyScenePaths?: string | null;
        inModal?: boolean;
        dialog?: UnityDialog | null;
        playState?: string;
        paused?: boolean;
        activeBuildTarget?: string;
        ndmfPreview?: string;
        outsideRefreshes?: number;
      }>(port, "/status", {}, timeoutMs);
      noteOutsideRefreshes(port, r.outsideRefreshes);
      if (r.ok !== true || typeof r.lastTickAgoMs !== "number") return null;
      return {
        lastTickAgoMs: r.lastTickAgoMs,
        busy: r.busy === true,
        method: r.method ?? null,
        elapsedMs: r.elapsedMs ?? 0,
        dirtyScenes: r.dirtyScenes ?? null,
        dirtyScenePaths: (r.dirtyScenePaths ?? "").split("\n").filter((p) => p !== ""),
        inModal: r.inModal === true,
        dialog: r.dialog && Array.isArray(r.dialog.buttons) ? r.dialog : null,
        playState: r.playState ?? "edit",
        paused: r.paused === true,
        activeBuildTarget: r.activeBuildTarget ?? "",
        ndmfPreview: r.ndmfPreview ?? "none",
      };
    } catch {
      return null;
    }
  }

  /** 画面向けの状態を使い回す時間。画面の部品が同じ時刻に問い合わせても、Unity へは1回だけ聞く */
  const SHARED_STATUS_MS = 300;
  let sharedStatus: { port: number; at: number; settled: boolean; value: Promise<DaemonLiveStatus | null> } | null = null;

  /**
   * 画面に出すための `/status`（未保存・Play・モーダル・ダイアログ）。
   *
   * **1回の `GET /api/unity/status` で4項目を別々に聞いていた**（同じ `/status` を順に4回。
   * Unity が読み込み中で答えないと、2秒×4 で8秒かかった）。画面の部品も5〜6か所が
   * それぞれ問い合わせるので、直近の結果と、飛んでいる問い合わせを使い回す。
   * 固まりの判定・終了の確認は鮮度が要るので、これを使わず `daemonStatus` を直接呼ぶ
   */
  function sharedDaemonStatus(port: number): Promise<DaemonLiveStatus | null> {
    const now = Date.now();
    // 答えが返るまでは使い回し、返ってから SHARED_STATUS_MS だけ持つ
    if (sharedStatus && sharedStatus.port === port && (!sharedStatus.settled || now - sharedStatus.at < SHARED_STATUS_MS)) {
      return sharedStatus.value;
    }
    const value = daemonStatus(port);
    const entry = { port, at: now, settled: false, value };
    sharedStatus = entry;
    void value.then(() => {
      entry.settled = true;
      entry.at = Date.now();
    });
    return value;
  }

  /**
   * 常駐に**モーダルからの脱出**を頼む（L3 / F22-9）。
   *
   * Unity側は「手が空いていたときには無かったウィンドウ」だけを閉じる。
   * `ShowModal` / `ShowModalUtility` は入れ子のイベントループを回すので、
   * 常駐の起動時に張ってあるフックがそこで動き、閉じれば元の処理が再開する。
   *
   * **返らない＝それが答え。** フックが動かないのは `EditorApplication.update` が
   * 回っていないということで、`DisplayDialog` の類＝Unityの中からは復旧できない。
   * 呼び出し側は強制終了へ進んでよい
   */
  async function escapeModal(
    port: number,
    timeoutMs = 8000
  ): Promise<{ closed: number; windows: string[] } | null> {
    try {
      const r = await requestDaemon<{
        ok: boolean;
        closed?: number;
        windows?: string[];
      }>(port, "/escape-modal", {}, timeoutMs);
      if (r.ok !== true) return null;
      return { closed: r.closed ?? 0, windows: r.windows ?? [] };
    } catch {
      return null;
    }
  }

  /**
   * 画面から「ダイアログを閉じる（キャンセル）」を頼む（`POST /api/unity/escape-modal`）。
   * 常駐が居なければ null
   */
  async function escapeDaemonModal(): Promise<{ closed: number; windows: string[] } | null> {
    if (!daemon || !isProcessAlive(daemon.unityPid)) return null;
    return escapeModal(daemon.port);
  }

  /**
   * 未保存の変更を抱えているシーンの名前（無い・分からないときは null）。
   * **null を「安全」の根拠にしない**（isDirty が立たない変更もある。F3）
   */
  async function getDaemonDirtyScenes(): Promise<string | null> {
    if (!daemon || !isProcessAlive(daemon.unityPid)) return null;
    const st = await sharedDaemonStatus(daemon.port);
    return st?.dirtyScenes ?? null;
  }

  /**
   * 未保存のシーンの名前とパス（常駐が動いていない・答えないときは null）。
   * パスの無い（一度もファイルに保存していない）シーンは names にだけ入る
   */
  async function getDaemonDirtyScenesDetail(): Promise<{
    names: string | null;
    paths: string[];
  } | null> {
    if (!daemon || !isProcessAlive(daemon.unityPid)) return null;
    const st = await sharedDaemonStatus(daemon.port);
    return st ? { names: st.dirtyScenes, paths: st.dirtyScenePaths } : null;
  }

  function clearFreezeTimer(): void {
    if (daemon?.freezeTimer) {
      clearInterval(daemon.freezeTimer);
      daemon.freezeTimer = null;
    }
  }

  /**
   * GUI常駐の凍結監視（L3 / F22-9）。
   *
   * **`ping` は両方向に嘘をつく。**
   * - 固まっていても `ok` を返す（`/ping` も `/status` も受信スレッドが直接答える＝D19）
   * - 健全でも落ちる（ドメインリロード中は待ち受けが畳まれる）
   *
   * だから判定は `/status` の `lastTickAgoMs`（メインスレッドの鼓動）**だけ**を見る。
   * **応答が無い場合は何もしない。** 応答が無い＝リロード中かもしれない、であって
   * 殺す理由にはならない。プロセスが本当に死んでいる場合は `ensureDaemon` の
   * `isProcessAlive` が拾う。
   *
   * GUIモードの `DisplayDialog` はUnityの中からは絶対に復旧できないので（F22-9で実測）、
   * 出口はここしかない。
   *
   * **ただし「鼓動が無い＝異常」ではない。**
   * ポンプは `EditorApplication.update` の中から処理本体を同期で呼ぶので、
   * 正常な長い処理の最中も鼓動は止まる。実行中（`busy`）と手が空いているときとで
   * 閾値を分けないと、10分かかる正しい処理を60秒でSIGKILLすることになる。
   *
   * 殺す前に必ず一度 `/escape-modal` を試す。閉じられれば常駐も窓も `Selection` も残る
   */
  function scheduleFreezeWatch(): void {
    // ★batch でも見張る。仮の窓のダイアログの入れ子のループの中で main thread が戻らなくなり、23分止まった
    //   （Setup Outfit のエラーの窓）。ダイアログの入れ子のループも鼓動を打つので、答えを待っているだけでは
    //   止めない
    if (!daemon) return;
    clearFreezeTimer();

    const port = daemon.port;
    // 1回の判定は最大で「status 2秒 + 脱出 8秒」かかる。巡回は5〜10秒なので、
    // 見張っていないと**前の判定が終わる前に次が始まり**、同じ警告が二重に出る
    let checking = false;
    daemon.freezeTimer = setInterval(() => {
      void (async () => {
        if (!daemon || daemon.port !== port) return;
        if (checking) return;
        checking = true;
        try {
          await checkFreezeOnce(port);
        } finally {
          checking = false;
        }
      })();
    }, config.unityDaemon.freezeCheckMs);
    daemon.freezeTimer.unref?.();
  }

  /** 凍結監視の1回分。`scheduleFreezeWatch` から重ならないように呼ばれる */
  async function checkFreezeOnce(port: number): Promise<void> {
    const st = await daemonStatus(port);
    // **応答が無いのは異常ではない**（リロード中）。判定材料にしない
    if (!st) return;
    if (st.lastTickAgoMs < 0) return; // まだ1度も回っていない（起動直後）

    // 実行中は「長い処理」と「固まった」を鼓動では区別できないので、
    // Unity側(10分)・backend側(11分)のどちらのタイムアウトよりも後ろで判定する
    const limit = st.busy
      ? config.unityDaemon.busyFreezeMs
      : config.unityDaemon.freezeMs;
    if (st.lastTickAgoMs < limit) return;

    const secs = Math.round(st.lastTickAgoMs / 1000);
    const what = st.busy && st.method ? `（${st.method} の最中）` : "";
    reportLog(
      "unity",
      `[UnityDaemon] メインスレッドが${secs}秒止まっています${what}。` +
        `モーダルで固まっている可能性があるため、まず脱出を試みます`
    );

    // 先に穏当な手を打つ。`ShowModal` の類なら、常駐を殺さずに戻せる
    const escaped = await escapeModal(port);
    if (!daemon || daemon.port !== port) return;
    if (escaped && escaped.closed > 0) {
      reportLog(
        "unity",
        `[UnityDaemon] 詰まっていた最中に開いた${escaped.closed}件のウィンドウを閉じました` +
          `（${escaped.windows.join(", ")}）。次の巡回で戻っていなければ終了させます`
      );
      return; // 効いたかどうかは次の巡回の鼓動で分かる
    }

    reportLog(
      "unity",
      escaped
        ? `[UnityDaemon] 閉じられるウィンドウがありませんでした。終了させて起動し直します`
        : `[UnityDaemon] 脱出フックが動きません（update が回っていない）。` +
            `Unityの中からは復旧できないため、終了させて起動し直します`
    );
    await stopUnityDaemon(
      `GUI常駐のメインスレッドが${secs}秒止まっていたため（モーダルの可能性）`
    );
  }

  /**
   * ★常駐を止める前に、未保存のシーンを保存する（操作履歴に控えを取る）。
   *   常駐を止めるとメモリ上の変更は消える。使わずに置いた・Unity 側のスクリプトを入れ替えた
   *   だけで、Setup Outfit などの結果が黙って消えていた。履歴から戻せるので、消すより保存する
   */
  async function saveDirtyScenesBeforeStop(state: DaemonState, onLog?: OnLog): Promise<void> {
    try {
      const st = await daemonStatus(state.port);
      // Assets の下のシーンだけ（パッケージの中のプレビュー用シーンなどを書き換えない）
      const paths = (st?.dirtyScenePaths ?? []).filter((p) => p.startsWith("Assets/"));
      if (paths.length === 0) return;
      // 履歴は常駐の仕組みと循環するので、使うときだけ読む
      const { beginHistoryEntry, finishHistoryEntry } = await import("../history/store.js");
      for (const scenePath of paths) {
        const entry = beginHistoryEntry({ name: "scene-save", scenePath }, `stop-${Date.now()}`);
        try {
          const res = await requestDaemon<DaemonRunResponse>(
            state.port,
            "/run",
            { method: "UnibridgeTools.SaveOpenScene", args: ["-scenePath", scenePath] },
            120_000
          );
          finishHistoryEntry(entry, res.ok ? { state: "completed" } : { state: "failed", error: "save failed" });
          (onLog ?? ((l: string) => reportLog("unity", l)))(
            `[UnityDaemon] 止める前に未保存のシーンを保存しました: ${scenePath}`
          );
        } catch (e) {
          finishHistoryEntry(entry, { state: "failed", error: String(e) });
        }
      }
    } catch (e) {
      reportLog("unity", `[UnityDaemon] 止める前の保存に失敗: ${e}`, "error");
    }
  }

  /** 常駐に投げて答えを待っている要求の数（無操作で止めるかの判定に使う） */
  let requestsInFlight = 0;

  function scheduleIdleShutdown(): void {
    if (!daemon) return;
    clearIdleTimer();
    // GUI常駐は跨いで状態を持つので、消すまでの猶予を別に持つ（7.2.1）
    const idleMs =
      daemon.mode === "gui" ? config.unityDaemon.guiIdleMs : config.unityDaemon.idleMs;
    const projectKey = activeProjectId() ?? "";
    daemon.idleTimer = setTimeout(() => {
      // ★Claude が返答している間は、誰も画面を開いていなくても閉じない（unity/keep-alive.ts）
      if (mustKeepAlive(projectKey)) {
        scheduleIdleShutdown();
        return;
      }
      // ★要求の最中は止めない（タイマーは要求が終わったときにしか仕掛け直さないので、9 分使わずに
      //   おいてから 2 分かかるメニューを走らせると、10 分の時点で途中のまま止めていた。2026-11-15）
      if (requestsInFlight > 0) {
        scheduleIdleShutdown();
        return;
      }
      void stopUnityDaemonSaving(`${Math.round(idleMs / 60000)}分間使われなかったため`);
    }, idleMs);
    // アイドル終了のタイマーだけでプロセスを生かし続けない
    daemon.idleTimer.unref?.();
  }

  function persist(state: DaemonState): void {
    const data: PersistedState = {
      port: state.port,
      unityPid: state.unityPid,
      launcherPid: state.launcherPid,
      projectPath: state.projectPath,
      toolsStamp: state.toolsStamp,
      mode: state.mode,
    };
    try {
      fs.mkdirSync(config.screenshotDir, { recursive: true });
      fs.writeFileSync(stateFilePath(), JSON.stringify(data, null, 2), "utf-8");
    } catch (e) {
      reportLog("unity", `[UnityDaemon] 状態ファイルの保存に失敗: ${e}`, "error");
    }
  }

  function clearPersisted(): void {
    try {
      fs.unlinkSync(stateFilePath());
    } catch {
      // 無ければそれでよい
    }
  }

  /**
   * backend再起動をまたいで生きている常駐を拾い直す。
   *
   * これが無いと、開発中にbackendを再起動するたびに2GBのUnityが無主のまま残り、
   * 同じプロジェクトでの次の起動がUnityのロックファイルで失敗する。
   */
  /**
   * 状態ファイルに残っている常駐を読む（**生きているものだけ**）。
   *
   * `adoptPersisted` と違って「使えるか」は見ない。落とす相手を探すためのもので、
   * プロジェクトが違っても古くても、生きているなら落とす対象になる。
   */
  function readPersistedDaemon(): DaemonState | null {
    let saved: PersistedState;
    try {
      saved = JSON.parse(fs.readFileSync(stateFilePath(), "utf-8")) as PersistedState;
    } catch {
      return null;
    }
    if (!saved.unityPid || !isProcessAlive(saved.unityPid)) return null;
    // mode が無いのは、この項目を足す前に書かれた状態ファイル。
    // 当時の常駐は必ず batchmode だった
    return { ...saved, mode: saved.mode ?? "batch", idleTimer: null, freezeTimer: null };
  }

  async function adoptPersisted(
    projectPath: string,
    toolsStamp: string,
    wanted: DaemonMode
  ): Promise<DaemonState | null> {
    let saved: PersistedState;
    try {
      saved = JSON.parse(fs.readFileSync(stateFilePath(), "utf-8")) as PersistedState;
    } catch {
      return null;
    }

    if (!saved.unityPid || !isProcessAlive(saved.unityPid)) {
      clearPersisted();
      return null;
    }

    // 生きてはいるが、別プロジェクト・古いスクリプト・**別のモード**・無応答なら
    // 使えない。いずれの場合も放置はできない（ロックファイルを握っている）ので落とす
    const usable =
      saved.projectPath === projectPath &&
      saved.toolsStamp === toolsStamp &&
      (saved.mode ?? "batch") === wanted &&
      (await ping(saved.port)) !== null;

    if (!usable) {
      forceKill(saved);
      clearPersisted();
      return null;
    }

    reportLog(
      "unity",
      `[UnityDaemon] 既存の常駐を引き継ぎました (pid=${saved.unityPid}, port=${saved.port})`
    );
    return { ...saved, mode: saved.mode ?? "batch", idleTimer: null, freezeTimer: null };
  }

  /**
   * そのプロジェクトのロックファイルを掴んでいるUnityを探す。
   *
   * **記録が消えても現物は残る**ので、最後の砦としてOSに聞く。
   * `Temp/UnityLockfile` を開いているプロセスを `lsof` で引く
   * （`pgrep -f` は自分自身のコマンドラインに当たる事故があるので使わない。
   * `unity/process.ts` の `findUnityPidByLockfile` と同じ理由・同じ方法）。
   *
   * @returns 掴んでいるプロセスと、**それがunibridgeの起動した常駐かどうか**
   */
  async function findLockHolder(
    projectPath: string
  ): Promise<{ pid: number; ours: boolean; orphanGroup?: number } | null> {
    if (os.platform() === "win32") return findLockHolderWin32(projectPath);
    const lockfile = path.join(projectPath, "Temp", "UnityLockfile");
    let pid = 0;
    try {
      const out = execFileSync("lsof", ["-t", lockfile], {
        encoding: "utf-8",
        timeout: 5000,
      });
      pid = Number(out.split(/\s+/).find((t) => Number(t) > 0));
    } catch {
      // lsofが無い / 誰も開いていない
      return null;
    }
    if (!Number.isInteger(pid) || pid <= 0) return null;

    // **人が開いたUnityを勝手に落とさない。** 落としていいのは
    // うちが `-executeMethod UnibridgeTools.StartDaemon` で起動したものだけ
    let args = "";
    let pgid = 0;
    try {
      const out = execFileSync("ps", ["-o", "pgid=,args=", "-p", String(pid)], {
        encoding: "utf-8",
        timeout: 5000,
      }).trim();
      const m = /^(\d+)\s+(.*)$/s.exec(out);
      if (m) {
        pgid = Number(m[1]);
        args = m[2];
      }
    } catch {
      // 読めなければ「うちのではない」側に倒す（消さない方に倒す）
    }
    if (args.includes("UnibridgeTools.StartDaemon")) return { pid, ours: true };

    // ★**親を失った子**（シェーダーコンパイラ・unityhub-bin）もロックを持つ。
    //   起動引数に StartDaemon が無いので上では「人のUnity」に見え、
    //   開き直しを断り続けていた。グループの長（＝Unity本体）がもう居ない子は、
    //   人が使っているUnityの一部ではありえないので片付けてよい。
    //   人が開いているUnityの子なら長が生きているので、ここには来ない
    if (pgid > 0 && pgid !== pid && !isProcessAlive(pgid)) {
      return { pid, ours: true, orphanGroup: pgid };
    }
    return { pid, ours: false };
  }

  /**
   * Windows で、そのプロジェクトを開いている Unity を探す（lsof が無いので、起動引数の -projectPath で引く）。
   * ★Windows では探さずに起動していて、backend を作り直したあと前の常駐が残っていると、新しい常駐が
   *   「another Unity instance is running with this project open」で起動できなかった（2026-11-19、検証用アバタープロジェクト）。
   *   うちが起動した常駐（-executeMethod UnibridgeTools.StartDaemon）だけを「うちの」とする
   */
  async function findLockHolderWin32(projectPath: string): Promise<{ pid: number; ours: boolean } | null> {
    let list: { ProcessId: number; CommandLine: string | null }[] = [];
    try {
      const { stdout } = await promisify(execFile)(
        "powershell",
        ["-NoProfile", "-NonInteractive", "-Command", "Get-CimInstance Win32_Process -Filter \"Name='Unity.exe'\" | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress"],
        { encoding: "utf-8", timeout: 15000, windowsHide: true },
      );
      const out = stdout.trim();
      if (!out) return null;
      const parsed = JSON.parse(out) as typeof list | (typeof list)[number];
      list = Array.isArray(parsed) ? parsed : [parsed];
    } catch {
      return null;
    }
    const want = path.resolve(projectPath).toLowerCase();
    for (const p of list) {
      const cmd = p.CommandLine ?? "";
      const m = /-projectPath\s+("([^"]+)"|(\S+))/i.exec(cmd);
      const opened = m ? path.resolve(m[2] ?? m[3]).toLowerCase() : "";
      if (opened !== want || !p.ProcessId || p.ProcessId === process.pid) continue;
      return { pid: p.ProcessId, ours: cmd.includes("UnibridgeTools.StartDaemon") };
    }
    return null;
  }

  async function launch(
    projectPath: string,
    toolsStamp: string,
    onLog?: OnLog
  ): Promise<DaemonState> {
    // **起動する前に、そのプロジェクトが既に開かれていないか確かめる。**
    //
    // 開かれているまま起動すると、Unityは
    // 「It looks like another Unity instance is running with this project open」で
    // **`abort()` する**。SIGKILLされるのと違い、これはmacOSにクラッシュとして
    // 記録され、以降Unityを開くたびに「前回異常終了しました」のダイアログが出る。
    // ここで気づけば、そのダイアログを出さずに済む
    const lockCheckStartedAt = Date.now();
    const holder = await findLockHolder(projectPath);
    reportLog("unity", `[UnityDaemon] Project lock check: ${Date.now() - lockCheckStartedAt}ms`);
    if (holder?.ours) {
      // うちが起動した常駐が記録から外れて残っていた（backendの再起動など）。
      // 落として構わない
      reportLog(
        "unity",
        holder.orphanGroup
          ? `[UnityDaemon] 終了したUnityの子がロックを持ったまま残っていたので落とします (pid=${holder.pid}, group=${holder.orphanGroup})`
          : `[UnityDaemon] 記録に無い常駐が残っていたので落とします (pid=${holder.pid})`,
        "warn"
      );
      forceKill({ unityPid: holder.orphanGroup ?? holder.pid, launcherPid: 0 });
      if (holder.orphanGroup) forceKill({ unityPid: holder.pid, launcherPid: 0 });
      // ロックが外れるのを少しだけ待つ（外れないまま起動するとabortする）
      for (let i = 0; i < 50 && isProcessAlive(holder.pid); i++) {
        await new Promise((r) => setTimeout(r, 100));
      }
    } else if (holder) {
      // 人がUnity Hubから開いている等。**勝手に落とさない**し、
      // 起動して落ちるのでもなく、理由を出して断る
      throw new CodedError("unity_project_locked", { pid: String(holder.pid) });
    }

    const port = await findFreePort();
    const logPath = daemonLogPath();
    fs.mkdirSync(config.screenshotDir, { recursive: true });
    // ★前回の記録を残す。Unity は -logFile を起動のたびに上書きするので、落ちて起動し直すと
    //   落ちた理由が消えていた（ツールの Inspector を撮る途中で落ちたときに追えなかった）
    // ★落ちた直後は、落ちた Unity（クラッシュの報告役）がまだファイルを掴んでいて名前を変えられず、
    //   黙って諦めていた（カラーピッカーで落ちたとき、.prev.log が何回分も前のままだった）。写しは取れる
    if (fs.existsSync(logPath)) {
      const prevPath = logPath.replace(/\.log$/, ".prev.log");
      try {
        fs.renameSync(logPath, prevPath);
      } catch {
        try {
          fs.copyFileSync(logPath, prevPath);
        } catch {
          // 残せなくても起動は止めない
        }
      }
    }

    const gui = wantedMode() === "gui";

    // -------------------------------------------------------------------------
    // ★GUIにするというのは「ツールが勝手に動く環境」にするということ（F28-8）
    //
    // batchでは、こちらが頼んだことしか起きない。GUIでは**インストールされている
    // ツールが自分で動く**。検証用プロジェクトで実際に、VRChat SDKのコントロール
    // パネルが自動で立ち上がって検証を走らせ、`ProjectSettings.asset` を
    // 書き換えていた（`legacyClampBlendShapeWeights: 0 → 1`）。unibridgeは
    // 何も書いていない。
    //
    // 人のアバターのリポジトリでこれが起きると、**身に覚えのない差分**になる。
    // モードの切り替えは今のところ環境変数だけなので、告知の場所はここしかない。
    // 黙って切り替わったことにしない
    // -------------------------------------------------------------------------
    if (gui) {
      reportLog(
        "unity",
        "[UnityDaemon] GUIモードで起動します。" +
          "この状態では、インストールされているエディタ拡張が" +
          "unibridgeの操作と無関係に動き、プロジェクトのファイルを書き換えることがあります" +
          "（実測では、こちらが何も書いていないのに ProjectSettings.asset が書き換わりました）。" +
          "gitの差分に見覚えのないものが出たら、まずこれを疑ってください",
        "warn"
      );
      // ★**Unityを起こす前に**控える。ツールが書くのはプロジェクトを開いた直後が
      //   いちばん多いので、起動を待ってから撮ると、その書き換えごと控えに入って
      //   永久に見えなくなる（F28-8）
      await snapshotBeforeGuiLaunch(projectPath);
    }

    const args = [
      // GUIモードでは付けない。**`EditorWindow` を撮る・押すにはGUIが要る**（L3）
      ...(gui ? [] : ["-batchmode"]),
      // ★F26-6: GUIモードでBurstの子ドメインが落ち、エディタごと死んだ（exit=138）。
      // 自分のコードと無関係に常駐が消えるので、判明している回避策は先に入れておく。
      // batchでは踏んでいないので、GUIのときだけ付ける
      ...(gui ? ["-burst-disable-compilation"] : []),
      // **macOSのウィンドウ復元を切る。**
      //
      // 一度でもUnityがクラッシュ扱いで終わると（同じプロジェクトを2つ目で開いた
      // ときの `abort()` など）、次の起動でmacOSが
      // 「前回異常終了しました。ウィンドウを復元しますか」を**モーダルで出す**。
      // batchmodeでも出るうえに押す人が居ないので、**Unityはそこで止まったまま**になり、
      // 起動待ちがタイムアウトするまで何も進まない（2026-08-14に実測。
      // `promptToIgnorePersistentStateWithCrashHistory:` → `[NSAlert runModal]`）。
      //
      // macOSは**argvの `-Key Value` をNSUserDefaultsの上書きとして読む**ので、
      // これで**この子プロセスにだけ**効く。ユーザーのUnityの設定は変えない。
      "-ApplePersistenceIgnoreState",
      "YES",
      // LinuxのXvfbはDRI3非対応でVulkanが上がらない。**GUIでvulkanだと起動自体が失敗する**
      graphicsApiArg(gui),
      "-projectPath",
      projectPath,
      ...(buildTargetOverride ? ["-buildTarget", buildTargetOverride] : []),
      ...cacheServerArgs(),
      "-executeMethod",
      "UnibridgeTools.StartDaemon",
      "-daemonPort",
      String(port),
      "-logFile",
      logPath,
      // -quit は付けない。付けると待ち受けを立てた直後に終了してしまう
    ];

    const isLinux = os.platform() === "linux";
    // GUIモードでは -s で画面の大きさを渡す。**既定（1280x1024x8）だと色深度が
    // 足りずエディタが立ち上がらない**（`process.ts` の同じ指定を参照）
    const [cmd, cmdArgs] = isLinux
      ? [
          "xvfb-run",
          gui
            ? ["-a", "-s", "-screen 0 1920x1080x24", config.unityEditorPath, ...args]
            : ["-a", config.unityEditorPath, ...args],
        ]
      : // Windows の窓ありは見えないデスクトップで起動する（`windows-hidden.ts`。主窓を隠すだけでは
        // ツールの窓・浮かせた窓・進捗の窓が本人の画面に出ていた）
        (gui ? wrapForHiddenDesktop(config.unityEditorPath, args) : null) ?? [config.unityEditorPath, args];
    // ★見えないデスクトップの起動役（PowerShell）は、切り離すとコンソールが無く、1行目も動かずに 0 で終わる。
    //   GUI モードの常駐が毎回「起動の途中で終わった」になり、Unity のログも残らなかった（2026-11-06、検証機）。
    //   起動役は切り離さずに起動し、Unity を道連れにしないよう起動役に伝える（UNIBRIDGE_HIDDEN_RESIDENT）。
    //   Node のジョブは子の子（Unity）を持たないので、backend が起動し直しても Unity は残る
    const viaWrapper = !isLinux && cmd !== config.unityEditorPath;

    onLog?.(`[UnityDaemon] 起動します: ${cmd} ${cmdArgs.join(" ")}`);
    reportLog("unity", `[UnityDaemon] 起動します (port=${port}, project=${projectPath})`);

    // ★起動役（PowerShell）の標準出力・エラーはファイルに残す。起動役が Unity を起こす前に終わると、
    //   Unity のログも無く、理由がどこにも残らなかった（2026-11-06、検証機）。ファイルなら backend の終了を妨げない
    const wrapperLogPath = viaWrapper ? path.join(config.screenshotDir, "unity-daemon-launcher.log") : null;
    let wrapperLogFd: number | null = null;
    if (wrapperLogPath) {
      try {
        fs.mkdirSync(path.dirname(wrapperLogPath), { recursive: true });
        wrapperLogFd = fs.openSync(wrapperLogPath, "w");
      } catch {
        wrapperLogFd = null;
      }
    }
    const proc = spawn(cmd, cmdArgs, {
      // 標準出力はUnityが -logFile に書くのでほぼ空。パイプを持たない方が
      // backendの終了を妨げない
      stdio: wrapperLogFd !== null ? ["ignore", wrapperLogFd, wrapperLogFd] : "ignore",
      env: {
        ...process.env,
        UNIBRIDGE_SCREENSHOT_DIR: config.screenshotDir,
        ...(viaWrapper ? { UNIBRIDGE_HIDDEN_RESIDENT: "1" } : {}),
      },
      // backendの終了時に道連れにしない（次回起動時に引き継ぐ）。
      // - Linuxでは xvfb-run 経由でUnityが孫になるため、プロセスグループを作ってまとめて落とせるようにする
      // - ★Windows では Node（libuv）が子をジョブオブジェクトに入れ、親が終わると子も終わらせる。
      //   切り離さないと、開発中に backend が起動し直すたびに常駐の Unity も止まり、20秒かけて
      //   起動し直していた（2026-11-01、検証機 の記録で約20回）。切り離した子はジョブに入らない。
      //   Unity は窓のプログラムなので、切り離しても黒い窓は出ない（windowsHide も付けている）
      // 取り込み・アップロードで別に起動する Unity（process.ts）は切り離さない。生き残ると
      // プロジェクトの錠を握ったまま、次に起動する Unity とぶつかるため（止まった仕事は失敗として知らせる）
      detached: !viaWrapper,
      // Windows の窓ありモードで、Unity の窓を本人の画面に出さない（Linux の Xvfb の代わり）。
      // 出すと起動のたびに一番手前に来てフォーカスを取っていた
      windowsHide: true,
    });

    if (wrapperLogFd !== null) fs.closeSync(wrapperLogFd);
    if (!proc.pid) throw new CodedError("unity_start_failed");
    const launcherPid = proc.pid;
    proc.unref();

    let exited = false;
    proc.on("exit", () => {
      exited = true;
    });
    proc.on("error", () => {
      exited = true;
    });
    // Linux の窓ありは、起動の途中で Input System の確認の窓が出ると、Xvfb の中で誰も押せずに止まる。
    // 起動を待つ間だけ見張って No と答える（`linux-dialogs.ts`。Windows は起動役が答える）
    const stopDialogs =
      isLinux && gui
        ? watchLinuxStartupDialogs(launcherPid, projectPath, (line) => (onLog ? onLog(line) : reportLog("unity", line)))
        : () => {};
    // Windows で adb が固まっていると、Unity は起動の途中で返ってこない（adb-hang.ts）
    const stopAdbWatch = watchAdbHang(logPath, (line) => (onLog ? onLog(line) : reportLog("unity", line)));

    // 待ち受けが立つまでポーリングする。
    // 冷起動は271秒かかった実績があるので既定の上限は長め。
    // 上限を過ぎても、Unityのログが伸びている（読み込みが進んでいる）間は待つ
    const startedAt = Date.now();
    const deadline = startedAt + config.unityDaemon.startupTimeoutMs;
    const hardDeadline = startedAt + config.unityDaemon.startupHardLimitMs;
    let lastBeat = startedAt;
    let lastLogSize = -1;
    let lastProgress = startedAt;
    const stillWaiting = (): boolean => {
      const now = Date.now();
      if (now >= hardDeadline) return false;
      let size = -1;
      try {
        size = fs.statSync(logPath).size;
      } catch {
        // まだ作られていない
      }
      if (size !== lastLogSize) {
        lastLogSize = size;
        lastProgress = now;
      }
      return now < deadline || now - lastProgress < config.unityDaemon.startupStallMs;
    };

    while (stillWaiting()) {
      // 起動できたかの確認と同時に、Unity本体のpidを本人から受け取る
      const unityPid = await ping(port, 1000);
      if (unityPid !== null) {
        const elapsed = Date.now() - startedAt;
        onLog?.(`[UnityDaemon] 起動しました (${(elapsed / 1000).toFixed(1)}秒, port=${port})`);
        reportLog(
          "unity",
          `[UnityDaemon] 起動しました (${(elapsed / 1000).toFixed(1)}秒, pid=${unityPid}, port=${port})`
        );

        const state: DaemonState = {
          port,
          unityPid,
          launcherPid,
          projectPath,
          toolsStamp,
          mode: wantedMode(),
          idleTimer: null,
          freezeTimer: null,
        };
        persist(state);
        stopDialogs();
        stopAdbWatch();
        return state;
      }

      if (exited) break;

      // **待たせている間、何が起きているかを出す。**
      // 冷起動は4分以上かかるので、無言だと止まったようにしか見えない。
      // `onLog` は中でバスにも流れるので、両方やると二重に載る（S5で実測済み）
      if (Date.now() - lastBeat >= STARTUP_HEARTBEAT_MS) {
        lastBeat = Date.now();
        const secs = Math.round((Date.now() - startedAt) / 1000);
        const line = lastUnityLogLine(logPath);
        const msg = line
          ? `[UnityDaemon] 起動を待っています（${secs}秒） — ${line.slice(0, 120)}`
          : `[UnityDaemon] 起動を待っています（${secs}秒）`;
        if (onLog) onLog(msg);
        else reportLog("unity", msg);
      }

      await new Promise((r) => setTimeout(r, 250));
    }
    stopDialogs();
    stopAdbWatch();

    // 起動に失敗した。レスポンスが存在しないのでUnityのログを見るしかない
    // （dev/done/phase2-unity-error-surfacing/ の仕組みがここで効く）
    forceKill({ unityPid: 0, launcherPid });

    const excerpt = extractUnityLogExcerpt(logPath);

    // **抜粋は onLog だけに任せない。**
    //
    // ここは常駐の起動なので、呼び出し元がジョブとは限らず onLog が無いことがある。
    // その場合、抜粋がどこにも出ないまま「詳細は◯◯を参照」とだけ言うことになる
    // （実際にそうなっていた。dev/done/log-panel/context.md 2章）。
    //
    // **onLog があるときにバスへ直接書いてはいけない。** ジョブ経由の onLog は
    // 中で既にバスへ流しているので、両方やると抜粋が2回出る（実測で発見）。
    // しかも直接書いた分と level が食い違い、片方が「エラーと警告だけ」の
    // 絞り込みから漏れる
    for (const line of excerpt.lines) {
      if (onLog) onLog(line, "error");
      else pushLog("unity", line, "error");
    }
    // 起動役が書いたこと（Unity を起こす前に終わったときの理由など）
    if (wrapperLogPath) {
      let launcher = "";
      try {
        launcher = fs.readFileSync(wrapperLogPath, "utf8").trim();
      } catch {
        /* 無ければ出さない */
      }
      for (const line of launcher.split(/\r?\n/).filter(Boolean).slice(-20)) {
        const l = `[UnityDaemon] 起動役: ${line}`;
        if (onLog) onLog(l, "error");
        else pushLog("unity", l, "error");
      }
    }

    // **ライセンス切れは名指しで返す**（findings.md F0）。
    // 抜粋の中に紛れさせると、「起動しなかった」という他の失敗と区別がつかない。
    // 直し方（Unity Hubを一度開く）が決まっているので、そこまで言い切る
    const license = detectUnityLicenseFailure(logPath);
    if (license) {
      if (license.detail) {
        const line = `[UnityDaemon] ライセンスの紐付けが食い違っています: ${license.detail}`;
        if (onLog) onLog(line, "error");
        else pushLog("unity", line, "error");
      }
      throw new CodedError("unity_license_unbound");
    }

    const waitedSecs = Math.round((Date.now() - startedAt) / 1000);
    const reason = exited
      ? "it exited during startup"
      : Date.now() >= hardDeadline
        ? `the listener did not come up within ${waitedSecs}s`
        : `the listener did not come up within ${waitedSecs}s and the Unity log stopped growing`;

    // コンパイルエラーは直し方が決まっている（壊れたスクリプトを直すか消す）ので、名指しで返す
    if (excerpt.summary && /error CS\d+/.test(excerpt.summary)) throw new CodedError("unity_compile_error", { detail: excerpt.summary });

    throw new DaemonStartupError(
      excerpt.summary
        ? `Could not start the resident Unity (${reason}): ${excerpt.summary}`
        : `Could not start the resident Unity (${reason}). See the Unity log excerpt in the log panel`
    );
  }

  /**
   * 使える常駐を用意する。
   * 生きていて・同じプロジェクトで・同じスクリプトなら再利用し、
   * どれかが違えば落として起動し直す。
   */
  async function ensureDaemon(
    projectPath: string,
    onLog?: OnLog
  ): Promise<DaemonState> {
    // 前の常駐が終了しきる前に起動すると、同じプロジェクトでUnityが2つ動く
    if (stopping) await stopping;

    // 起動処理が進行中なら相乗りする
    if (starting) return starting;

    // 上限で閉じたプロジェクトは、画面で「もう一度開く」と言われるまで起こさない（limit-parked.ts）
    if (!daemon && parkedAt(activeProjectId() ?? "") !== undefined) throw new CodedError("unity_closed_for_limit");

    const toolsStamp = readToolsStamp(projectPath);

    if (daemon) {
      if (!isProcessAlive(daemon.unityPid)) {
        onLog?.("[UnityDaemon] 常駐Unityが終了していたため起動し直します");
        clearIdleTimer();
        clearFreezeTimer();
        daemon = null;
        clearPersisted();
      } else if (daemon.projectPath !== projectPath) {
        await stopUnityDaemon("プロジェクトが切り替わったため");
      } else if (daemon.toolsStamp !== toolsStamp) {
        // バッチモードのUnityはスクリプト変更を検知しないので、
        // 置き直したら再起動しないと古いコードのまま動き続ける
        await stopUnityDaemonSaving("Unity側スクリプトが更新されたため", onLog);
      } else if (daemon.mode !== wantedMode()) {
        // **ここが抜けていた。** `adoptPersisted`（引き継ぎ）はモードを見ていたが、
        // メモリ上の常駐を再利用する分岐は見ていなかったので、設定を切り替えても
        // 既存の batch 常駐を使い続けてしまう
        await stopUnityDaemon(
          `常駐のモードを ${daemon.mode} から ${wantedMode()} へ切り替えるため`
        );
      } else if (
        // ★batch でも Play に入るときはドメインリロードが起きて応答しなくなる（実測14秒）。
        //   猶予を GUI だけにしていたので、Play に入った直後の要求で常駐を殺していた
        Date.now() - lastAnsweredAt > SKIP_PING_MS &&
        !(await pingWithReloadGrace(daemon.port, daemon.unityPid, onLog))
      ) {
        // プロセスは生きているが応答しない。
        // ここで確かめておかないと、本処理のタイムアウトまで待つことになる。
        // 往復は数ミリ秒なので、毎回確認しても実用上の負担にならない。
        //
        // **GUIではドメインリロード中も応答しない**ので、そのときだけ猶予を置く。
        // 猶予無しだと、Unityが自分で再コンパイルするたびに殺すことになる
        onLog?.("[UnityDaemon] 常駐Unityが応答しないため起動し直します");
        await stopUnityDaemon("応答しなくなったため");
      } else {
        return daemon;
      }
    }

    // ★今のプロジェクトでなければ起こさない。切り替える直前に始まった仕事が、止めたばかりの
    //   前のプロジェクトの常駐を起こしていた（起動に 25 秒かけ、次の仕事ですぐ止めた）
    if (getCurrentProject()?.path !== projectPath) throw new CodedError("project_switched");

    starting = (async () => {
      const adopted = await adoptPersisted(projectPath, toolsStamp, wantedMode());
      return adopted ?? (await launch(projectPath, toolsStamp, onLog));
    })();

    try {
      daemon = await starting;
      scheduleIdleShutdown();
      scheduleFreezeWatch();
      return daemon;
    } finally {
      starting = null;
    }
  }

  /**
   * 常駐Unityを終了させる。
   *
   * プロジェクトを外から書き換える操作（git pull・ファイル操作・VPM操作）の後にも
   * 呼ぶ。常駐はAssetDatabaseを抱えたままなので、外部での変更を知らないため。
   */
  /**
   * ★未保存のシーンを保存してから止める（保存の前に操作履歴へ控えを取るので戻せる）。
   *
   * 使うのは「このあとプロジェクトの中身を外から書き換えない」止め方だけ（使わずに置いた・
   * スクリプトの入れ替え・プロジェクトの切り替え・新規作成・VPM の変更の前）。
   * **git のチェックアウトや pull、ファイルの書き換えの後には使わない。** 書き換わった
   * シーンを、メモリに残っている古い中身で上書きしてしまう
   */
  /** 常駐が生きていれば、未保存のシーンを保存する（止めない）。アップロードを写しで走らせる前に使う */
  /**
   * 保存に使う常駐。★backend を起動し直したあとは、次の仕事で引き継ぐまで `daemon` が空のままで、
   * 保存せずに止めていた（立てる数の上限の見張りが、引き継いでいない常駐を一番古いとみなして止め、
   * 未保存のシーンを捨てた。写しで上げる前の保存も何もしなかった。2026-11-15 のレビュー）。
   * 引き継ぎの記録にある生きている常駐も使う
   */
  function liveForSave(): DaemonState | null {
    if (daemon && isProcessAlive(daemon.unityPid)) return daemon;
    return readPersistedDaemon();
  }

  async function saveDirtyScenesNow(onLog?: OnLog): Promise<void> {
    const target = liveForSave();
    if (target) await saveDirtyScenesBeforeStop(target, onLog);
  }

  async function stopUnityDaemonSaving(reason: string, onLog?: OnLog): Promise<void> {
    const target = liveForSave();
    if (target) await saveDirtyScenesBeforeStop(target, onLog);
    await stopUnityDaemon(reason);
  }

  function stopUnityDaemon(reason?: string): Promise<void> {
    // すでに終了処理中なら相乗りする
    if (stopping) return stopping;

    // **メモリ上の参照が無くても、動いているUnityは動いている。**
    //
    // backendを起動し直すと（`tsx watch` の再起動も含む）`daemon` は空になるが、
    // Unityはプロジェクトのロックを握ったまま生き続ける。ここで
    // 「参照が無い＝落とすものが無い」と判断して**記録だけ消して帰る**と、
    // 生きているUnityが誰からも把握されない孤児になる。
    //
    // その次に常駐が要る操作が来ると、`adoptPersisted` は消えた記録を読めず
    // 新しいUnityを起動し、Unityは
    // 「It looks like another Unity instance is running with this project open」で
    // **`abort()` する**。macOSはこれをクラッシュとして記録するので、
    // 以降Unityを開くたびに「前回異常終了しました」のダイアログが出る
    // （2026-08-14に実測。`findings.md` 17章）。
    const target = daemon ?? readPersistedDaemon();
    // 終了を待っている間に「使える常駐がある」と誤解されないよう、
    // 参照と状態ファイルは同期的に消す
    daemon = null;
    clearPersisted();

    if (!target) return Promise.resolve();
    if (target.idleTimer) clearTimeout(target.idleTimer);
    if (target.freezeTimer) clearInterval(target.freezeTimer);

    reportLog(
      "unity",
      `[UnityDaemon] 終了させます${reason ? `（${reason}）` : ""} (pid=${target.unityPid})`
    );

    // ★GUI常駐は「跨いで持つ状態」を抱えている（L3。開いたEditorWindow・Selection・
    // 未保存のシーン変更）。落とせば全部消えるが、**呼び出し元の多くは
    // `void stopUnityDaemon(...)` の投げっぱなし**で、ユーザーには何も伝わらない。
    //
    // 消える経路はアップロードだけではない。ファイルを1本書き換えただけでも、
    // git pull でも、アイドル10分でも落ちる。だから告知はここ1箇所で持つ
    stopping = (async () => {
      if (target.mode === "gui") {
        // 何を捨てるのかを、落とす前に名指しで言う。
        // **`dirtyScenes` が空でも「安全」とは言わない。** シーンに変更が出ていても
        // `isDirty` が False のままになる経路が実在する（NDMFのbake後。F3）
        const st = await daemonStatus(target.port, 2000);
        reportLog(
          "unity",
          "[UnityDaemon] GUI常駐だったため、開いていたエディタウィンドウと選択状態は失われます。" +
            (st?.dirtyScenes
              ? `**未保存の変更があるシーン: ${st.dirtyScenes}** も破棄されます`
              : "未保存のシーン変更があれば破棄されます"),
          st?.dirtyScenes ? "warn" : "info"
        );

        // **鼓動が止まっているなら `/shutdown` は届かない。**
        // `/shutdown` はフラグを立てるだけで、実際に終わらせるのはメインスレッドの
        // ポンプ。そのポンプが止まっているのだから、下の正常終了は必ず15秒待って
        // 空振りする。固まっていると分かっている場合はその15秒を省く
        if (st && st.lastTickAgoMs > 5000) {
          reportLog(
            "unity",
            `[UnityDaemon] メインスレッドが止まっているため正常終了は試みません (pid=${target.unityPid})`,
            "warn"
          );
          forceKill(target);
          return;
        }
      }

      // まずは正常終了を試みる（/shutdown → EditorApplication.Exit(0)）
      try {
        await requestDaemon(target.port, "/shutdown", {}, 5000);
      } catch {
        // 応答が無くても構わない。下で終了を待って、駄目なら強制終了する
      }

      const deadline = Date.now() + 15000;
      while (Date.now() < deadline) {
        if (!isProcessAlive(target.unityPid)) {
          // Unityは落ちた。xvfb-run と Xvfb が取り残されないよう念のため掃除する
          forceKill({ unityPid: 0, launcherPid: target.launcherPid });
          return;
        }
        await new Promise((r) => setTimeout(r, 200));
      }

      reportLog(
        "unity",
        `[UnityDaemon] 正常終了しなかったため強制終了します (pid=${target.unityPid})`,
        "warn"
      );
      forceKill(target);
    })();

    return stopping.finally(() => {
      stopping = null;
    });
  }

  /** 常駐Unityが動いているか（プレビューのメタ情報表示用） */
  function isDaemonRunning(): boolean {
    return daemon !== null && isProcessAlive(daemon.unityPid);
  }

  /**
   * 画面上部のバーに出す常駐の状態。
   *
   * 起動には20秒ほどかかり、その間はプレビューもInspectorも待たされる。
   * 「今なぜ遅いのか」がユーザーに分かるよう `starting` を独立した状態にしている。
   *
   * workerは `index.ts` から同一プロセスで起動しているので、APIルートから
   * このモジュールの状態がそのまま見える（別プロセスなら状態ファイル経由が要る）。
   */
  /**
   * 動いている常駐の待ち受けポート（このプロジェクトのもの）。起動中・終了中・別のプロジェクトなら null。
   * Scene・Game の配信がつなぎっぱなしの線（`/preview-stream`、frame-stream.ts）を張るのに使う
   */
  function liveDaemonPort(projectPath: string): number | null {
    if (!daemon || starting || stopping) return null;
    if (daemon.projectPath !== projectPath || !isProcessAlive(daemon.unityPid)) return null;
    return daemon.port;
  }

  function getDaemonStatus(): DaemonStatus {
    if (stopping) return { state: "stopping" };
    if (starting) return { state: "starting" };
    if (daemon && isProcessAlive(daemon.unityPid)) {
      return { state: "running", projectPath: daemon.projectPath, mode: daemon.mode, pid: daemon.unityPid };
    }
    // ★backend を起動し直した直後は、生きている常駐をまだ引き継いでいない（次の仕事で引き継ぐ）。
    //   その間「止まっている」と言うと嘘になる（実際に動いているのに「Unity: stopped」と出た）
    const persisted = readPersistedDaemon();
    if (persisted) {
      return {
        state: "running",
        projectPath: persisted.projectPath,
        mode: persisted.mode,
        pid: persisted.unityPid,
      };
    }
    return { state: "stopped" };
  }

  /**
   * 「Unityに届いていないことが確実」な失敗かを見分ける（D20）。
   *
   * 接続を拒否された・そもそも繋がらなかった場合は、Unity側は何もしていない。
   * この場合だけは、冪等でない処理でも起動し直して再試行してよい。
   *
   * 逆に、繋がった後のタイムアウトや切断は「向こうで動いているかもしれない」
   * ので再試行してはいけない
   */
  function neverReachedUnity(e: unknown): boolean {
    const codes = new Set(["ECONNREFUSED", "ENOENT", "EHOSTUNREACH", "ENETUNREACH"]);
    let cur: unknown = e;
    for (let depth = 0; cur && depth < 5; depth++) {
      const code = (cur as { code?: unknown }).code;
      if (typeof code === "string" && codes.has(code)) return true;
      cur = (cur as { cause?: unknown }).cause;
    }
    return false;
  }

  async function runOnce(
    job: DaemonJob,
    projectPath: string,
    onLog?: OnLog
  ): Promise<DaemonRunResponse> {
    const tEnsure = performance.now();
    const state = await ensureDaemon(projectPath, onLog);
    perfRecord("unity", "ensureDaemon", performance.now() - tEnsure);
    const tRun = performance.now();
    requestsInFlight++;
    let res: DaemonRunResponse;
    try {
      res = await requestDaemon<DaemonRunResponse>(
        state.port,
        "/run",
        { method: job.method, args: job.args },
        config.unityDaemon.requestTimeoutMs
      );
    } finally {
      requestsInFlight--;
    }
    perfRecord("unity", job.method.replace(/^UnibridgeTools\./, ""), performance.now() - tRun);
    lastAnsweredAt = Date.now();
    if (!job.passive) scheduleIdleShutdown();
    return res;
  }

  /**
   * 常駐Unityで1つの処理を実行する。
   * 接続に失敗した場合（常駐が死んでいた・応答しなくなった）だけ、
   * 1回だけ起動し直して再試行する。
   */
  /** 常駐の応答をログに流し、失敗なら投げる */
  function reportDaemonResult(job: DaemonJob, res: DaemonRunResponse, onLog?: OnLog): void {
    const logs = res.logs ?? [];
    for (const line of logs) onLog?.(line);
    onLog?.(`[UnityDaemon] ${job.method} 完了 (${res.elapsedMs}ms)`);

    if (!res.ok) {
      // Unity 側が取り決めの形（UnibridgeError）で理由を書いていれば、画面が訳せる失敗にする
      // ★取り決めの前置き（stale_view: など）は backend が e.message で見分けるので、こちらを優先する
      //   （先に別の ub: のエラー行を書いてから stale で落ちた、という順でも分かれ道に届くように）
      const coded = logs.some((l) => /stale_view:|stale_generation:|needs-gui/.test(l)) ? null : unityCodedError(logs);
      if (coded) throw coded;
      // 失敗の原因はレスポンスに載っている（ログファイルを漁る必要がない）
      const summary = logs.find((l) => l.includes("failed") || l.startsWith("[Error]"));
      throw new Error(
        summary
          ? `Unity failed to run the operation: ${summary}`
          : `Unity failed to run the operation (exitCode=${res.exitCode})`
      );
    }
  }

  /**
   * 常駐の Play の状態（"edit" / "entering" / "playing" / "exiting"）と一時停止。
   * 常駐が無ければ edit。応答が無い（Play に入る読み込み直しの最中など）なら null
   */
  async function getDaemonPlayState(): Promise<{ playState: string; paused: boolean } | null> {
    if (!daemon || !isProcessAlive(daemon.unityPid)) return { playState: "edit", paused: false };
    const st = await sharedDaemonStatus(daemon.port);
    return st ? { playState: st.playState, paused: st.paused } : null;
  }

  /**
   * NDMF（Modular Avatar など）のプレビューが組み上がるまで待つ（最大 maxMs）。待った時間を返す。
   * ★書き換えの直後に撮ると、作り直しの途中の絵（MA の効き目が抜けた素の姿）になった。作り直しは Unity の
   *   メインスレッドが空いている間に進むので、撮る依頼の前に依頼の外で待つ。常駐が無い・古い Unity 側
   *   スクリプト・NDMF の無いプロジェクトでは待たない
   */
  async function waitNdmfPreview(maxMs: number): Promise<number> {
    const t0 = Date.now();
    while (daemon && isProcessAlive(daemon.unityPid)) {
      const st = await daemonStatus(daemon.port, 1500);
      if (!st || st.ndmfPreview !== "building") break;
      if (Date.now() - t0 >= maxMs) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    return Date.now() - t0;
  }

  /**
   * プロジェクトの今のビルド対象（Unity の BuildTarget の名前。StandaloneWindows64・Android・iOS など）。
   * 常駐が居ない・古い Unity 側スクリプトで分からなければ null
   */
  async function getDaemonActiveBuildTarget(): Promise<string | null> {
    if (!daemon || !isProcessAlive(daemon.unityPid)) return null;
    const st = await sharedDaemonStatus(daemon.port);
    return st?.activeBuildTarget || null;
  }

  /** 開いているダイアログ（無ければ・分からなければ null） */
  async function getDaemonDialog(): Promise<UnityDialog | null> {
    if (!daemon || !isProcessAlive(daemon.unityPid)) return null;
    const st = await sharedDaemonStatus(daemon.port);
    return st?.dialog ?? null;
  }

  /** 画面のダイアログで押されたボタンを Unity に渡す。開いていなければ false */
  async function answerDaemonDialog(index: number): Promise<boolean> {
    if (!daemon || !isProcessAlive(daemon.unityPid)) return false;
    try {
      const r = await requestDaemon<{ ok: boolean }>(daemon.port, "/answer-dialog", { index }, 4000);
      return r.ok === true;
    } catch {
      return false;
    }
  }

  /** 常駐がモーダルの入れ子ループの中に居るか（居なければ・分からなければ false） */
  async function isDaemonInModal(): Promise<boolean> {
    if (!daemon || !isProcessAlive(daemon.unityPid)) return false;
    const st = await sharedDaemonStatus(daemon.port);
    return st?.inModal === true;
  }

  async function runViaDaemon(
    job: DaemonJob,
    projectPath: string,
    onLog?: OnLog
  ): Promise<void> {
    // ★モーダル中の窓操作だけは**直列化を飛ばす**（`DaemonJob.modalPassthrough`）。
    //   `chain` の先頭にはモーダルを開いた要求が居座っており、待つと永遠に来ない。
    //   Unity側でも通すのは同じ3つだけなので、他の処理を追い越すことはない
    const passThrough = async () => {
      const res = await runOnce(job, projectPath, onLog);
      reportDaemonResult(job, res, onLog);
    };
    if (job.modalPassthrough && (await isDaemonInModal())) return passThrough();

    // リクエストを直列化する（Unity側もメインスレッドで1件ずつ処理する）
    const task = async () => {
      let res: DaemonRunResponse;
      try {
        res = await runOnce(job, projectPath, onLog);
      } catch (e) {
        // 起動そのものの失敗は再試行しても同じなので、そのまま投げる。
        // CodedError は原因を特定できた失敗（ライセンス切れ・プロジェクトが
        // 他のUnityに開かれている等）なので、同じくもう一度やっても変わらない
        if (e instanceof DaemonStartupError || e instanceof CodedError) throw e;

        // ★Play に入る・抜けるときのドメインリロードで、送ってあった要求の通信が切れる（常駐は生きている）。
        //   これを「応答しなくなった」として常駐を殺していた（GUI でも batch でも、画面が窓を取りに行って
        //   いる最中に Play を押すと起きた）。生きていて読み込み直しのあと戻ってくるなら殺さない
        if (daemon && isProcessAlive(daemon.unityPid)) {
          const back = await pingWithReloadGrace(daemon.port, daemon.unityPid, onLog);
          if (back !== null) {
            if (job.idempotent === true || neverReachedUnity(e)) {
              res = await runOnce(job, projectPath, onLog);
              reportDaemonResult(job, res, onLog);
              return;
            }
            throw e;
          }
        }

        // **届いた可能性がある処理を、勝手にもう一度実行しない**（D20）。
        // 繋がらなかったことが確実な場合か、2回実行しても同じ処理だけ再試行する
        const safeToRetry = neverReachedUnity(e) || job.idempotent === true;
        if (!safeToRetry) {
          onLog?.(
            `[UnityDaemon] 常駐との通信に失敗しました。${job.method} は` +
              `Unity側で実行された可能性があるため、再試行しません: ${e}`
          );
          await stopUnityDaemon("応答しなくなったため");
          throw e;
        }

        onLog?.(`[UnityDaemon] 常駐との通信に失敗しました。起動し直して再試行します: ${e}`);
        await stopUnityDaemon("応答しなくなったため");
        res = await runOnce(job, projectPath, onLog);
      }

      reportDaemonResult(job, res, onLog);
    };

    // 待っている間にダイアログが開いたら、列を抜ける（`modal-queue.ts`）
    const queued = enqueueWithModal(
      chain,
      task,
      job.modalPassthrough
        ? { inModal: isDaemonInModal, onModal: passThrough }
        : job.failInModal
          ? { inModal: isDaemonInModal, onModal: () => Promise.reject(new CodedError("unity_in_modal")) }
          : undefined,
    );
    chain = queued.chain;
    return queued.done;
  }

  return {
    saveDirtyScenesNow,
    getWantedMode,
    setModeOverride,
    setBuildTargetOverride,
    editorScriptPath,
    escapeDaemonModal,
    getDaemonDirtyScenes,
    getDaemonDirtyScenesDetail,
    stopUnityDaemonSaving,
    stopUnityDaemon,
    isDaemonRunning,
    liveDaemonPort,
    getDaemonStatus,
    getDaemonPlayState,
    waitNdmfPreview,
    getDaemonActiveBuildTarget,
    getDaemonDialog,
    answerDaemonDialog,
    isDaemonInModal,
    runViaDaemon,
  };
}

type CreateDaemonInstance = ReturnType<typeof createDaemon>;
const instances = new Map<string, CreateDaemonInstance>();

/** 今の要求のプロジェクトの実体（無ければ作る）で fn を動かす。中の非同期の続きもそのプロジェクトのものになる */
function inProject<T>(fn: (i: CreateDaemonInstance) => T): T {
  const key = activeProjectId() ?? "";
  let inst = instances.get(key);
  if (!inst) {
    inst = key ? runInProject(key, () => createDaemon()) : createDaemon();
    instances.set(key, inst);
  }
  const target = inst;
  lastUsed.set(key, Date.now());
  return key ? runInProject(key, () => fn(target)) : fn(target);
}

/** 実体を最後に使った（画面が様子を聞いた・仕事を頼んだ）時刻。立てる数の上限で古い方から止める */
const lastUsed = new Map<string, number>();
export function daemonLastUsed(key: string): number {
  return lastUsed.get(key) ?? 0;
}

/**
 * そのプロジェクトの常駐が動いているかを、使った時刻を付けずに覗く（立てる数の上限の見張り用）。
 * ★見張りが inProject を通して聞いていたので、15 秒ごとに全部の常駐を「使った」にしてしまい、
 *   一番長く使われていないものではなく、並びの先頭（本人が使っていたもの）を止めていた
 */
export function peekDaemonRunning(key: string): boolean {
  return peekDaemonStatus(key).state === "running";
}

/** そのプロジェクトの常駐の様子を、使った時刻を付けずに覗く（右上の一覧で Unity ごとに出す） */
export function peekDaemonStatus(key: string): DaemonStatus {
  let inst = instances.get(key);
  if (!inst) {
    // backend を起動し直した後、まだ誰も触れていない（引き継ぐ記録だけがある）常駐
    inst = runInProject(key, () => createDaemon());
    instances.set(key, inst);
  }
  const target = inst;
  return runInProject(key, () => target.getDaemonStatus());
}

/** 実体のあるプロジェクトの id（まだ一度も使っていないプロジェクトは入らない） */
export function createDaemonKeys(): string[] {
  return [...instances.keys()].filter((k) => k !== "");
}

export function getWantedMode(...args: Parameters<CreateDaemonInstance["getWantedMode"]>): ReturnType<CreateDaemonInstance["getWantedMode"]> {
  return inProject((i) => i.getWantedMode(...args));
}

export function setModeOverride(...args: Parameters<CreateDaemonInstance["setModeOverride"]>): ReturnType<CreateDaemonInstance["setModeOverride"]> {
  return inProject((i) => i.setModeOverride(...args));
}

export function setBuildTargetOverride(...args: Parameters<CreateDaemonInstance["setBuildTargetOverride"]>): ReturnType<CreateDaemonInstance["setBuildTargetOverride"]> {
  return inProject((i) => i.setBuildTargetOverride(...args));
}

export function editorScriptPath(...args: Parameters<CreateDaemonInstance["editorScriptPath"]>): ReturnType<CreateDaemonInstance["editorScriptPath"]> {
  return inProject((i) => i.editorScriptPath(...args));
}

export function escapeDaemonModal(...args: Parameters<CreateDaemonInstance["escapeDaemonModal"]>): ReturnType<CreateDaemonInstance["escapeDaemonModal"]> {
  return inProject((i) => i.escapeDaemonModal(...args));
}

export function getDaemonDirtyScenes(...args: Parameters<CreateDaemonInstance["getDaemonDirtyScenes"]>): ReturnType<CreateDaemonInstance["getDaemonDirtyScenes"]> {
  return inProject((i) => i.getDaemonDirtyScenes(...args));
}

export function getDaemonDirtyScenesDetail(...args: Parameters<CreateDaemonInstance["getDaemonDirtyScenesDetail"]>): ReturnType<CreateDaemonInstance["getDaemonDirtyScenesDetail"]> {
  return inProject((i) => i.getDaemonDirtyScenesDetail(...args));
}

export function saveDirtyScenesNow(...args: Parameters<CreateDaemonInstance["saveDirtyScenesNow"]>): ReturnType<CreateDaemonInstance["saveDirtyScenesNow"]> {
  return inProject((i) => i.saveDirtyScenesNow(...args));
}

export function stopUnityDaemonSaving(...args: Parameters<CreateDaemonInstance["stopUnityDaemonSaving"]>): ReturnType<CreateDaemonInstance["stopUnityDaemonSaving"]> {
  return inProject((i) => i.stopUnityDaemonSaving(...args));
}

export function stopUnityDaemon(...args: Parameters<CreateDaemonInstance["stopUnityDaemon"]>): ReturnType<CreateDaemonInstance["stopUnityDaemon"]> {
  return inProject((i) => i.stopUnityDaemon(...args));
}

export function isDaemonRunning(...args: Parameters<CreateDaemonInstance["isDaemonRunning"]>): ReturnType<CreateDaemonInstance["isDaemonRunning"]> {
  return inProject((i) => i.isDaemonRunning(...args));
}

export function liveDaemonPort(...args: Parameters<CreateDaemonInstance["liveDaemonPort"]>): ReturnType<CreateDaemonInstance["liveDaemonPort"]> {
  return inProject((i) => i.liveDaemonPort(...args));
}

export function getDaemonStatus(...args: Parameters<CreateDaemonInstance["getDaemonStatus"]>): ReturnType<CreateDaemonInstance["getDaemonStatus"]> {
  return inProject((i) => i.getDaemonStatus(...args));
}

export function waitNdmfPreview(...args: Parameters<CreateDaemonInstance["waitNdmfPreview"]>): ReturnType<CreateDaemonInstance["waitNdmfPreview"]> {
  return inProject((i) => i.waitNdmfPreview(...args));
}
export function getDaemonPlayState(...args: Parameters<CreateDaemonInstance["getDaemonPlayState"]>): ReturnType<CreateDaemonInstance["getDaemonPlayState"]> {
  return inProject((i) => i.getDaemonPlayState(...args));
}

export function getDaemonActiveBuildTarget(...args: Parameters<CreateDaemonInstance["getDaemonActiveBuildTarget"]>): ReturnType<CreateDaemonInstance["getDaemonActiveBuildTarget"]> {
  return inProject((i) => i.getDaemonActiveBuildTarget(...args));
}

export function getDaemonDialog(...args: Parameters<CreateDaemonInstance["getDaemonDialog"]>): ReturnType<CreateDaemonInstance["getDaemonDialog"]> {
  return inProject((i) => i.getDaemonDialog(...args));
}

export function answerDaemonDialog(...args: Parameters<CreateDaemonInstance["answerDaemonDialog"]>): ReturnType<CreateDaemonInstance["answerDaemonDialog"]> {
  return inProject((i) => i.answerDaemonDialog(...args));
}

export function isDaemonInModal(...args: Parameters<CreateDaemonInstance["isDaemonInModal"]>): ReturnType<CreateDaemonInstance["isDaemonInModal"]> {
  return inProject((i) => i.isDaemonInModal(...args));
}

export function runViaDaemon(...args: Parameters<CreateDaemonInstance["runViaDaemon"]>): ReturnType<CreateDaemonInstance["runViaDaemon"]> {
  return inProject((i) => i.runViaDaemon(...args));
}
