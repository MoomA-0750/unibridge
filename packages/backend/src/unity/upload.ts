import fs from "fs";
import path from "path";
import { config, screenshotDirFor } from "../config.js";
import { activeProjectId, baseProjectOf, isMirrorKey, platformMirrorKey, runInProject } from "../projects/scope.js";
import { copyMirrorAssets, mirrorPathFor, syncMirror } from "../projects/mirror.js";
import { syncEditorScripts } from "../projects/editor-scripts.js";
import { projectPathFor } from "../projects/manager.js";
import type { OnLog } from "../logs/bus.js";
import { extractUnityLogIssues } from "./log.js";
import { extractUnityLogExcerpt, runUnityJob } from "./process.js";
import { getDaemonStatus, isDaemonInModal } from "./daemon.js";

// ---------------------------------------------------------------------------
// VRChatアバターのアップロード（Unity側 UnibridgeUpload との橋渡し）
//
// Unity側のインターフェースは dev/done/phase3-vrchat-upload-impl/tasks.md で
// 確定している。ここは「起動し方」と「後始末」だけを持つ。
//
// 守っていること:
//   - prepare は読み取りだけなのでbatchmode、execute はビルドが要るのでGUIモード
//     （SDKのバリデーションがOnGUI前提。罠1・4）
//   - -quit を付けない（Unityが自分で EditorApplication.Exit する）
//   - 起動の前に常駐Unityを落とす（runUnityJob が requiresFreshDomain で行う）
//   - 採番されたレコードを残さない。結果JSONの orphanRecordId、および
//     結果JSONを書く前にプロセスが死んだ場合はログから拾って DeleteAvatarRecord を投げる
//   - プラットフォームのループはbackendが持つ（Unityは1プロセス1プラットフォーム）
// ---------------------------------------------------------------------------

/** Unityの -buildTarget に渡せる値。VRChatが受け付けるのはこの3つだけ（PC・Quest・iOS） */
export const UPLOAD_BUILD_TARGETS = ["Win64", "Android", "iOS"] as const;
export type UploadBuildTarget = (typeof UPLOAD_BUILD_TARGETS)[number];

/** -uploadInfoPath で渡すアバター情報（Unity側 UploadInfo と対応） */
export type UploadInfo = {
  name?: string;
  description?: string;
  tags?: string[];
  releaseStatus?: string;
  /** 省略時はプレビュー撮影の画像を使う（`keepThumbnail` が立っている場合を除く） */
  thumbnailPath?: string;
  /**
   * **上書きでサムネイルを送らない**（現在の画像をそのまま残す）。
   *
   * 立っていると `thumbnailPath` を空のままUnityへ渡す。Unity側は空なら
   * `UpdateAvatarImage` を呼ばないので、画像は一切触られない。
   *
   * これが無いと「送らない」を表現できなかった: 上書きは
   * **情報 → サムネイル → バンドル** の順で送り、サムネイルは
   * `thumbnailPath` が空でない限り必ず送られる。空欄をここで
   * `defaultThumbnailPath()` が埋めていたため、固定の画像を指定して2回上書きすると
   * VRChatが同じ画像の再送を拒否し（`upload_failed` /
   * `This file was already uploaded`）、**アバター本体が更新されないまま
   * 名前・説明だけ反映される部分適用**になっていた（タスク5 W10で実測）。
   *
   * **新規作成では使えない**（Unity側が `missing_thumbnail` で止まる）。
   * frontendは確認ダイアログで、APIはzodのrefineで先に弾く。
   */
  keepThumbnail?: boolean;
};

/** Unity側が書く結果JSON（tasks.md の「結果JSON」と対応） */
export type UploadResult = {
  phase: "prepare" | "execute" | "delete-record" | string;
  ok: boolean;
  errorCode: string;
  error: string;

  scenePath: string;
  targetId: string;
  targetName: string;
  candidates: string[];

  buildTarget: string;
  platform: string;

  loggedIn: boolean;
  userDisplayName: string;
  canPublishAvatars: boolean;

  mode: "create" | "overwrite" | string;
  blueprintId: string;
  agreementText: string;
  /** mode === "overwrite" のときだけ意味を持つ（JsonUtilityがnullを空オブジェクトにする） */
  remote: {
    id: string;
    name: string;
    description: string;
    releaseStatus: string;
    version: number;
    updatedAt: string;
    thumbnailImageUrl: string;
    authorId: string;
    authorName: string;
    ownedByCurrentUser: boolean;
  };

  uploaded: boolean;
  avatarUrl: string;
  /** VRChat上の名前（targetName はシーン上の GameObject 名） */
  avatarName?: string;
  version: number;
  bundleBytes: number;
  blueprintIdSaved: boolean;
  orphanRecordId: string;

  /** SDKの検査で見つかった、ビルドを止める問題（fixable は Auto Fix で直せるか） */
  validationIssues?: { text: string; fixable: boolean }[];
  /** fix で実際に直した問題の文面 */
  fixedIssues?: string[];
  /** update-info: 名前・説明・タグ・公開範囲を送ったか / サムネイルを送ったか */
  infoUpdated?: boolean;
  imageUpdated?: boolean;
  /** SDK の Validations 欄と同じ一覧と、パフォーマンスランクの内訳（check / fix） */
  report?: CheckReport;

  recordMs: number;
  agreeMs: number;
  buildMs: number;
  uploadMs: number;
  totalMs: number;

  /**
   * **Unity側は書かない。backendがログから拾って足す欄**（タスク4）。
   *
   * バリデーション失敗の理由はSDKが例外を握り潰すので、`error` には
   * 「Avatar validation failed」しか入らない。理由はUnityのログにしか出ないため、
   * 失敗した結果を読むときにログから拾って添える。
   */
  logIssues?: string[];
  /**
   * ビルドで焼いたアバターの点検（UnibridgeAuditBuildHook がログに出したもの。backend が拾って足す）。
   * メニューの効かない項目・パラメータの bit 数・動かす先の無いアニメーションなど
   */
  audit?: { issues: { kind: string; severity: string; message: string }[]; parameterBits?: number; menuItems?: number; missingBindings?: number };
};

