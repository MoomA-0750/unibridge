import { execFileSync, spawn, type ChildProcess } from "child_process";
import { watchAdbHang } from "./adb-hang.js";
import { cacheServerArgs } from "./cache-server.js";
import fs from "fs";
import os from "os";
import path from "path";
import { StringDecoder } from "string_decoder";
import { config } from "../config.js";
import { wrapForHiddenDesktop } from "./windows-hidden.js";
import { watchLinuxStartupDialogs } from "./linux-dialogs.js";
import { reportLog, type OnLog } from "../logs/bus.js";
import { projectSwitchSettled, requireCurrentProjectPath } from "../projects/manager.js";
import { describeSyncResult, readScriptStates, syncEditorScripts } from "../projects/editor-scripts.js";
import { graphicsApiArg } from "./graphics.js";
import { extractUnityLogExcerpt } from "./log.js";
import { unityCodedError } from "./coded-error.js";
import { CodedError } from "../api-errors.js";
import {
  editorScriptPath,
  isDaemonRunning,
  runViaDaemon,
  stopUnityDaemon,
  stopUnityDaemonSaving,
} from "./daemon.js";
import { activeProjectId, runInProject } from "../projects/scope.js";

// 従来ここに定義していたが、常駐の起動失敗時にも使うため log.ts へ移した。
// 既存の import 経路を壊さないよう再エクスポートする
export { extractUnityLogExcerpt } from "./log.js";
export { stopUnityDaemon } from "./daemon.js";

export type UnityJobOptions = {
  /** 実行するメソッド名（例: "UnibridgeTools.DumpHierarchy"） */
  executeMethod: string;
  /** 追加の引数（["-scenePath", "Assets/x.unity"] の形式） */
  extraArgs?: string[];
  /**
   * 2回実行しても結果が変わらない処理か（D20）。
   * 既定は false（安全側）。読み取り専用の処理にだけ true を付ける。
   * 詳細は `unity/daemon.ts` の DaemonJob.idempotent を参照
   */
  idempotent?: boolean;
  /**
   * 無操作の計時を始め直さない（画面が見ているだけの読み出し。Console の読み出しなど）。
   * 付けないと、開いておくだけで常駐がいつまでも止まらない
   */
  passive?: boolean;
  /** @see DaemonJob.failInModal（常駐の時だけ効く） */
  failInModal?: boolean;
  /**
   * true の場合、常駐を使わず毎回Unityを起動し直す。
   *
   * AssetDatabase.Refresh() を呼ぶ処理（FBX・unitypackageのインポート）向け。
   * ドメインリロードで常駐の待ち受けが飛ぶうえ、インポート後のプロジェクト状態を
   * 常駐が知らないままになるため、素直に起動し直す方が確実。
   */
  requiresFreshDomain?: boolean;
  /**
   * requiresFreshDomain で常駐を止める前に、未保存のシーンを保存する（保存の前に操作履歴へ控えを取る）。
   * ★取り込み（unitypackage・fbx）は常駐を止めて起動し直すので、付けないと未保存のシーンの変更を
   *   黙って捨てていた。プロジェクトのシーンを外から書き換える処理（git など）には付けない
   */
  saveDirtyScenesFirst?: boolean;
  /**
   * true の場合、batchmodeではなくGUIモード（Xvfb上の本物のエディタ）で起動する。
   *
   * VRChat SDKのアバターのバリデーションがSDKパネルのOnGUI前提で書かれており、
   * batchmodeではアセットバンドルを作り終えてからNREになる。また他社のエディタ拡張が
   * batchmodeで使えない EditorStyles を静的初期化子で触っていると、その拡張の
   * NDMFパスが道連れで全滅してビルドが中断する（dev/done/phase3-vrchat-upload/ の罠1・4）。
   *
   * Linux/Windowsではこのモードで -force-vulkan が使えない（XvfbがDRI3非対応で
   * "MESA: vulkan: No DRI3 support detected" になり起動自体が失敗する）ため
   * -force-glcore にする。**既存のプレビュー撮影はbatchmode + -force-vulkan のままでよい。**
   * macOSはGUI・バッチともMetal（`graphics.ts` を参照）。
   */
  requiresGui?: boolean;
  /**
   * true の場合 -quit を付けない。
   *
   * asyncな処理（アップロード）は -executeMethod が即座に戻るため、-quit を付けると
   * 継続が走る前にUnityが終了してしまう。この場合Unity側が自分で
   * EditorApplication.Exit を呼んで終わる。
   */
  selfExits?: boolean;
  /** @see DaemonJob.modalPassthrough（常駐の時だけ効く） */
  modalPassthrough?: boolean;
  /**
   * 別の Unity（アップロード・取り込み）が動いている間は、終わるのを待たずに
   * `editor_window_unity_busy` で断る。Scene の配信の1コマ用（待つと数分〜十数分、
   * 画面の接続を1本握ったまま止まっていた）
   */
  failIfBusy?: boolean;
  /**
   * Unityの -buildTarget（"Win64" / "Android" / "iOS"）。
   * プラットフォームのループはbackendが持ち、Unityは1プロセス1プラットフォーム
   * （プロセス内で切り替えるとドメインリロードでasyncの継続が消える）。
   */
  buildTarget?: string;
  /** Unityのログ出力先（既定: <screenshotDir>/unity.log） */
  logPath?: string;
  /**
   * 実行中のUnityログのうち `[Unibridge...]` で始まる行を onLog へ流す。
   *
   * -logFile を指定したUnityは標準出力に何も出さないので、進捗をブラウザ（SSE）へ
   * 届けるにはログファイルを追いかけるしかない。Unityのログは数千行あるため
   * 自前のタグが付いた行だけを拾う。
   */
  streamUnityLog?: boolean;
  /** これを超えたらUnityを強制終了する（既定: 無制限） */
  timeoutMs?: number;
  /**
   * 0以外の終了コードで reject せず、そのまま返す。
   *
   * アップロードは「同意フラグが無いので中止」のような**正常な失敗**でも
   * exit 1 になり、理由は結果JSONに入っている。例外にしてしまうとそれが読めない。
   */
  tolerateNonZeroExit?: boolean;
};

export type UnityRunResult = {
  /** Unityの終了コード（取得できなかった場合は -1） */
  exitCode: number;
  /** timeoutMs を超えてbackendが強制終了したか */
  timedOut: boolean;
};

/**
 * スクリプトのコンパイルエラーで、Unity がこちらの処理を始められなかった。
 * message の先頭にエラーの1行目（「ファイル(行,列): error CSxxxx: …」）を入れる
 */
export class UnityCompileError extends Error {
  constructor(readonly errors: string[]) {
    super(
      `Unity could not run the job because scripts have compile errors: ${errors[0]}` +
        (errors.length > 1 ? ` (and ${errors.length - 1} more)` : "")
    );
    this.name = "UnityCompileError";
  }
}

/** 使い捨ての Unity が何をしているか。画面はこれで「Unity は○○中」と出す（エラーにはしない） */
export type UnityActivity = "upload" | "check" | "fix" | "vrchat" | "import" | "other";

// ---------------------------------------------------------------------------
// Unity を起こして仕事を頼む実体（プロジェクトごと）
// ★このファイルの状態（下の let など）はプロジェクトごとに持つ。中身を createUnityRunner() で包み、
//   書き出す関数は、今の要求のプロジェクト（projects/scope.ts）の実体へ回す。
//   1つだけ持っていた頃は、別のプロジェクトを開くとこの状態を入れ替えていた（前の Unity を止めていた）
// ---------------------------------------------------------------------------
function createUnityRunner() {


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
  /** 使い捨ての Unity が呼んでいるメソッド（何で忙しいかを画面に出すため） */
  let runningMethod: string | null = null;

  /**
   * `-executeMethod` で呼ぶクラスの .cs を、配布元と同じ中身に揃えてから先へ進む。
   *
   * プロジェクト選択時にも揃えているが、ここでも見る。**選択は一度きりでも
   * backendの再起動やスクリプトの更新はその後に起きる**ので、ここを最後の砦にする。
   * 中身が同じなら書かないので、揃っている限り数ミリ秒で通過する。
   *
   * 揃えられなかった場合はUnityを起こさずに止める。置き忘れていると、Unityは
   * **正常に起動しきったうえで**クラスが見つからずに終了し、常駐は待ち受けが
   * 立たないまま起動失敗と判定される。その頃には20〜30秒経っており、
   * Unityのログに残る原因は
   *
   *   executeMethod class 'UnibridgeTools' could not be found.
   *
   * の1行だけだった（実際にこれで詰まった）。
   */
  function requireEditorScript(projectPath: string, executeMethod: string): void {
    const className = executeMethod.split(".")[0];
    const scriptPath = editorScriptPath(projectPath, className);

    // **揃っていれば配置し直さない。** 配置は git の追跡の確認で git を起動する（Windows では
    // 1回 0.2 秒ほど）。Unity を呼ぶたびに backend ごと止まり、Scene の配信が1秒に1枚弱しか
    // 出ていなかったことがある。突き合わせは大きさと更新時刻を見るだけなので数ms
    if (Object.values(readScriptStates(projectPath)).every((s) => s === "up-to-date")) return;

    const result = syncEditorScripts(projectPath);
    const summary = describeSyncResult(result);
    if (summary) reportLog("unity", `[Unity] Unity scripts: ${summary}`);

    if (fs.existsSync(scriptPath)) return;

    const failure = result.failed.find((f) => f.name === `${className}.cs`);
    const extra =
      className === "UnibridgeUpload"
        ? " (it is required for uploading to VRChat)"
        : " (it is required for every operation that uses Unity)";

    throw new Error(
      `Could not place ${className}.cs into the project${extra}: ` +
        `${scriptPath}` +
        (failure ? ` (reason: ${failure.reason})` : "")
    );
  }

  /**
   * 起動し直す方式で Unity を動かしている最中か（その間は常駐を起こさない）。
   *
   * ★常駐を止めてから別の Unity を起動するまでの間に、画面（Inspector の窓など）が
   *   常駐を起こし直すと、起動する Unity が「同じプロジェクトを開いている Unity がある」で
   *   落ちていた（アバターの一覧を取る仕事で実際に起きた。アップロードも同じ形）
   */
  let freshRun: Promise<unknown> | null = null;
  /** freshRun が呼んでいるメソッド（`spawnedUnityActivity`） */
  let freshMethod: string | null = null;

  /**
   * 常駐を使っている最中の呼び出し（常駐の起動・起動し直しを含む）。
   *
   * ★起動し直す処理は、これが全部終わってから常駐を止める。待たないと、ロック待ちを抜けて
   *   常駐を起動している途中の呼び出しが、起動し直す処理が Unity を立てた後で常駐を立ち上げ
   *   （さらに「スクリプトが更新された」で立て直し）、同じプロジェクトに Unity が2つ立って
   *   検査の Unity が固まった（2026-10-06 に実測。10分待って時間切れ）
   */
  const daemonCalls = new Set<Promise<unknown>>();

  /**
   * Unity で処理を1つ実行する。
   * 常駐へ投げるか、毎回起動するかは options.requiresFreshDomain で決まる。
   */
  async function runUnityJob(
    options: UnityJobOptions,
    onLog?: OnLog
  ): Promise<UnityRunResult> {
    await projectSwitchSettled();
    const projectPath = requireCurrentProjectPath();

    requireEditorScript(projectPath, options.executeMethod);

    // GUIモードは常駐（batchmode）では代替できないので、必ず起動し直す
    const freshDomain = options.requiresFreshDomain === true || options.requiresGui === true;

    if (config.unityDaemon.enabled && !freshDomain) {
      // 別の Unity で動いている間は、終わるのを待ってから常駐を使う
      if (freshRun && options.failIfBusy) {
        throw new CodedError("editor_window_unity_busy", { activity: spawnedUnityActivity() ?? "other" });
      }
      while (freshRun) await freshRun.catch(() => undefined);
      // ↑を抜けてから登録するまでの間に await を挟まないこと（挟むと起動し直す処理とすれ違う）
      const call = runViaDaemon(
        {
          method: options.executeMethod,
          args: options.extraArgs ?? [],
          idempotent: options.idempotent === true,
          modalPassthrough: options.modalPassthrough === true,
          passive: options.passive === true,
          failInModal: options.failInModal === true,
        },
        projectPath,
        onLog
      );
      daemonCalls.add(call);
      try {
        await call;
      } finally {
        daemonCalls.delete(call);
      }
      return { exitCode: 0, timedOut: false };
    }

    // 同一プロジェクトでUnityを2つ起動することはできない（ロックファイル）。
    // 起動し直す方式を使う前に常駐を落とす
    // 前の起動し直す仕事が残っていれば終わるのを待つ（キューは1列だが念のため）
    while (freshRun) await freshRun.catch(() => undefined);
    const run = (async () => {
      // 常駐を使っている最中の呼び出しが終わるのを待つ（新しい呼び出しは freshRun で止まる）
      while (daemonCalls.size > 0) await Promise.allSettled([...daemonCalls]);
      if (options.saveDirtyScenesFirst) await stopUnityDaemonSaving("Unityを起動し直す処理を実行するため", onLog);
      else await stopUnityDaemon("Unityを起動し直す処理を実行するため");
      return await runUnitySpawn(options, projectPath, onLog);
    })();
    freshRun = run;
    freshMethod = options.executeMethod;
    try {
      return await run;
    } finally {
      if (freshRun === run) {
        freshRun = null;
        freshMethod = null;
      }
    }
  }

  /**
   * GUIモードのUnityが裏で起こした Unity Hub を止める。
   *
   * Hub は Unity と同じプロセスグループ（pgid == Unity本体の pid）で、Unity の
   * 起動引数（`-projectPath <このプロジェクト>`）をそのまま持っている。Unity が
   * 終わっても残り、Wayland 上で動くので**本人のデスクトップに出うる**。
   * 引数にこのプロジェクトを持ち、かつグループの親（Unity本体）がもう居ないものだけを落とす。
   * 本人が自分で開いた Hub はこの引数を持たないので巻き込まない
   */
  function stopStrayHub(projectPath: string, onLog?: OnLog): void {
    if (os.platform() !== "linux") return;
    let out: string;
    try {
      out = execFileSync("ps", ["-eo", "pid=,pgid=,args="], { encoding: "utf-8" });
    } catch {
      return;
    }
    const groups = new Set<number>();
    for (const line of out.split("\n")) {
      const m = line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/);
      if (!m) continue;
      const pgid = Number(m[2]);
      const args = m[3];
      if (!args.includes("unityhub-bin") || !args.includes(`-projectPath ${projectPath}`)) continue;
      if (isAlive(pgid)) continue; // Unity本体がまだ居る
      groups.add(pgid);
    }
    for (const pgid of groups) {
      try {
        process.kill(-pgid, "SIGTERM");
        onLog?.(`[Unity] 裏で起動した Unity Hub を止めました (pgid=${pgid})`);
      } catch {
        // もう居ない
      }
    }
  }

  function isAlive(pid: number): boolean {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  }

  // ---------------------------------------------------------------------------
  // 実行中のUnityログを追いかける
  // ---------------------------------------------------------------------------

  /** `[Unibridge...]` で始まる行だけを拾う（Unityのログ本体は数千行あるため） */
  const UNIBRIDGE_LOG_LINE = /^\[Unibridge[A-Za-z]*\]/;

  /**
   * ログファイルの末尾を定期的に読み、新しく増えた行を onLine へ渡す。
   * 戻り値を呼ぶと監視を止め、最後に残っていた分を読み切る。
   */
  /** これを超えたログは、同じエラーを書き続けて先へ進んでいないとみなす（ふつうのアップロードは 100MB に届かない） */
  const LOG_LIMIT_BYTES = 1024 * 1024 * 1024;

  function tailUnityLog(
    logPath: string,
    onLine: (line: string) => void,
    /** 絞り込む前の全行（コンパイルエラーの見張り用） */
    onAnyLine?: (line: string) => void,
    /** ログが LOG_LIMIT_BYTES を超えたとき（同じエラーを毎コマ書き続けている） */
    onTooLarge?: (bytes: number) => void,
    /** ここから読む（消せなかった前回のログの分） */
    startAt = 0
  ): () => void {
    let offset = startAt;
    let base = startAt;
    let pending = "";
    // 日本語のログ行がread境界で分断されても壊れないようにする
    const decoder = new StringDecoder("utf8");
    let tooLarge = false;

    const pump = () => {
      let size: number;
      try {
        size = fs.statSync(logPath).size;
      } catch {
        return; // まだ作られていない
      }
      // Unityが起動時にログを作り直した場合は先頭から読み直す
      if (size < offset) {
        offset = 0;
        base = 0;
        pending = "";
      }
      if (size === offset) return;
      if (size - base > LOG_LIMIT_BYTES && !tooLarge) {
        tooLarge = true;
        onTooLarge?.(size - base);
      }

      let fd: number | undefined;
      try {
        fd = fs.openSync(logPath, "r");
        // ★1回に読むのは 8MB まで（ログが毎秒数十 MB 増えたとき、全部を一度に読んで backend が固まった）
        const buf = Buffer.alloc(Math.min(size - offset, 8 * 1024 * 1024));
        const read = fs.readSync(fd, buf, 0, buf.length, offset);
        offset += read;
        pending += decoder.write(buf.subarray(0, read));
      } catch {
        return;
      } finally {
        if (fd !== undefined) fs.closeSync(fd);
      }

      const lines = pending.split(/\r?\n/);
      pending = lines.pop() ?? "";
      for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed) onAnyLine?.(trimmed);
        if (trimmed && UNIBRIDGE_LOG_LINE.test(trimmed)) onLine(trimmed);
      }
    };

    const timer = setInterval(pump, 300);
    timer.unref?.();

    return () => {
      clearInterval(timer);
      pump();
      const rest = pending.trim();
      if (rest && UNIBRIDGE_LOG_LINE.test(rest)) onLine(rest);
    };
  }

  // ---------------------------------------------------------------------------
  // タイムアウト時の強制終了
  // ---------------------------------------------------------------------------

  /**
   * Unity本体のpidを引く。
   *
   * Unityは自前で setsid() して独立したプロセスグループになるため、spawnで得られる
   * pid（Linuxでは xvfb-run のもの）のプロセスグループを落としてもUnity本体には
   * 届かない（daemon.ts と同じ事情）。プロジェクトの Temp/UnityLockfile を開いている
   * プロセスを lsof で引くのが確実。
   *
   * `pgrep -f` / `pkill -f` は使わない。自分自身のコマンドラインにマッチして
   * 無関係なプロセスを巻き込む事故が起きている。
   */
  function findUnityPidByLockfile(projectPath: string): number | null {
    if (os.platform() === "win32") return null; // Windowsでは xvfb-run を挟まないので不要
    const lockfile = path.join(projectPath, "Temp", "UnityLockfile");
    try {
      const out = execFileSync("lsof", ["-t", lockfile], {
        encoding: "utf-8",
        timeout: 5000,
      });
      for (const token of out.split(/\s+/)) {
        const pid = Number(token);
        if (Number.isInteger(pid) && pid > 0) return pid;
      }
    } catch {
      // lsof が無い / ロックファイルを誰も開いていない
    }
    return null;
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
   * Unityを強制終了する。まず本体へSIGTERM、駄目ならSIGKILL、最後に
   * xvfb-run 側も落としてXvfbを残さない（daemon.ts の forceKill と同じ順序）。
   */
  async function forceStopUnity(
    projectPath: string,
    proc: ChildProcess,
    onLog?: OnLog
  ): Promise<void> {
    const unityPid = findUnityPidByLockfile(projectPath);

    if (unityPid) {
      onLog?.(`[Unity] 強制終了します (pid=${unityPid})`);
      try {
        process.kill(unityPid, "SIGTERM");
      } catch {
        // すでに終了している
      }
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline && isProcessAlive(unityPid)) {
        await new Promise((r) => setTimeout(r, 200));
      }
      if (isProcessAlive(unityPid)) {
        try {
          process.kill(unityPid, "SIGKILL");
        } catch {
          // すでに終了している
        }
      }
    } else {
      onLog?.("[Unity] Unity本体のpidを特定できませんでした（ランチャーのみ終了させます）");
    }

    // xvfb-run（とその下のXvfb）を残さない
    try {
      proc.kill("SIGKILL");
    } catch {
      // すでに終了している
    }
  }

  /**
   * Unity Editor を起動し、指定のメソッドを実行して終了させる（従来方式）。
   * 既定はバッチモード。options.requiresGui でXvfb上のGUIモードに切り替わる。
   */
  /** 起動し直した Unity が、こちらの処理を始める前に待つ時間（コンパイルエラーのあと） */
  const COMPILE_ERROR_GRACE_MS = 90_000;

  async function runUnitySpawn(
    options: UnityJobOptions,
    projectPath: string,
    onLog?: OnLog
  ): Promise<UnityRunResult> {
    if (runningProcess) {
      throw new Error("Unity process is already running");
    }

    // スクリーンショット出力先を確保
    fs.mkdirSync(config.screenshotDir, { recursive: true });

    const unityLogPath = options.logPath ?? path.join(config.screenshotDir, "unity.log");
    fs.mkdirSync(path.dirname(unityLogPath), { recursive: true });

    // 前回のログを消しておく。Unityが -logFile を開き直すまでには数秒あり、
    // 残っていると監視（tailUnityLog）が前回の行を今回の進捗として流してしまう
    // （実測: 前回の失敗ログがそのままジョブのログの先頭に出た）
    /** 消せなかった前回のログの大きさ。監視はここから読む（前回の分を今回の行・大きさに数えない） */
    let staleLogBytes = 0;
    if (options.streamUnityLog) {
      try {
        fs.rmSync(unityLogPath, { force: true });
      } catch {
        // 消せなくても致命的ではない（Unityが上書きする）。★ただし前回の分は飛ばす（10GB の前回のログを
        //   今回の分と数えて、すぐに「ログが大きすぎる」で止めた）
        try {
          staleLogBytes = fs.statSync(unityLogPath).size;
        } catch {
          staleLogBytes = 0;
        }
        onLog?.(`[Unity] 前回のログを消せませんでした（ほかのプロセスが開いています）。前回の分は読み飛ばします: ${unityLogPath}`);
      }
    }

    const gui = options.requiresGui === true;

    const args = [
      ...(gui ? [] : ["-batchmode"]),
      // ウィンドウ復元のモーダルで止まらないようにする（`daemon.ts` の同じ指定を参照）
      "-ApplePersistenceIgnoreState",
      "YES",
      graphicsApiArg(gui),
      "-projectPath",
      projectPath,
      ...(options.buildTarget ? ["-buildTarget", options.buildTarget] : []),
      ...cacheServerArgs(),
      "-executeMethod",
      options.executeMethod,
      "-logFile",
      unityLogPath,
      ...(options.extraArgs ?? []),
      ...(options.selfExits ? [] : ["-quit"]),
    ];

    // Linux は Xvfb でラップする。Windows の窓ありは見えないデスクトップで起動する（`windows-hidden.ts`）。
    // -a (--auto-servernum) 無しだとディスプレイ番号99固定になり、前回起動が
    // 異常終了してロックが残っていた場合などに「Server is already active for
    // display 99」で起動自体が失敗する。空いている番号を自動選択させる。
    //
    // GUIモードでは -s で画面の大きさを渡す。既定（1280x1024x8）だと色深度が
    // 足りずエディタが立ち上がらない
    const [cmd, cmdArgs] =
      os.platform() === "linux"
        ? [
            "xvfb-run",
            gui
              ? ["-a", "-s", "-screen 0 1920x1080x24", config.unityEditorPath, ...args]
              : ["-a", config.unityEditorPath, ...args],
          ]
        : (gui ? wrapForHiddenDesktop(config.unityEditorPath, args) : null) ?? [config.unityEditorPath, args];

    onLog?.(`[Unity] spawn: ${cmd} ${cmdArgs.join(" ")}`);

    // Unity 子プロセスに UNIBRIDGE_SCREENSHOT_DIR を渡す。
    // C# 側は Environment.GetEnvironmentVariable("UNIBRIDGE_SCREENSHOT_DIR") で参照する。
    const childEnv = {
      ...process.env,
      UNIBRIDGE_SCREENSHOT_DIR: config.screenshotDir,
      // 見えないデスクトップの包み（windows-hidden-desktop.ps1）に、Unity を「通常より下」の優先度で
      // 起こさせる（包みを通さないときは下の setPriority）
      UNIBRIDGE_UNITY_BELOW_NORMAL: "1",
    };

    // ログを蓄積して「成功相当」の判定に使う
    const logLines: string[] = [];

    // ★コンパイルエラーの見張り。GUIモードの Unity は起動時にコンパイルエラーがあると Safe Mode の
    //   確認を出して止まり、-executeMethod が走らないまま時間切れ（検査で10分）まで待っていた
    //   （batchmode は "Scripts have compiler errors." を出して自分で終わるので困らない）。
    //   最後のコンパイルがエラーで終わり、そのあと COMPILE_ERROR_GRACE_MS たってもこちらの処理
    //   （"[Unibridge" で始まる行）が始まらなければ打ち切る。エラーが別のアセンブリだけで、
    //   こちらの処理が動き出したなら打ち切らない
    let compileErrors: string[] = [];
    let lastPassErrors: string[] = [];
    let ourCodeStarted = false;
    let compileAbort: ReturnType<typeof setTimeout> | null = null;
    let abortedForCompileErrors: string[] | null = null;
    const watchCompile = (line: string, stop: () => void) => {
      if (line.includes("[Unibridge")) {
        ourCodeStarted = true;
        if (compileAbort) clearTimeout(compileAbort);
        compileAbort = null;
        return;
      }
      if (/bee_backend .*ScriptAssemblies/.test(line)) {
        compileErrors = [];
        return;
      }
      const m = /^(.+\.cs)\((\d+),(\d+)\): error (CS\d+): (.*)$/.exec(line);
      if (m) {
        if (!compileErrors.includes(line)) compileErrors.push(line);
        return;
      }
      if (line.includes("script compilation time")) {
        lastPassErrors = compileErrors;
        if (compileAbort) clearTimeout(compileAbort);
        compileAbort = null;
        if (lastPassErrors.length > 0 && !ourCodeStarted) {
          compileAbort = setTimeout(() => {
            if (ourCodeStarted) return;
            abortedForCompileErrors = lastPassErrors;
            onLog?.("[Unity] スクリプトのコンパイルエラーで処理が始まらないので、打ち切ります", "error");
            for (const e of lastPassErrors.slice(0, 10)) onLog?.(e, "error");
            stop();
          }, COMPILE_ERROR_GRACE_MS);
        }
      }
    };

    return new Promise((resolve, reject) => {
      // windowsHide: 窓ありで起動するアップロードの Unity を、Windows で本人の画面に出さない（常駐と同じ）
      const proc = spawn(cmd, cmdArgs, { stdio: "pipe", env: childEnv, windowsHide: true });
      // ★アップロード・取り込みの Unity は CPU の優先度を「通常より下」にする。ビルドは全部のコアを使い、
      //   同じ PC の backend・画面・Redis が CPU を取れずに、Unity を使わない画面まで遅くなっていた。
      //   Unity が起こすシェーダーのコンパイラなども、この優先度を受け継ぐ（Windows・Linux とも）
      if (proc.pid !== undefined && cmd === config.unityEditorPath) {
        try {
          os.setPriority(proc.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
        } catch {
          // 下げられなくても動かす
        }
      }
      runningProcess = proc;
      runningMethod = options.executeMethod;
      // Linux の窓ありは、Input System の確認の窓が Xvfb の中で押されずに止まるので、No と答える（`linux-dialogs.ts`）
      const stopDialogs =
        gui && os.platform() === "linux" && proc.pid !== undefined
          ? watchLinuxStartupDialogs(proc.pid, projectPath, (l) => onLog?.(l))
          : () => {};

      const stopForCompileErrors = () => void forceStopUnity(projectPath, proc, onLog);
      const handleLine = (chunk: Buffer) => {
        for (const line of chunk.toString().split(/\r?\n/)) {
          const trimmed = line.trim();
          if (trimmed) {
            logLines.push(trimmed);
            onLog?.(trimmed);
            watchCompile(trimmed, stopForCompileErrors);
          }
        }
      };

      proc.stdout?.on("data", handleLine);
      proc.stderr?.on("data", handleLine);

      // -logFile を指定したUnityは標準出力に何も書かないので、進捗を拾うには
      // ログファイルを追いかける必要がある
      const stopTail = options.streamUnityLog
        ? tailUnityLog(
            unityLogPath,
            (line) => {
              logLines.push(line);
              onLog?.(line);
            },
            (line) => watchCompile(line, stopForCompileErrors),
            (bytes) => {
              onLog?.(
                `[Unity] ログが ${Math.round(bytes / 1e9 * 10) / 10}GB を超えました。同じエラーを書き続けて進んでいないので止めます`
              );
              void forceStopUnity(projectPath, proc, onLog);
            },
            staleLogBytes
          )
        : null;
      // Windows で adb が固まっていると、Unity は起動の途中で返ってこない（adb-hang.ts）
      const stopAdbWatch = watchAdbHang(unityLogPath, (line) => onLog?.(line));

      let timedOut = false;
      const timer =
        options.timeoutMs && options.timeoutMs > 0
          ? setTimeout(() => {
              timedOut = true;
              onLog?.(
                `[Unity] ${Math.round(options.timeoutMs! / 1000)}秒を超えたため強制終了します`
              );
              void forceStopUnity(projectPath, proc, onLog);
            }, options.timeoutMs)
          : null;

      const cleanup = () => {
        if (timer) clearTimeout(timer);
        if (compileAbort) clearTimeout(compileAbort);
        stopTail?.();
        stopAdbWatch();
        runningProcess = null;
        runningMethod = null;
      };

      // ★GUIモードのUnityは Unity Hub（unityhub-bin）を裏で起こすことがあり、
      //   Hubとその子が**標準出力のパイプを引き継いだまま**残る。そのままだと
      //   Unity本体が終わっても `close` が来ず、ジョブが永久に終わらない
      //   （2026-10-05、ログインのジョブで実測。Hubを止めるまで10分以上 active のまま）。
      //   本体が終わったら少しだけ待ち、閉じなければこちらから出力を閉じて先へ進む
      proc.on("exit", () => {
        if (gui) stopStrayHub(projectPath, onLog);
        setTimeout(() => {
          if (proc.stdout?.destroyed && proc.stderr?.destroyed) return;
          onLog?.("[Unity] 終了しましたが、出力を握ったままの子プロセスがあるので待たずに進めます");
          proc.stdout?.destroy();
          proc.stderr?.destroy();
          proc.stdin?.destroy();
        }, 10_000).unref();
      });

      proc.on("close", (code) => {
        stopDialogs();
        cleanup();

        // 呼び出し元が結果JSONを待つ処理（tolerateNonZeroExit）でも例外にする。結果JSONは書かれて
        // いないので、「結果が無い」より「どのファイルの何行目が壊れているか」を返す方が役に立つ
        if (abortedForCompileErrors) {
          reject(new UnityCompileError(abortedForCompileErrors));
          return;
        }
        // batchmode はコンパイルエラーだと打ち切りを待たずに自分で終わる。こちらの処理が始まらないまま
        // 失敗したなら、同じくコンパイルエラーとして返す（呼び出し元が見分けられるように）
        const errorsAtExit = compileErrors.length > 0 ? compileErrors : lastPassErrors;
        if (code !== 0 && !timedOut && !ourCodeStarted && errorsAtExit.length > 0) {
          reject(new UnityCompileError(errorsAtExit));
          return;
        }

        if (timedOut) {
          if (options.tolerateNonZeroExit) {
            resolve({ exitCode: code ?? -1, timedOut: true });
            return;
          }
          reject(
            new Error(
              `Unity did not finish within ${Math.round((options.timeoutMs ?? 0) / 1000)}s and was force-stopped`
            )
          );
          return;
        }

        if (code === 0) {
          resolve({ exitCode: 0, timedOut: false });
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
            resolve({ exitCode: code, timedOut: false });
            return;
          }
        }

        // 「同意フラグが無いので中止」のように、失敗の理由を呼び出し元が
        // 別の形（結果JSON）で受け取る処理は、例外にせず終了コードを返す
        if (options.tolerateNonZeroExit) {
          resolve({ exitCode: code ?? -1, timedOut: false });
          return;
        }

        // 失敗した場合は Unity のログから原因を抜き出してユーザーに見せる。
        // onLog はジョブのログと集約バスの両方に流す（daemon.ts と同じ理由で、
        // ここでバスへ直接書き足すと抜粋が2回出る）
        const excerpt = extractUnityLogExcerpt(unityLogPath);
        for (const line of excerpt.lines) onLog?.(line, "error");

        const coded = excerpt.lines.some((l) => /stale_view:|stale_generation:|needs-gui/.test(l)) ? null : unityCodedError(excerpt.lines);
        if (coded) {
          reject(coded);
          return;
        }
        reject(
          new Error(
            excerpt.summary
              ? `Unity exited with code ${code}: ${excerpt.summary}`
              : `Unity exited with code ${code} (see the Unity log excerpt in the log panel)`
          )
        );
      });

      proc.on("error", (err) => {
        cleanup();
        reject(err);
      });
    });
  }

  /** 使い捨ての Unity が動いていれば、その用事。動いていなければ null */
  function spawnedUnityActivity(): UnityActivity | null {
    // 常駐を落としている最中（使い捨てを起こす前）も、もう忙しい
    const m = freshRun ? freshMethod : runningProcess ? runningMethod : null;
    if (m === null) return null;
    // ★検査と Auto Fix を「アップロード中」と出していた（アップロードしていないのに）
    if (m === "UnibridgeUpload.UploadAvatar") return "upload";
    if (m === "UnibridgeUpload.CheckAvatar") return "check";
    if (m === "UnibridgeUpload.FixAvatarIssues") return "fix";
    if (m.startsWith("UnibridgeUpload.")) return "vrchat";
    if (/^UnibridgeTools\.(ImportFbx|ImportPackage|RefreshAssets)$/.test(m)) return "import";
    return "other";
  }

  /** 現在 Unity プロセスが動いているか（常駐・使い捨てのどちらも含む） */
  function isUnityRunning(): boolean {
    return runningProcess !== null || isDaemonRunning();
  }

  /** 実行中の Unity を終了させる */
  async function killUnity(): Promise<void> {
    if (runningProcess) {
      runningProcess.kill("SIGTERM");
      runningProcess = null;
      runningMethod = null;
    }
    await stopUnityDaemon("停止を要求されたため");
  }

  return {
    runUnityJob,
    spawnedUnityActivity,
    isUnityRunning,
    killUnity,
  };
}