/** 1プラットフォーム分の実行結果。結果JSONが書かれなかった場合は result が null */
export type UploadRunOutcome = {
  buildTarget?: UploadBuildTarget;
  exitCode: number;
  timedOut: boolean;
  result: UploadResult | null;
  /** 結果JSONを読めなかった場合の理由（Unityログからの抜粋） */
  logExcerpt?: string;
  /**
   * Unityログからしか取れない失敗の理由（バリデーションの内訳）。
   * `result.error` が「Avatar validation failed」しか言わない場合の唯一の手がかり
   */
  logIssues?: string[];
};

// ---------------------------------------------------------------------------
// 出力先
// ---------------------------------------------------------------------------

export function uploadDir(): string {
  // ★写しで上げているときも、結果は元のプロジェクトの置き場に書く（画面は元のプロジェクトとして読みに来る）
  const scope = activeProjectId();
  const dir = isMirrorKey(scope) ? path.join(screenshotDirFor(baseProjectOf(scope!)), "upload") : path.join(config.screenshotDir, "upload");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * 結果JSONの置き場。フェーズごと・プラットフォームごとに分ける。
 * frontendは GET /api/upload/result/:phase でこれを読む。
 */
export function resultPathFor(phase: string, buildTarget?: string): string {
  const name = buildTarget ? `${phase}-${buildTarget}` : phase;
  return path.join(uploadDir(), `${name}.json`);
}

export function logPathFor(phase: string, buildTarget?: string): string {
  const name = buildTarget ? `${phase}-${buildTarget}` : phase;
  return path.join(uploadDir(), `${name}.log`);
}

/**
 * 結果JSONを読む。無ければ null（＝結果を書く前にUnityが死んだ）。
 *
 * 失敗している場合は、**例外にもAPIにも乗らない理由**をUnityのログから拾って
 * `logIssues` に足す（バリデーション失敗の内訳。タスク4）。ログはこのフェーズの
 * 起動時に消されているので、前回の実行の理由を読むことはない。
 */
export function readUploadResult(phase: string, buildTarget?: string): UploadResult | null {
  let result: UploadResult;
  try {
    result = JSON.parse(
      fs.readFileSync(resultPathFor(phase, buildTarget), "utf-8")
    ) as UploadResult;
  } catch {
    return null;
  }

  if (!result.ok) {
    const issues = extractUnityLogIssues(logPathFor(phase, buildTarget));
    if (issues.length > 0) result.logIssues = issues;
  }
  const audit = readBuildAudit(logPathFor(phase, buildTarget));
  if (audit) result.audit = audit;
  return result;
}

/** アップロードのログから、ビルドで焼いたアバターの点検（最後のもの）を拾う */
function readBuildAudit(logPath: string): UploadResult["audit"] | null {
  let text: string;
  try {
    text = fs.readFileSync(logPath, "utf-8");
  } catch {
    return null;
  }
  const lines = text.split(/\r?\n/).filter((l) => l.startsWith("[UnibridgeAudit] build result "));
  const last = lines[lines.length - 1];
  if (!last) return null;
  try {
    return JSON.parse(last.slice("[UnibridgeAudit] build result ".length)) as UploadResult["audit"];
  } catch {
    return null;
  }
}

/**
 * 前回の結果を消しておく。
 *
 * Unity側も起動時に消しているが、それは -executeMethod が呼ばれた後の話で、
 * スクリプトのコンパイルエラーなど**そこへ到達せずに死んだ場合は前回の結果が残る**。
 * 「ファイルが無い＝結果を書く前に死んだ」という判定を成立させるため、
 * 起動する側でも消す。
 */
export function clearResult(phase: string, buildTarget?: string): void {
  try {
    fs.unlinkSync(resultPathFor(phase, buildTarget));
  } catch {
    // 無ければそれでよい
  }
}

/**
 * サムネイルの既定値。
 * 新規作成には必須で、既存のプレビュー撮影のPNG（1280×720）がそのまま通る。
 */
function defaultThumbnailPath(): string | null {
  const latest = path.join(config.screenshotDir, "latest.png");
  return fs.existsSync(latest) ? latest : null;
}

// ---------------------------------------------------------------------------
// 採番されたレコードの追跡
//
// Unityは失敗しても finally で自分の採番を巻き戻すが、backendがkillした場合は
// finally が走らない。その場合に備えて、進捗ログから採番の有無を拾っておく。
// ---------------------------------------------------------------------------

type RecordTracker = {
  /** ログを1行渡す */
  observe: (line: string) => void;
  /**
   * 後始末が必要な id。
   * アップロードまで成功した／Unity側で消えた場合は空（消してはいけない）。
   */
  orphanId: () => string;
};

function createRecordTracker(): RecordTracker {
  let recordId = "";
  let settled = false;

  return {
    observe(line: string) {
      const created = /^\[UnibridgeUpload\] step record-created (\S+)/.exec(line);
      if (created) {
        recordId = created[1];
        settled = false;
        return;
      }
      // 消えた／本物のアバターになった。どちらも後始末の対象ではない
      if (/^\[UnibridgeUpload\] step (record-deleted|uploaded) /.test(line)) {
        settled = true;
      }
    },
    orphanId: () => (recordId && !settled ? recordId : ""),
  };
}

// ---------------------------------------------------------------------------
// prepare — 読み取りだけ。batchmodeでよい（実測33秒）
// ---------------------------------------------------------------------------

export type PrepareOptions = {
  scenePath?: string;
  targetId?: string;
  targetPath?: string;
  /**
   * 省略時はプロジェクトの現在のビルドターゲットのまま調べる。
   * 明示するとターゲット切り替えが起きてアセットの再インポートが走るので、
   * 必要な場合だけ指定する。
   */
  buildTarget?: UploadBuildTarget;
};

/**
 * 下調べを、元のプロジェクトの常駐の Unity で（起動し直さずに）走らせる。常駐が動いていない・ダイアログで
 * 止まっている・常駐では言い切れない（開いているシーンが違うなど。Unity が daemon_fallback を返す）ときは
 * null（呼ぶ側が今までどおり写しの Unity で下調べする）。
 * ★下調べのたびに写しの Unity を起動していて、それだけで 1〜2 分かかっていた（2026-11-15、tofu の
 *   salt-avatar で 132 秒）。常駐なら数秒で済む
 */
export async function tryPrepareInDaemon(options: PrepareOptions, onLog: OnLog): Promise<UploadRunOutcome | null> {
  if (!config.upload.prepareInDaemon) return null;
  const scope = activeProjectId() ?? "";
  const base = isMirrorKey(scope) ? baseProjectOf(scope) : scope;
  if (!base) return null;
  // 結果は今の要求（写しの列の仕事なら写し）の置き場に書く。読む側（readUploadResult）と同じ所
  const out = resultPathFor("prepare");
  const running = runInProject(base, () => getDaemonStatus().state === "running");
  if (!running || (await runInProject(base, () => isDaemonInModal()))) return null;
  clearResult("prepare");
  try {
    await runInProject(base, () =>
      runUnityJob(
        {
          executeMethod: "UnibridgeTools.PrepareUploadInDaemon",
          idempotent: true,
          extraArgs: [
            ...(options.scenePath ? ["-scenePath", options.scenePath] : []),
            ...(options.targetId ? ["-targetId", options.targetId] : []),
            ...(options.targetPath ? ["-targetPath", options.targetPath] : []),
            ...(options.buildTarget ? ["-uploadBuildTarget", options.buildTarget] : []),
            "-out", out,
          ],
        },
        onLog,
      ),
    );
  } catch (e) {
    await onLog(`[Upload] 常駐の Unity で下調べできなかったので、写しの Unity で下調べします: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
  const deadline = Date.now() + 60_000;
  let parsed: UploadResult | null = null;
  while (Date.now() < deadline) {
    try {
      parsed = JSON.parse(fs.readFileSync(out, "utf-8")) as UploadResult;
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  if (!parsed) {
    await onLog("[Upload] 常駐の Unity の下調べが返らなかったので、写しの Unity で下調べします");
    return null;
  }
  if (!parsed.ok && parsed.errorCode === "daemon_fallback") {
    clearResult("prepare");
    await onLog(`[Upload] 常駐の Unity では下調べできないので、写しの Unity で下調べします（${parsed.error}）`);
    return null;
  }
  await onLog("[Upload] 常駐の Unity で下調べしました（Unity を起動し直していません）");
  return finishOutcome({ exitCode: parsed.ok ? 0 : 1, timedOut: false }, "prepare", undefined, onLog);
}

export async function runUploadPrepare(
  options: PrepareOptions,
  onLog: OnLog
): Promise<UploadRunOutcome> {
  const resultPath = resultPathFor("prepare");
  const timeoutMs = config.upload.prepareTimeoutMs;
  clearResult("prepare");

  const run = await runUnityJob(
    {
      executeMethod: "UnibridgeUpload.UploadAvatar",
      requiresFreshDomain: true, // 常駐は使わない（起動の前に落とされる）
      selfExits: true, // -quit を付けるとasyncの継続が走る前に終了してしまう
      buildTarget: options.buildTarget,
      logPath: logPathFor("prepare"),
      streamUnityLog: true,
      timeoutMs,
      tolerateNonZeroExit: true,
      extraArgs: [
        "-uploadPhase", "prepare",
        ...(options.scenePath ? ["-scenePath", options.scenePath] : []),
        ...(options.targetId ? ["-targetId", options.targetId] : []),
        ...(options.targetPath ? ["-targetPath", options.targetPath] : []),
        "-uploadResultPath", resultPath,
        "-uploadTimeout", String(unityTimeoutSeconds(timeoutMs)),
      ],
    },
    onLog
  );

  return finishOutcome(run, "prepare", undefined, onLog);
}

// ---------------------------------------------------------------------------
// check — SDKの検査だけを走らせる（Control Panel の Validations 欄を見るのと同じ。何も変えない）。
// 検査が OnGUI 前提なのでGUIモード
// ---------------------------------------------------------------------------

export type CheckReport = {
  ran: boolean;
  mobile: boolean;
  overallRating: string;
  items: { level: "error" | "warning" | "info" | "link"; text: string; url: string; fixable: boolean }[];
  stats: { category: string; rating: string; text: string }[];
};

export type CheckOptions = { scenePath?: string; targetId?: string; targetPath?: string };

export async function runUploadCheck(options: CheckOptions, onLog: OnLog): Promise<UploadRunOutcome> {
  const timeoutMs = config.upload.prepareTimeoutMs;
  clearResult("check");
  const run = await runUnityJob(
    {
      executeMethod: "UnibridgeUpload.CheckAvatar",
      requiresGui: true,
      selfExits: true,
      logPath: logPathFor("check"),
      streamUnityLog: true,
      timeoutMs,
      tolerateNonZeroExit: true,
      extraArgs: [
        ...(options.scenePath ? ["-scenePath", options.scenePath] : []),
        ...(options.targetId ? ["-targetId", options.targetId] : []),
        ...(options.targetPath ? ["-targetPath", options.targetPath] : []),
        "-uploadResultPath", resultPathFor("check"),
        "-uploadTimeout", String(unityTimeoutSeconds(timeoutMs)),
      ],
    },
    onLog
  );
  return finishOutcome(run, "check", undefined, onLog);
}

// ---------------------------------------------------------------------------
// fix — SDKの検査で見つかった問題を Auto Fix で直す（Control Panel のボタンと同じ）。
// 検査が OnGUI 前提なのでGUIモード
// ---------------------------------------------------------------------------

export type FixOptions = {
  scenePath?: string;
  targetId?: string;
  targetPath?: string;
  /** 直す問題の文面（検査が返した text のまま） */
  issues: string[];
};

export async function runUploadFix(options: FixOptions, onLog: OnLog): Promise<UploadRunOutcome> {
  const timeoutMs = config.upload.prepareTimeoutMs;
  clearResult("fix");
  const requestPath = path.join(uploadDir(), "fix-request.json");
  fs.writeFileSync(requestPath, JSON.stringify({ issues: options.issues }), "utf-8");

  const run = await runUnityJob(
    {
      executeMethod: "UnibridgeUpload.FixAvatarIssues",
      requiresGui: true,
      selfExits: true,
      logPath: logPathFor("fix"),
      streamUnityLog: true,
      timeoutMs,
      tolerateNonZeroExit: true,
      extraArgs: [
        ...(options.scenePath ? ["-scenePath", options.scenePath] : []),
        ...(options.targetId ? ["-targetId", options.targetId] : []),
        ...(options.targetPath ? ["-targetPath", options.targetPath] : []),
        "-fixIssuesPath", requestPath,
        "-uploadResultPath", resultPathFor("fix"),
        "-uploadTimeout", String(unityTimeoutSeconds(timeoutMs)),
      ],
    },
    onLog
  );
  return finishOutcome(run, "fix", undefined, onLog);
}

// ---------------------------------------------------------------------------
// execute — ビルドとアップロード。GUIモード必須（プロセス全体で実測197.7秒）
// ---------------------------------------------------------------------------

export type ExecuteOptions = {
  scenePath?: string;
  targetId?: string;
  targetPath?: string;
  /** プラットフォームのループはbackendが持つ。Unityは1プロセス1プラットフォーム */
  buildTargets: UploadBuildTarget[];
  /** ブラウザで著作権所有の同意を取った証。無ければUnity側が not_agreed で中止する */
  agreed: boolean;
  /** 上書きの許可。expectedBlueprintId とセットでしか通らない */
  allowOverwrite?: boolean;
  expectedBlueprintId?: string;
  info?: UploadInfo;
  /** ビルドだけ（送らない・採番しない）。速さを測る・写しを温める */
  buildOnly?: boolean;
  /** 送り先ごとの写しで並べてビルドする（送信は1件ずつ）。新規のアバターでは使わない */
  parallel?: boolean;
};

export async function runUploadExecute(
  options: ExecuteOptions,
  onLog: OnLog
): Promise<UploadRunOutcome[]> {
  const info = options.info ?? {};
  const infoPath = writeUploadInfo(info, onLog);
  const outcomes: UploadRunOutcome[] = [];

  // 送り先ごとの写しで並べる（写しで走っているとき・上書き（id が決まっている）かビルドだけのとき）
  const scope = activeProjectId();
  if (
    options.parallel &&
    options.buildTargets.length > 1 &&
    isMirrorKey(scope) &&
    (options.buildOnly || (options.allowOverwrite && options.expectedBlueprintId))
  ) {
    for (const t of options.buildTargets) clearResult("execute", t);
    return runUploadExecuteParallel(options, infoPath, info, onLog);
  }

  // **ループに入る前に、選ばれた全ターゲットの結果を消す。**
  // runExecuteOnce は自分のターゲット分しか消さないので、前段が失敗して
  // break すると後段には**前回の実行の結果JSONが残ったまま**になる。
  // frontendはターゲットごとに結果を読むので、それを今回の結果として
  // 表示してしまう（＝失敗したのに前回の成功URLが出る）
  for (const buildTarget of options.buildTargets) {
    clearResult("execute", buildTarget);
  }

  let allowOverwrite = options.allowOverwrite === true;
  let expectedBlueprintId = options.expectedBlueprintId ?? "";

  /**
   * 2つ目以降のプラットフォーム用のアバター情報。**サムネイルを送らない。**
   *
   * サムネイルはアバターの属性であってプラットフォームごとの持ち物ではないので、
   * 1つ目で送ったものと同じ画像を2つ目でも送ることになる。ところが
   * **VRChatは同じ画像の再送を拒否する**（`upload_failed` /
   * `This file was already uploaded`。タスク5・6で踏んだのと同じ制約）。
   * そのため、これが無いと**PCとQuestを一度に上げると必ずQuest側が失敗する**
   * （2026-08-02に実測。Androidのビルドは成功していたのに送信で落ちた）。
   *
   * 遅延生成なのは、1プラットフォームだけのときに余計なファイルを作らないため。
   */
  let laterInfoPath: string | null = null;
  const infoPathFor = (index: number): string => {
    if (index === 0) return infoPath;
    if (!laterInfoPath) {
      laterInfoPath = writeUploadInfo(
        { ...info, thumbnailPath: undefined, keepThumbnail: true },
        () => {}, // 「サムネイルを送りません」のログはここでは出さない（下で理由付きで出す）
        "later"
      );
    }
    return laterInfoPath;
  };

  for (const [index, buildTarget] of options.buildTargets.entries()) {
    onLog(`[Upload] ${buildTarget} 向けのアップロードを開始します`);
    if (index > 0) {
      onLog(
        "[Upload] サムネイルは送りません" +
          "（1つ目のプラットフォームで送った画像がそのまま使われます。" +
          "同じ画像を送り直すとVRChatが拒否するため）"
      );
    }

    const outcome = await runExecuteOnce(
      options,
      buildTarget,
      infoPathFor(index),
      allowOverwrite,
      expectedBlueprintId,
      onLog
    );
    outcomes.push(outcome);

    if (!outcome.result?.ok) {
      onLog(
        `[Upload] ${buildTarget} で失敗したため、残りのプラットフォームは実行しません`,
        "warn"
      );
      break;
    }

    // 2つ目以降のプラットフォームは、1つ目で採番されたidへの上書きになる
    // （成功時にUnityがシーンへ blueprintId を保存しているため）。
    // ユーザーはこのアップロード自体を承諾しているので、ここは確認を取り直さない
    if (outcome.result.blueprintId) {
      allowOverwrite = true;
      expectedBlueprintId = outcome.result.blueprintId;
    }
  }

  return outcomes;
}

/** Unity の送り先の名前 → ProjectSettings の scriptingDefineSymbols の鍵 */
const DEFINE_GROUP: Record<string, string> = { Android: "Android", iOS: "iPhone" };

/**
 * 写しの ProjectSettings で、その送り先の定義に VRChat SDK の定義（Standalone にある VRC_SDK_*）を足す。
 * ★スクリプトの定義は送り先ごとの設定で、Android には VRC_SDK_VRCSDK3 が無かった。ふつうは SDK が
 *   送り先を切り替えるときに足すが、-buildTarget Android で起こすとその前に unibridge の処理が走り、
 *   「VRChat SDK が入っていない」で止まった（2026-11-13、tofu の chiffon-avatar-a の写し）。
 *   写しだけを直す（元のプロジェクトは書き換えない。写しは揃えるたびに元に戻るので毎回足す）
 */
function ensureSdkDefines(buildTarget: string, onLog: OnLog): void {
  const scope = activeProjectId();
  if (!isMirrorKey(scope)) return;
  const missing = addSdkDefines(projectPathFor(scope!), buildTarget);
  if (missing.length) onLog(`[Upload] 写しの ${buildTarget} のスクリプトの定義に ${missing.join(";")} を足しました（VRChat SDK を読み込むため）`);
}

/**
 * プロジェクトの ProjectSettings で、その送り先の定義に VRChat SDK の定義（Standalone にある VRC_SDK_*）を足す。
 * 足したものを返す（無ければ空）。Unity が止まっているときに呼ぶ（動いている Unity は自分の設定で上書きする）
 */
export function addSdkDefines(projectPath: string, buildTarget: string): string[] {
  const group = DEFINE_GROUP[buildTarget];
  if (!group) return [];
  const file = path.join(projectPath, "ProjectSettings", "ProjectSettings.asset");
  let text: string;
  try {
    text = fs.readFileSync(file, "utf-8");
  } catch {
    return [];
  }
  const block = /(\n  scriptingDefineSymbols:\n)((?:    [^\n]*\n)*)/.exec(text);
  if (!block) return [];
  const lines = block[2].split("\n").filter((l) => l.trim() !== "");
  const get = (k: string) => lines.find((l) => l.trim().startsWith(`${k}:`));
  const standalone = get("Standalone")?.split(":").slice(1).join(":").trim() ?? "";
  const sdk = standalone.split(";").filter((d) => /^VRC_SDK_/.test(d));
  if (!sdk.length) return [];
  const cur = get(group);
  const have = cur ? cur.split(":").slice(1).join(":").trim().split(";").filter(Boolean) : [];
  const missing = sdk.filter((d) => !have.includes(d));
  if (!missing.length) return [];
  const next = `    ${group}: ${[...have, ...missing].join(";")}`;
  const newLines = cur ? lines.map((l) => (l === cur ? next : l)) : [...lines, next];
  text = text.slice(0, block.index) + block[1] + newLines.join("\n") + "\n" + text.slice(block.index + block[0].length);
  fs.writeFileSync(file, text, "utf-8");
  return missing;
}

async function runExecuteOnce(
  options: ExecuteOptions,
  buildTarget: UploadBuildTarget,
  infoPath: string,
  allowOverwrite: boolean,
  expectedBlueprintId: string,
  onLog: OnLog,
  extra: { args?: string[]; onLine?: (line: string) => void } = {},
): Promise<UploadRunOutcome> {
  const resultPath = resultPathFor("execute", buildTarget);
  const timeoutMs = config.upload.executeTimeoutMs;
  const tracker = createRecordTracker();
  clearResult("execute", buildTarget);
  ensureSdkDefines(buildTarget, onLog);

  const run = await runUnityJob(
    {
      executeMethod: "UnibridgeUpload.UploadAvatar",
      // SDKのバリデーションがOnGUI前提なのでGUIモード。
      // requiresGui が常駐を使わないことも保証する
      requiresGui: true,
      selfExits: true,
      buildTarget,
      logPath: logPathFor("execute", buildTarget),
      streamUnityLog: true,
      timeoutMs,
      tolerateNonZeroExit: true,
      extraArgs: [
        "-uploadPhase", "execute",
        ...(options.scenePath ? ["-scenePath", options.scenePath] : []),
        ...(options.targetId ? ["-targetId", options.targetId] : []),
        ...(options.targetPath ? ["-targetPath", options.targetPath] : []),
        "-uploadInfoPath", infoPath,
        ...(options.agreed ? ["-uploadAgreed", "1"] : []),
        ...(allowOverwrite
          ? ["-uploadAllowOverwrite", "1", "-uploadExpectedBlueprintId", expectedBlueprintId]
          : []),
        "-uploadResultPath", resultPath,
        "-uploadTimeout", String(unityTimeoutSeconds(timeoutMs)),
        ...(options.buildOnly ? ["-buildOnly", "1"] : []),
        // テストビルドの中身を取っておく場所（元のプロジェクトごとに1つ。並べてビルドする写しが送り先ごとに別でも使い回せる）
        "-buildCacheDir", path.join(config.configDir, "upload-build-cache", baseProjectOf(activeProjectId() ?? "") || "default"),
        ...(extra.args ?? []),
      ],
    },
    // Unityの生出力はレベルを付けずに流す。失敗は直後の finishOutcome が
    // `[Upload] execute 失敗: …` として error で出すので、ここで
    // `[UnibridgeUpload] <code>:` を拾うと同じ失敗が2回エラーとして並ぶ
    // （`log-panel/findings.md` 4章と同じ壊れ方）
    (line) => {
      tracker.observe(line);
      extra.onLine?.(line);
      onLog(line);
    }
  );

  const outcome = finishOutcome(run, "execute", buildTarget, onLog);

  // 後始末。結果JSONが書けていればそこに、書く前に死んでいればログに答えがある
  const orphan = outcome.result ? outcome.result.orphanRecordId : tracker.orphanId();
  if (orphan) {
    onLog(`[Upload] 中断で残ったアバターレコード ${orphan} を削除します`, "warn");
    await deleteAvatarRecord(orphan, onLog);

    // Unityは採番と同時に PipelineManager へidを入れ、ビルドの途中でSDKが
    // シーンを保存することがある。正常な失敗ならUnityのfinallyがidを戻して
    // 保存し直すが、backendがkillした場合はそれが走らない。
    // 消したidがシーンに残ると、次のprepareが remote_not_found になる
    if (!outcome.result) {
      onLog(
        `[Upload] シーンに ${orphan} が書き込まれたまま残っている可能性があります。` +
          `次のアップロードが「アバターが存在しない」になる場合は、` +
          `対象の Blueprint ID を空にしてからやり直してください`,
        "warn"
      );
    }
  }

  return outcome;
}

// ---------------------------------------------------------------------------
// 送り先ごとの写しで並べてビルドする（送信は1件ずつ）
//
// ★Unity は1つのプロジェクトを1つしか開けないので、PC と Quest を1つの写しで順に上げていた
//   （起動・送り先の切り替え・ビルド・送信が送り先の数だけ順に並ぶ）。ほかの送り先は別の写し
//   （<id>~<送り先>@upload）で同時に起動し、次の2つの門で順を守る:
//   - ビルドの門: SDK は送り先の間で同期パラメータを揃えるため PC を先にビルドする。最初の送り先の
//     ビルドが済んだら、その写しの Assets・ProjectSettings をほかの写しへ揃えてから門を開く
//   - 送信の門: 同じアバターの情報・サムネイルを2つの Unity が同時に送ると、送りかけを消し合う
//     （VRChat の UploadFile は待ち・失敗の版を消す）。前の送り先の送信が済んでから開く
//   新規のアバターは最初の送り先が id を決めるまで並べられないので、呼ぶ側で順に上げる
// ---------------------------------------------------------------------------

async function runUploadExecuteParallel(
  options: ExecuteOptions,
  infoPath: string,
  info: UploadInfo,
  onLog: OnLog,
): Promise<UploadRunOutcome[]> {
  const scope = activeProjectId()!;
  const base = baseProjectOf(scope);
  // PC を先に（SDK の MultiPlatform と同じ）
  const targets = [...options.buildTargets].sort((a, b) => (a === "Win64" ? -1 : b === "Win64" ? 1 : 0));
  const [first, ...others] = targets;
  const otherKeys = others.map((t) => platformMirrorKey(base, t));
  const gateDir = path.join(uploadDir(), `gates-${Date.now().toString(36)}`);
  fs.mkdirSync(gateDir, { recursive: true });
  const buildGate = path.join(gateDir, "build");
  const sendGates = others.map((_, i) => path.join(gateDir, `send-${i}`));
  const open = (gate: string) => fs.writeFileSync(gate, "open");
  const cancel = (gate: string) => fs.writeFileSync(`${gate}.cancel`, "cancel");
  onLog(`[Upload] ${targets.join(" と ")} を、送り先ごとの写しで並べてビルドします（送信は1件ずつ）`);

  // ほかの送り先の写しを揃える（最初の送り先の起動と並べて）
  const syncs = otherKeys.map((k) =>
    syncMirror(k, onLog).then((dir) => {
      syncEditorScripts(dir);
    }),
  );

  // 2つ目以降はサムネイルを送らない（同じ画像の再送は VRChat が断る）
  const laterInfoPath = writeUploadInfo({ ...info, thumbnailPath: undefined, keepThumbnail: true }, () => {}, "later");
  const allowOverwrite = options.allowOverwrite === true;
  const expected = options.expectedBlueprintId ?? "";

  // ★実行が投げても（写しのコンパイルエラーなど）受け手の無い reject にしない。失敗の結果に変える
  //   （他の送り先の結果は、最初の送り先が終わるまで誰も受け取らないので、先に投げると backend ごと
  //   落ちていた。2026-11-15 のレビュー）
  const settle = (p: Promise<UploadRunOutcome>, t: UploadBuildTarget): Promise<UploadRunOutcome> =>
    p.catch((e: unknown) => {
      const message = e instanceof Error ? e.message : String(e);
      onLog(`[Upload] ${t} の実行が失敗しました: ${message}`, "error");
      return { buildTarget: t, exitCode: -1, timedOut: false, result: null, logExcerpt: message };
    });

  let built!: () => void;
  const firstBuilt = new Promise<void>((r) => (built = r));
  const firstRun = settle(
    runExecuteOnce(options, first, infoPath, allowOverwrite, expected, onLog, {
      onLine: (line) => {
        if (/\[UnibridgeUpload\] step (built|build-only done)/.test(line)) built();
      },
    }),
    first,
  );

  // 最初の送り先のビルドが済んだら、その結果をほかの写しへ揃えて、ビルドの門を開く
  const gateOpened = (async () => {
    const which = await Promise.race([firstBuilt.then(() => "built" as const), firstRun.then(() => "ended" as const)]);
    if (which === "ended") {
      // ビルドの前に終わった（失敗）。待っている写しを止める
      cancel(buildGate);
      return;
    }
    try {
      await Promise.all(syncs);
      for (const k of otherKeys) await copyMirrorAssets(scope, k, onLog);
      open(buildGate);
      onLog(`[Upload] ${first} のビルドが済んだので、${others.join("・")} のビルドを始めます`);
    } catch (e) {
      onLog(`[Upload] 送り先ごとの写しを揃えられませんでした: ${e instanceof Error ? e.message : String(e)}`, "error");
      cancel(buildGate);
    }
  })();

  const otherRuns: Promise<UploadRunOutcome>[] = others.map((t, i) =>
    settle(
      (async () => {
        await syncs[i];
        return runInProject(otherKeys[i], () =>
          runExecuteOnce(options, t, laterInfoPath, allowOverwrite, expected, onLog, {
            args: ["-buildGate", buildGate, "-sendGate", sendGates[i]],
          }),
        );
      })(),
      t,
    ),
  );

  // 送信の門: 前の送り先が終わったら次を開く。失敗したら残りを止める
  const decided = new Set<string>();
  const outcomes: UploadRunOutcome[] = [];
  try {
    const firstOutcome = await firstRun;
    await gateOpened.catch(() => cancel(buildGate));
    let ok = firstOutcome.result?.ok === true;
    outcomes.push(firstOutcome);
    for (let i = 0; i < others.length; i++) {
      if (ok) open(sendGates[i]);
      else cancel(sendGates[i]);
      decided.add(sendGates[i]);
      const o = await otherRuns[i];
      outcomes.push(o);
      ok = ok && o.result?.ok === true;
    }
  } finally {
    // 途中で抜けても、門の前で待っている写しの Unity を待たせたままにしない（最大 40 分待つ）
    for (const g of sendGates) if (!decided.has(g)) cancel(g);
    if (!fs.existsSync(buildGate)) cancel(buildGate);
    await Promise.allSettled(otherRuns);
    fs.rmSync(gateDir, { recursive: true, force: true });
  }
  // 呼ぶ側（画面）は頼んだ順で読むので、並びを戻す
  return options.buildTargets.map((t) => outcomes[targets.indexOf(t)]);
}

// ---------------------------------------------------------------------------
// 自分が上げたアバターの一覧（VRChat SDK の Content Manager と同じ）
// ---------------------------------------------------------------------------

/** 一覧と一緒に取ったサムネイルの置き場（{id}.jpg） */
export function avatarThumbDir(): string {
  return path.join(uploadDir(), "avatar-thumbs");
}

export async function listMyAvatars(onLog: OnLog): Promise<UploadRunOutcome> {
  const resultPath = resultPathFor("list-avatars");
  const timeoutMs = 4 * 60_000;
  clearResult("list-avatars");
  // 前の一覧のサムネイルを残さない（消したアバターの絵が残る）
  fs.rmSync(avatarThumbDir(), { recursive: true, force: true });

  const run = await runUnityJob(
    {
      executeMethod: "UnibridgeUpload.ListMyAvatars",
      requiresFreshDomain: true,
      selfExits: true,
      logPath: logPathFor("list-avatars"),
      streamUnityLog: true,
      timeoutMs,
      tolerateNonZeroExit: true,
      extraArgs: [
        "-uploadResultPath", resultPath,
        "-uploadThumbDir", avatarThumbDir(),
        "-uploadTimeout", String(unityTimeoutSeconds(timeoutMs)),
      ],
    },
    onLog
  );
  return finishOutcome(run, "list-avatars", undefined, onLog);
}

// ---------------------------------------------------------------------------
// 名前・説明・タグ・公開範囲・サムネイルだけを更新する（ビルドしない。batchmodeでよい）。
// SDK の Builder や Content Manager で情報だけ書き換えて保存するのと同じ
// ---------------------------------------------------------------------------

export async function updateAvatarInfoOnly(
  avatarId: string,
  info: UploadInfo,
  /** サムネイルに Scene の最後に撮った絵を使う（thumbnailPath より弱い） */
  usePreviewThumbnail: boolean,
  onLog: OnLog
): Promise<UploadRunOutcome> {
  if (!info.thumbnailPath && usePreviewThumbnail) {
    const latest = defaultThumbnailPath();
    if (!latest) throw new Error("There is no Scene picture to use as the thumbnail");
    info = { ...info, thumbnailPath: latest };
  }
  const resultPath = resultPathFor("update-info");
  const timeoutMs = 5 * 60_000;
  clearResult("update-info");
  // ★サムネイルは明示したときだけ送る。writeUploadInfo の既定（最後に撮った絵）に任せると、
  //   名前だけ変えたつもりでも絵が差し替わる
  const infoPath = writeUploadInfo(
    info.thumbnailPath ? info : { ...info, thumbnailPath: undefined, keepThumbnail: true },
    onLog,
    "update"
  );
  const run = await runUnityJob(
    {
      executeMethod: "UnibridgeUpload.UpdateAvatarInfoOnly",
      requiresFreshDomain: true,
      selfExits: true,
      logPath: logPathFor("update-info"),
      streamUnityLog: true,
      timeoutMs,
      tolerateNonZeroExit: true,
      extraArgs: [
        "-uploadAvatarId", avatarId,
        "-uploadInfoPath", infoPath,
        "-uploadResultPath", resultPath,
        "-uploadTimeout", String(unityTimeoutSeconds(timeoutMs)),
      ],
    },
    onLog
  );
  const outcome = await finishOutcome(run, "update-info", undefined, onLog);
  if (outcome.result?.ok) patchMyAvatarList(avatarId, outcome.result, info);
  return outcome;
}

/**
 * 情報だけ更新したあと、手元の「自分のアバター」一覧の控えも直す。直さないと、画面の一覧と
 * Blueprint 欄が古い名前・絵を出し続ける（取り直すのは数十秒かかるので、送った値で直す）
 */
function patchMyAvatarList(avatarId: string, result: UploadResult, info: UploadInfo): void {
  const file = resultPathFor("list-avatars");
  try {
    const list = JSON.parse(fs.readFileSync(file, "utf-8")) as {
      myAvatars?: { id: string; name: string; description: string; releaseStatus: string; updatedAt: string; thumbnail: boolean }[];
    };
    const entry = list.myAvatars?.find((a) => a.id === avatarId);
    if (!entry) return;
    if (result.avatarName) entry.name = result.avatarName;
    if (info.description) entry.description = info.description;
    if (info.releaseStatus) entry.releaseStatus = info.releaseStatus;
    entry.updatedAt = new Date().toISOString();
    if (result.imageUpdated && info.thumbnailPath && fs.existsSync(info.thumbnailPath)) {
      // 名前は一覧と同じ {id}.jpg のまま（中身が PNG でも配るときに見分ける）
      fs.mkdirSync(avatarThumbDir(), { recursive: true });
      fs.copyFileSync(info.thumbnailPath, path.join(avatarThumbDir(), `${avatarId}.jpg`));
      entry.thumbnail = true;
    }
    fs.writeFileSync(file, JSON.stringify(list), "utf-8");
  } catch {
    // 一覧をまだ取っていない・読めないなら何もしない（次に取り直したときに正しくなる）
  }
}

// ---------------------------------------------------------------------------
// 残骸レコードの削除（batchmodeでよい。実測2.2秒）
// ---------------------------------------------------------------------------

export async function deleteAvatarRecord(
  avatarId: string,
  onLog: OnLog
): Promise<UploadRunOutcome> {
  const resultPath = resultPathFor("delete-record");
  const timeoutMs = config.upload.deleteRecordTimeoutMs;
  clearResult("delete-record");

  const run = await runUnityJob(
    {
      executeMethod: "UnibridgeUpload.DeleteAvatarRecord",
      requiresFreshDomain: true,
      selfExits: true,
      logPath: logPathFor("delete-record"),
      streamUnityLog: true,
      timeoutMs,
      tolerateNonZeroExit: true,
      extraArgs: [
        "-uploadAvatarId", avatarId,
        "-uploadResultPath", resultPath,
        "-uploadTimeout", String(unityTimeoutSeconds(timeoutMs)),
      ],
    },
    onLog
  );

  const outcome = finishOutcome(run, "delete-record", undefined, onLog);
  if (!outcome.result?.ok) {
    // ここで失敗すると空のレコードがVRChat側に残る。ジョブは失敗させず
    // 記録だけ残す（アップロード自体の結果を上書きしてしまわないため）
    onLog(
      `[Upload] レコード ${avatarId} を削除できませんでした。VRChat側に残っている可能性があります`,
      "warn"
    );
  }
  return outcome;
}

// ---------------------------------------------------------------------------
// 共通
// ---------------------------------------------------------------------------

/**
 * Unity側の自前タイムアウト（秒）。
 * backendのkillより手前に置いて、Unityに自分で後始末をさせる余地を残す。
 */
function unityTimeoutSeconds(timeoutMs: number): number {
  return Math.max(60, Math.round((timeoutMs - config.upload.unityTimeoutMarginMs) / 1000));
}

/**
 * 日本語や改行を含む説明文をコマンドライン引数に載せずに済むよう、
 * アバター情報はファイルで渡す（既存の -editsPath と同じ）。
 */
function writeUploadInfo(
  info: UploadInfo,
  onLog: OnLog,
  /** ファイル名の接尾辞。1回のexecuteで複数のinfoを書き分けるときに使う */
  suffix?: string
): string {
  // keepThumbnail が立っていたら**空のまま渡す**。ここで既定値を埋めると
  // 「サムネイルを送らない」が表現できず、同じ画像の再送でVRChatに拒否される
  const thumbnailPath = info.keepThumbnail
    ? ""
    : (info.thumbnailPath ?? defaultThumbnailPath() ?? "");

  if (info.keepThumbnail) {
    onLog("[Upload] サムネイルは送りません（現在の画像がそのまま残ります）");
  } else if (!info.thumbnailPath && thumbnailPath) {
    onLog(`[Upload] サムネイルにプレビュー撮影の画像を使います: ${thumbnailPath}`);
  }

  const payload = {
    name: info.name ?? "",
    description: info.description ?? "",
    tags: info.tags ?? [],
    // 空欄のまま渡す。Unity側が「新規なら private / 上書きならリモートの現在値」に
    // 倒す（tasks.mdの「上書きでは空欄はリモートの現在値を引き継ぐ」）。
    // ここで "private" を埋めてしまうと、指定していないのに
    // **公開中のアバターを上書きした瞬間に非公開へ変わる**
    releaseStatus: info.releaseStatus ?? "",
    thumbnailPath,
  };

  const infoPath = path.join(uploadDir(), suffix ? `info-${suffix}.json` : "info.json");
  fs.writeFileSync(infoPath, JSON.stringify(payload, null, 2), "utf-8");
  return infoPath;
}

/**
 * 結果JSONを読み、読めなければUnityログから理由を拾って onLog に出す。
 *
 * 結果JSONは成功・失敗にかかわらず必ず1つ書かれ、起動時に古いものは消される。
 * **無い＝結果を書く前にプロセスが死んだ**（backendのkillを含む）。
 */
export function finishOutcome(
  run: { exitCode: number; timedOut: boolean },
  phase: string,
  buildTarget: UploadBuildTarget | undefined,
  onLog: OnLog
): UploadRunOutcome {
  const result = readUploadResult(phase, buildTarget);

  if (result) {
    if (result.ok) {
      onLog(`[Upload] ${phase} 成功 (${(result.totalMs / 1000).toFixed(1)}秒)`);
      return { buildTarget, exitCode: run.exitCode, timedOut: run.timedOut, result };
    }

    onLog(`[Upload] ${phase} 失敗: ${result.errorCode} — ${result.error}`, "error");
    // SDKが握り潰した理由をログから拾えていたら、そのまま進捗ログにも出す。
    // 「失敗の理由を握り潰さない」（Phase 0以来の方針）はUIに出す前に
    // ジョブのログで成立させておく
    for (const issue of result.logIssues ?? []) {
      onLog(`[Upload] 理由: ${issue}`, "error");
    }
    return {
      buildTarget,
      exitCode: run.exitCode,
      timedOut: run.timedOut,
      result,
      logIssues: result.logIssues,
    };
  }

  const excerpt = extractUnityLogExcerpt(logPathFor(phase, buildTarget));
  for (const line of excerpt.lines) onLog(line, "error");
  onLog(
    run.timedOut
      ? `[Upload] ${phase} はタイムアウトで強制終了しました（結果JSONは書かれていません）`
      : `[Upload] ${phase} は結果JSONを書く前に終了しました (exitCode=${run.exitCode})`,
    "error"
  );

  return {
    buildTarget,
    exitCode: run.exitCode,
    timedOut: run.timedOut,
    result: null,
    logExcerpt: excerpt.summary ?? undefined,
    logIssues: excerpt.issues.length > 0 ? excerpt.issues : undefined,
  };
}

/**
 * 写しで新しく採番したアバターの Blueprint ID を、元のプロジェクトのシーンに書き戻す。
 * ★アップロードは写し（<id>@upload）で動き、採番した ID は写しのシーンにだけ保存されていた。元のシーンには
 *   ID が無いまま残り、次に上げると「新しいアバターには名前が要る」と言われた（2026-11-19、salt-avatar。
 *   本人の言う「ブループリントを見失う」）。元のシーンの PipelineManager に同じ ID を書く（操作履歴に載る）。
 *   元のシーンに別の ID が入っていたら書かない（どれが正しいか分からない）
 */
export async function writeBlueprintIdBack(
  base: string,
  target: { scenePath: string; targetId: string },
  blueprintId: string,
  onLog: OnLog,
): Promise<void> {
  const lines: string[] = [];
  await runInProject(base, () =>
    runUnityJob(
      {
        executeMethod: "UnibridgeTools.ReadComponentValues",
        idempotent: true,
        extraArgs: ["-targetId", target.targetId, "-componentType", "VRC.Core.PipelineManager", "-paths", "blueprintId", "-scenePath", target.scenePath],
      },
      (l) => {
        lines.push(l);
      },
    ),
  );
  let found: { found: boolean; componentIndex?: number; typeId?: string; values?: Record<string, string | null> } | null = null;
  for (const line of lines) {
    const m = /\[UnibridgeTools\] component-values (\{.*\})/.exec(line);
    if (m) found = JSON.parse(m[1]);
  }
  if (!found?.found || found.componentIndex === undefined || !found.typeId) {
    onLog(`[Upload] 元のシーンの Pipeline Manager が見つからず、Blueprint ID（${blueprintId}）を書き戻せませんでした`);
    return;
  }
  const now = found.values?.blueprintId ?? "";
  if (now === blueprintId) return;
  if (now) {
    onLog(`[Upload] 元のシーンには別の Blueprint ID（${now}）が入っているので、${blueprintId} は書き戻しません`);
    return;
  }
  const { queueFor } = await import("../jobs/queue.js");
  await queueFor(base).add("apply-edit", {
    name: "apply-edit",
    targetId: target.targetId,
    scenePath: target.scenePath,
    edits: [{ componentIndex: found.componentIndex, expectedTypeId: found.typeId, path: "blueprintId", type: "String", value: blueprintId }],
    // 画面が訳す取り決めの形（api-errors.ts の CODED_TEXT。ジョブの名前は `job_label.*`）
    label: `ub:job_label.write_back_blueprint_id${JSON.stringify({ id: blueprintId })} Write back the Blueprint ID (${blueprintId}) of the uploaded avatar`,
  } as never);
  onLog(`[Upload] 元のシーンに Blueprint ID（${blueprintId}）を書き戻します（次からは上書きになります）`);
}