type CreateUnityRunnerInstance = ReturnType<typeof createUnityRunner>;
const instances = new Map<string, CreateUnityRunnerInstance>();

/** 今の要求のプロジェクトの実体（無ければ作る）で fn を動かす。中の非同期の続きもそのプロジェクトのものになる */
function inProject<T>(fn: (i: CreateUnityRunnerInstance) => T): T {
  const key = activeProjectId() ?? "";
  let inst = instances.get(key);
  if (!inst) {
    inst = key ? runInProject(key, () => createUnityRunner()) : createUnityRunner();
    instances.set(key, inst);
  }
  const target = inst;
  return key ? runInProject(key, () => fn(target)) : fn(target);
}

export function runUnityJob(...args: Parameters<CreateUnityRunnerInstance["runUnityJob"]>): ReturnType<CreateUnityRunnerInstance["runUnityJob"]> {
  return inProject((i) => i.runUnityJob(...args));
}

export function spawnedUnityActivity(...args: Parameters<CreateUnityRunnerInstance["spawnedUnityActivity"]>): ReturnType<CreateUnityRunnerInstance["spawnedUnityActivity"]> {
  return inProject((i) => i.spawnedUnityActivity(...args));
}

export function isUnityRunning(...args: Parameters<CreateUnityRunnerInstance["isUnityRunning"]>): ReturnType<CreateUnityRunnerInstance["isUnityRunning"]> {
  return inProject((i) => i.isUnityRunning(...args));
}

export function killUnity(...args: Parameters<CreateUnityRunnerInstance["killUnity"]>): ReturnType<CreateUnityRunnerInstance["killUnity"]> {
  return inProject((i) => i.killUnity(...args));
}
