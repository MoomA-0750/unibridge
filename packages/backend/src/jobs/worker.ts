import { isCompileBlocked, trashAssetWithoutUnity } from "../files/compile-blocked.js";
import { perfSpan } from "../perf/trace.js";
import { sceneViewFlags } from "../unity/scene-view.js";
import { remoteEnv } from "../git/accounts.js";
import { Worker, type Job } from "bullmq";
import { isReadOnlyJob } from "./quiet.js";
import { markProjectWritten } from "./write-stamp.js";
import { EventEmitter } from "node:events";
import { forgetAssetScan } from "../files/asset-scan.js";
import { execFile } from "child_process";
import { promisify } from "util";
import fs from "fs";
import path from "path";
import { redis } from "../redis.js";
import { config } from "../config.js";
import { removeExtractedPackage } from "../files/zip-packages.js";
import { isUnityRunning, runUnityJob as runUnityJobRaw, stopUnityDaemon } from "../unity/process.js";

/**
 * 今のジョブの操作名（画面の label）。Unity の Undo の名前にする（Edit メニューの「元に戻す: ○○」）。
 * ジョブは1件ずつ流れるので、ジョブの初めに置いてそのまま使う
 */
/** 走っている仕事の操作名（プロジェクトごと。worker はプロジェクトごとに並んで走る） */
const undoNames = new Map<string, string | null>();

/** Unity を動かす。操作名があれば Unity の Undo の名前として渡す */
function runUnityJob(...args: Parameters<typeof runUnityJobRaw>): ReturnType<typeof runUnityJobRaw> {
  const [options, onLog] = args;
  const currentUndoName = undoNames.get(activeProjectId() ?? "") ?? null;
  if (!currentUndoName) return runUnityJobRaw(options, onLog);
  return runUnityJobRaw({ ...options, extraArgs: [...(options.extraArgs ?? []), "-undoName", currentUndoName] }, onLog);
}
import { runEditorWindowInput } from "../unity/editor-window-input.js";
import { tryPrepareInDaemon, writeBlueprintIdBack } from "../unity/upload.js";
import { runUploadExecute, runUploadFix, runUploadCheck, updateAvatarInfoOnly,
  listMyAvatars, resultPathFor, runUploadPrepare } from "../unity/upload.js";
import { runVrchatLogin } from "../unity/vrchat-login.js";
import { getCurrentProject, requireCurrentProjectPath } from "../projects/manager.js";
import { writeNewScript } from "../files/new-script.js";
import {
  beginHistoryEntry,
  finishHistoryEntry,
  revertToEntry,
} from "../history/store.js";
import { getDaemonPlayState, waitNdmfPreview } from "../unity/daemon.js";
import { pushLog, reportLog, type LogLevel, type LogSource, type OnLog } from "../logs/bus.js";
import { CodedError, errorText } from "../api-errors.js";
import { UnityCompileError } from "../unity/process.js";
import { peekQueue, queueFor, queueNameFor, setOnQueueCreated } from "./queue.js";
import { activeProjectId, baseProjectOf, isMirrorKey, isValidProjectId, runInProject } from "../projects/scope.js";
import { mirrorPathFor, mirrorSyncSettled, setMirrorWriterGuard, syncMirror } from "../projects/mirror.js";
import { syncEditorScripts } from "../projects/editor-scripts.js";
import { saveDirtyScenesNow } from "../unity/daemon.js";
import { poseArgs, type PreviewPose } from "./types.js";
import type { AnyJobData, JobName, StructuralEditJobData } from "./types.js";
import { recordMenuOutcome } from "../menus/outcomes.js";
import { runToolAdapter } from "../tools/adapter-run.js";
import { recordToolAdapterOutcome } from "../tools/adapter-outcomes.js";
import type { ToolAdapterRunResult } from "@unibridge/shared";
import type { MenuRunResult } from "@unibridge/shared";
import { recordImport } from "../booth/library.js";
import { startScan } from "../booth/library-scan.js";

const execFileAsync = promisify(execFile);

// ---------------------------------------------------------------------------
// BullMQ ワーカー：ジョブを順番に処理する
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// 構造的な変更 → Unity側メソッドの対応表（D2）
//
// 以前はここが `if (op === …) else if (op === …)` の連鎖で、opを1つ増やすたびに
// 30行伸びていた。opは今回で6つになる。**表にすると、どのopがPrefabモードに
// 対応していないのかが一目で分かる**（`prefab: null`）。
//
// 引数の組み立てで共通して効いている決まりごと:
//   空文字を引数の**値**として渡すとWindowsの引数変換で消え、次の引数を値として
//   読んでしまう。Prefabのルートは "" で表すので、**フラグごと省略する**
//   （inspector-dump・apply-editと同じ理由）。
// ---------------------------------------------------------------------------

type UnityJobSpec = { executeMethod: string; extraArgs: string[] };

/** その op のUnity側メソッド。`prefab` が null なら Prefabモード未対応 */
type StructuralEditEntry = {
  scene: (d: StructuralEditJobData) => UnityJobSpec;
  prefab: ((d: StructuralEditJobData) => UnityJobSpec) | null;
};

const STRUCTURAL_EDIT_OPS: Record<StructuralEditJobData["op"], StructuralEditEntry> = {
  // Prefab モードはまだ（Prefab の中は名前の並びで指すので、作り方が違う）
  "gameobject-op": {
    scene: (d) => {
      const a = d as Extract<StructuralEditJobData, { op: "gameobject-op" }>;
      return {
        executeMethod: "UnibridgeTools.GameObjectOp",
        extraArgs: [
          "-action", a.action,
          ...(a.targetIds?.length ? ["-targetIds", a.targetIds.join("|")] : []),
          ...(a.parentId ? ["-parentId", a.parentId] : []),
          ...(a.parentMode ? ["-parentMode", a.parentMode] : []),
          ...(a.siblingOf ? ["-siblingOf", a.siblingOf, "-place", a.place ?? "after"] : []),
          ...(a.active !== undefined ? ["-active", a.active ? "1" : "0"] : []),
          ...(a.newName ? ["-name", a.newName] : []),
          ...(a.folder ? ["-folder", a.folder] : []),
          ...(a.scenePath ? ["-scenePath", a.scenePath] : []),
        ],
      };
    },
    prefab: null,
  },
  "add-prefab": {
    scene: (d) => {
      const a = d as Extract<StructuralEditJobData, { op: "add-prefab" }>;
      return {
        executeMethod: "UnibridgeTools.AddPrefabInstance",
        extraArgs: [
          // 空はシーンのルート。**空文字の引数は渡さない**（省くとUnity側がルートに置く）
          ...(a.parentId ? ["-parentId", a.parentId] : []),
          "-addPrefabPath", a.addPrefabPath,
          ...(a.scenePath ? ["-scenePath", a.scenePath] : []),
        ],
      };
    },
    prefab: (d) => {
      const a = d as Extract<StructuralEditJobData, { op: "add-prefab" }>;
      return {
        executeMethod: "UnibridgeTools.AddPrefabInstanceToPrefab",
        extraArgs: [
          "-prefabPath", a.prefabPath!,
          ...(a.parentId ? ["-parentPath", a.parentId] : []),
          "-addPrefabPath", a.addPrefabPath,
        ],
      };
    },
  },
  "delete-gameobject": {
    scene: (d) => {
      const a = d as Extract<StructuralEditJobData, { op: "delete-gameobject" }>;
      return {
        executeMethod: "UnibridgeTools.DeleteGameObject",
        extraArgs: [
          "-targetId", a.targetId,
          ...(a.scenePath ? ["-scenePath", a.scenePath] : []),
        ],
      };
    },
    // 削除ではルート（""）は拒否対象。省略した結果Unity側が
    // 「ルート自身は削除できません」を返す形になる
    prefab: (d) => {
      const a = d as Extract<StructuralEditJobData, { op: "delete-gameobject" }>;
      return {
        executeMethod: "UnibridgeTools.DeleteGameObjectInPrefab",
        extraArgs: [
          "-prefabPath", a.prefabPath!,
          ...(a.targetId ? ["-targetPath", a.targetId] : []),
        ],
      };
    },
  },
  "revert-removed-gameobject": {
    scene: (d) => {
      const a = d as Extract<StructuralEditJobData, { op: "revert-removed-gameobject" }>;
      return {
        executeMethod: "UnibridgeTools.RevertRemovedGameObjectInScene",
        extraArgs: [
          "-instanceId", a.instanceId,
          "-assetId", a.assetId,
          ...(a.scenePath ? ["-scenePath", a.scenePath] : []),
        ],
      };
    },
    prefab: (d) => {
      const a = d as Extract<StructuralEditJobData, { op: "revert-removed-gameobject" }>;
      return {
        executeMethod: "UnibridgeTools.RevertRemovedGameObjectInPrefab",
        extraArgs: [
          "-prefabPath", a.prefabPath!,
          ...(a.instanceId ? ["-instancePath", a.instanceId] : []),
          "-assetId", a.assetId,
        ],
      };
    },
  },
  "revert-removed-component": {
    scene: (d) => {
      const a = d as Extract<StructuralEditJobData, { op: "revert-removed-component" }>;
      return {
        executeMethod: "UnibridgeTools.RevertRemovedComponentInScene",
        extraArgs: [
          "-instanceId", a.instanceId,
          "-assetId", a.assetId,
          ...(a.scenePath ? ["-scenePath", a.scenePath] : []),
        ],
      };
    },
    prefab: (d) => {
      const a = d as Extract<StructuralEditJobData, { op: "revert-removed-component" }>;
      return {
        executeMethod: "UnibridgeTools.RevertRemovedComponentInPrefab",
        extraArgs: [
          "-prefabPath", a.prefabPath!,
          ...(a.instanceId ? ["-instancePath", a.instanceId] : []),
          "-assetId", a.assetId,
        ],
      };
    },
  },
  // 付け外しは**まずシーンのみ**。Prefabアセット側は後回し（D2）
  "add-component": {
    scene: (d) => {
      const a = d as Extract<StructuralEditJobData, { op: "add-component" }>;
      return {
        executeMethod: "UnibridgeTools.AddComponentToGameObject",
        extraArgs: [
          "-targetId", a.targetId,
          "-typeId", a.typeId,
          ...(a.scriptGuid ? ["-scriptGuid", a.scriptGuid] : []),
          ...(a.scenePath ? ["-scenePath", a.scenePath] : []),
        ],
      };
    },
    prefab: null,
  },
  "remove-component": {
    scene: (d) => {
      const a = d as Extract<StructuralEditJobData, { op: "remove-component" }>;
      return {
        executeMethod: "UnibridgeTools.RemoveComponentFromGameObject",
        extraArgs: [
          "-targetId", a.targetId,
          "-componentIndex", String(a.componentIndex),
          // 添字だけでなく型も送る（D24）。食い違えば stale_view で拒否される
          "-expectedTypeId", a.expectedTypeId,
          ...(a.scenePath ? ["-scenePath", a.scenePath] : []),
        ],
      };
    },
    prefab: null,
  },
};

/**
 * 「画面の一覧が古い」だけは、Unityの生の失敗ではなく**コード付きのエラー**に直す（D24）。
 *
 * componentIndex は誰も何もしていなくてもずれるので、これは壊れたときではなく
 * **通常運転で起きる**。ログに `System.Exception: stale_view: …` と出るだけでは、
 * 画面は「Unityで何かが失敗した」としか言えず、ユーザーは打つ手が分からない。
 *
 * **`stale_view:` という前置きはC#側との取り決め**
 * （`UnibridgeComponents.cs` の `ResolveComponentAt`）。片方だけ変えないこと。
 */
async function runUnityJobMappingStaleView(
  spec: UnityJobSpec,
  onLog: OnLog
): Promise<void> {
  try {
    await runUnityJob(spec, onLog);
  } catch (e) {
    if (e instanceof Error && e.message.includes("stale_view:")) {
      throw new CodedError("stale_view", {});
    }
    throw e;
  }
}

/**
 * メニュー実行の結果ファイルに、**それを作ったジョブのidを焼き込む**（F44-2b）。
 *
 * ★**なぜUnityに書かせないのか。** このファイルを書くのはUnity側で、
 *   backendのジョブidを知らない。渡すには引数を1つ増やしてUnity側の
 *   コードも足すことになる——L4以降「Unityにコードを足さない」で通してきたので、
 *   **読んだ直後にbackendが足す**形にした。
 *
 * **失敗させない。** 身元が付かなければ読む側が使わないだけで、
 * 実行そのものは終わっている。ここで投げると成功を失敗として報告することになる。
 */
function stampJobIdOnMenuRun(jobId: string, onLog: OnLog): void {
  const resultPath = path.join(config.screenshotDir, "menu-run.json");
  try {
    const result = JSON.parse(fs.readFileSync(resultPath, "utf-8")) as MenuRunResult;
    result.jobId = jobId;
    fs.writeFileSync(resultPath, JSON.stringify(result, null, 2), "utf-8");
  } catch (e) {
    onLog(`[Menus] 実行結果にジョブidを焼き込めませんでした: ${String(e)}`);
  }
}

/**
 * メニュー実行の結果ファイルを読んで、振る舞いの記録に畳み込む（D10''）。
 *
 * **失敗させない。** これは観測の蓄積であって、実行の一部ではない。
 * 記録が取れなかったからといって、成功した実行を失敗として報告する理由は無い。
 */
function recordMenuOutcomeFromFile(onLog: OnLog): void {
  const resultPath = path.join(config.screenshotDir, "menu-run.json");
  try {
    const result = JSON.parse(fs.readFileSync(resultPath, "utf-8")) as MenuRunResult;
    recordMenuOutcome(result);
  } catch (e) {
    onLog(`[Menus] 実行結果を読めなかったので記録を残しませんでした: ${String(e)}`);
  }
}

function buildStructuralEditJob(data: StructuralEditJobData): UnityJobSpec {
  const entry = STRUCTURAL_EDIT_OPS[data.op];
  const wantsPrefab = "prefabPath" in data && Boolean(data.prefabPath);
  if (!wantsPrefab) return entry.scene(data);
  if (!entry.prefab) throw new CodedError("prefab_mode_unsupported", { op: data.op });
  return entry.prefab(data);
}

/**
 * ジョブの種類を、ログパネルの絞り込みで使う出どころに割り当てる。
 *
 * **実装の都合（ジョブかどうか）ではなく、ユーザーから見て何の話かで切る。**
 * git pull もアップロードもジョブだが、探すときは「Git」「アップロード」で探す
 */
function logSourceForJob(name: JobName): LogSource {
  switch (name) {
    case "git-pull":
      return "git";
    case "upload-prepare":
    case "upload-execute":
    case "vrchat-login":
    case "upload-fix":
    case "upload-check":
    case "upload-update-info":
    case "upload-list-avatars":
      return "upload";
    case "history-revert":
      return "history";
    default:
      return "unity";
  }
}

/** 写しで走らせるときの目印（画面の段階の一覧は今は照合しない） */
const MIRROR_START_LINE = "[Upload] 元のプロジェクトの Unity を止めずに、写しで走らせます";
const MIRROR_WAITED_LINE = "[Upload] アップロード用の写しを揃え終えるまで待ちました";
/** 撮影の段階の目印（画面の段階の一覧が照合する。`frontend/lib/upload-steps.ts` と1文字ずつ揃えること） */
const UPLOAD_THUMBNAIL_START_LINE = "[Upload] サムネイルを今の視点で撮ります";
const UPLOAD_THUMBNAIL_DONE_LINE = "[Upload] サムネイルを撮りました";

/** シーンを撮って latest.png に置き、今のプロジェクトのサムネイルにもする（撮影のジョブとアップロードで使う） */
async function captureScreenshot(
  data: { scenePath?: string; pose?: PreviewPose; width?: number; height?: number; view?: string },
  onLog: (line: string) => Promise<void> | void
): Promise<void> {
  // ★写しの列の中（アップロードのサムネイル）でも、撮るのは元のプロジェクトの常駐で。写しで撮ると、
  //   写しの常駐をわざわざ起こし（直後の GUI の実行で止める）、立てる数の上限にも数えられて本人の
  //   ほかのプロジェクトの常駐を止めかねなかった（2026-11-15 のレビュー）。写しは揃えた直後なので中身は同じ。
  //   結果の置き場（config.screenshotDir）は写しでも元のプロジェクトのもの
  const scope = activeProjectId();
  const base = isMirrorKey(scope) ? baseProjectOf(scope!) : null;
  const run = async () => {
    // 書き換えの直後なら、NDMF のプレビューが組み上がるのを待ってから撮る（途中の素の姿を撮らない）
    const waited = await waitNdmfPreview(4000);
    if (waited >= 300) console.log(`[Worker] NDMF のプレビューを ${waited}ms 待って撮ります`);
    return runUnityJob(
    {
      executeMethod: "UnibridgeTools.CaptureScreenshot", idempotent: true,
      extraArgs: [
        ...(data.scenePath ? ["-scenePath", data.scenePath] : []),
        // 視点が渡っていればその視点で撮る（Q28）。無ければ自動フレーミング
        ...poseArgs(data.pose),
        ...(data.width && data.height
          ? ["-width", String(Math.round(data.width)), "-height", String(Math.round(data.height))]
          : []),
        ...(sceneViewFlags(data.view) ? ["-sceneView", sceneViewFlags(data.view)!] : []),
      ],
    },
    onLog
  );
  };
  await (base ? runInProject(base, run) : run());
  // スクリーンショットを現在のプロジェクトのサムネイルとして保存（写しなら元のプロジェクトの）
  const current = base ? { id: base } : getCurrentProject();
  if (current) {
    const srcPath = path.join(config.screenshotDir, "latest.png");
    if (fs.existsSync(srcPath)) {
      fs.mkdirSync(config.thumbnailsDir, { recursive: true });
      const destPath = path.join(config.thumbnailsDir, `${current.id}.png`);
      fs.copyFileSync(srcPath, destPath);
      await onLog(`[Worker] Thumbnail saved: ${destPath}`);
    }
  }
}

// 写しを揃える前に、元のプロジェクトで走っている書き換えの仕事（取り込みなど）が終わるのを待つ（projects/mirror.ts）
setMirrorWriterGuard(async (base, onLog) => {
  const deadline = Date.now() + 60 * 60_000;
  let told = false;
  for (;;) {
    const q = peekQueue(base);
    const active = q ? await q.getActive().catch(() => []) : [];
    const writer = active.find((j) => j?.data && !isReadOnlyJob(j.data));
    if (!writer) return;
    if (!told) {
      told = true;
      await onLog?.(`[Mirror] 元のプロジェクトで「${writer.data.name}」が終わるのを待ってから写しを揃えます`);
    }
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${writer.data.name} on ${base}`);
    await new Promise((r) => setTimeout(r, 1000));
  }
});

/**
 * 仕事が終わった（成功・失敗とも）ことを、同じプロセスの中に知らせる（`settled`、引数は仕事の id）。
 * 終わるのを待つ要求が、Redis を細かく読みに行かずに済むように
 */
export const jobEvents = new EventEmitter();
jobEvents.setMaxListeners(0);

/**
 * 同じ仕事を、この起動の中で2度走らせない（2度目には1度目の結末を返す）。
 *
 * 重い処理の最中（アップロードのビルドで PC が埋まっている間など）は、仕事の列（Redis）への
 * 「まだ走っています」の知らせ（鍵の延長）が間に合わないことがある。間に合わないと列は
 * 止まった仕事とみなして積み直し、1度目が終わった後にもう一度渡してくる。それを下の (a) が
 * 「起動し直した」と読んで失敗にしていた（2026-11-01、アップロードは済んでいたのに失敗と出た）
 */
const runsInThisProcess = new Map<string, Promise<unknown>>();
/** 結末を覚えておく長さ。積み直しは1度目が終わってすぐ渡されるので、短くてよい */
const RUN_MEMORY_MS = 60 * 60 * 1000;

function onceInThisProcess(run: (job: Job<AnyJobData>) => Promise<unknown>) {
  return (job: Job<AnyJobData>): Promise<unknown> => {
    const id = job.id;
    if (!id) return run(job);
    const earlier = runsInThisProcess.get(id);
    if (earlier) {
      pushLog(
        logSourceForJob(job.data.name),
        `[Worker] ${job.data.name} (id=${id}) は走らせ済みなので、その結果を使います`,
      );
      return earlier;
    }
    const p = run(job);
    runsInThisProcess.set(id, p);
    const forget = () => {
      setTimeout(() => runsInThisProcess.delete(id), RUN_MEMORY_MS).unref();
    };
    p.then(forget, forget);
    return p;
  };
}

/**
 * 仕事の列ごとに worker を立てる（列はプロジェクトごと。jobs/queue.ts）。★1本ずつ（concurrency 1）は
 * プロジェクトの中だけの決まりで、別のプロジェクトの仕事は並んで走る（Unity の常駐も別）
 */
const workers = new Map<string, Worker<AnyJobData>>();

export function startWorker() {
  setOnQueueCreated((key) => {
    if (!workers.has(key)) workers.set(key, startWorkerFor(key));
  });
  // 名乗らない要求の列（従来の列）と、前に使ったプロジェクトの列。積んだまま backend が
  // 起動し直した仕事を拾う
  queueFor("");
  for (const id of previouslyUsedProjects()) queueFor(id);
}

/** Unity の結果の置き場がある（前に Unity を使った）プロジェクト */
function previouslyUsedProjects(): string[] {
  try {
    return fs
      .readdirSync(path.join(config.screenshotBaseDir, "projects"), { withFileTypes: true })
      .filter((d) => d.isDirectory() && isValidProjectId(d.name))
      .map((d) => d.name);
  } catch {
    return [];
  }
}

function startWorkerFor(projectKey: string) {
  const inScope = <T,>(fn: () => T): T => (projectKey ? runInProject(projectKey, fn) : fn());
  const worker = new Worker<AnyJobData>(
    queueNameFor(projectKey),
    onceInThisProcess((job: Job<AnyJobData>) => inScope(() => perfSpan("job", String(job.data?.name ?? job.name), projectKey || null, () => processJobCoded(job)))),
    {
      connection: redis,
      concurrency: 1,
      // 鍵の延長が遅れても積み直されないだけの余裕（既定は30秒）。PC が埋まると Redis も
      // 遅れ、30秒では足りなかった。起動し直した後に止まった仕事が失敗になるのは、この分遅れる
      lockDuration: 120_000,
    }
  );
  worker.on("completed", (job) => {
    if (!job.data || !isReadOnlyJob(job.data)) markProjectWritten(projectKey);
  });
  worker.on("failed", (job) => {
    if (!job?.data || !isReadOnlyJob(job.data)) markProjectWritten(projectKey);
  });
  return attachWorkerHandlers(worker);
}

/**
 * 失敗の理由は BullMQ が文字列（failedReason）にするので、CodedError の code が落ちる。
 * `ub:<code>{…} <英語>` の形（api-errors.ts の errorText）にして投げ直し、画面が訳せるようにする
 */
async function processJobCoded(job: Job<AnyJobData>): Promise<unknown> {
  try {
    return await processJob(job);
  } catch (e) {
    if (e instanceof CodedError) {
      const wrapped = new Error(errorText(e));
      wrapped.stack = e.stack;
      throw wrapped;
    }
    throw e;
  }
}

async function processJob(job: Job<AnyJobData>): Promise<unknown> {
  {
    {
      const { name } = job.data;
      const label = (job.data as { label?: unknown }).label;
      undoNames.set(activeProjectId() ?? "", typeof label === "string" && label.trim() ? label.trim().slice(0, 120) : null);
      await job.log(`[Worker] start job: ${name} (id=${job.id})`);

      const source = logSourceForJob(name);
      pushLog(source, `[Worker] start job: ${name} (id=${job.id})`);

      // ジョブのログはこの1か所しか通らないので、ここで集約バスにも流せば
      // 全種類が漏れなく載る（各caseには手を入れない）。
      //
      // `level` を受け取るのは、Unityログの抜粋のように
      // **呼び出し先が「これはエラーだ」と知っている**行があるため。
      // 既定のinfoのままだと、集約ログで他の進捗に埋もれる
      const onLog = async (line: string, level: LogLevel = "info") => {
        pushLog(source, line, level);
        // ★呼ぶ側の多く（Unity の出力の1行ごと）は待たずに捨てるので、ここで投げない。Redis の異常や
        //   消えた仕事で reject すると、受け手の無い reject で backend ごと落ちかねなかった（2026-11-15 のレビュー）
        await job.log(line).catch(() => undefined);
      };

      // ★(a) backend が起動し直して途中で止まった仕事を、最初からやり直さない。
      //   仕事の列は止まった仕事を自動で積み直すが、取り込み・アップロードのように Unity が
      //   途中まで書き込んでいる仕事は、やり直すと「済んでいるのに終われない」などになる
      //   （2026-11-01 に取り込みが30分の時間切れで失敗した）。何が起きたか分かる失敗にする。
      //   画面が自分で頼む読むだけの仕事は、やり直しても害が無いのでそのまま走らせる
      if (((job.attemptsStarted ?? 1) > 1 || (job.stalledCounter ?? 0) > 0) && !isReadOnlyJob(job.data)) {
        // 前置き `interrupted_by_restart:` は画面との取り決め（frontend の lib/jobs.ts が訳す）
        throw new Error(
          "interrupted_by_restart: The unibridge server restarted, so this operation was interrupted (Unity was closed too). " +
            "It may have been partly applied. Check the result and retry if needed.",
        );
      }

      /** ジョブの戻り値（BullMQのreturnvalueに載る）。使うのはアップロードだけ */
      let returnValue: unknown = undefined;

      // -----------------------------------------------------------------
      // 操作履歴: 書き込むジョブは、実行前に対象ファイルを控える（T1）。
      //
      // **switchの外側で1回だけ行い、既存の各caseには手を入れない。**
      // 書き込む操作は全部ジョブを通り、ジョブのデータに対象ファイルが
      // 入っている（scenePath / prefabPath）ので、ここ1箇所で全種類拾える。
      // 記録対象かどうかの判定は history/store.ts が持つ
      // -----------------------------------------------------------------
      // ★Play 中のシーンの編集は保存されず、抜けると消える。履歴（戻す棚）に載せると戻せる操作に
      //   見えるので載せない（Prefab アセットの編集は Play 中でも残るので載せる）
      const playing =
        !("prefabPath" in job.data && job.data.prefabPath) &&
        (await getDaemonPlayState())?.playState === "playing";
      const history = playing ? null : beginHistoryEntry(job.data, String(job.id ?? ""));
      if (history?.entry.snapshot) {
        await onLog(`[History] 操作前の控えを作成: ${history.entry.assetPath}`);
      } else if (history?.entry.snapshotError) {
        // 控えが取れなかったことは黙って飲み込まない（画面にも出る）
        await onLog(`[History] 控えなし: ${history.entry.snapshotError}`);
      }

      try {
        // ★写しの列で走っている（元のプロジェクトの Unity を止めずに上げる。projects/mirror.ts）なら、
        //   シーンの中身を使う仕事（下調べ・アップロード）の前と、写しがまだ無いときに、元の未保存の
        //   シーンを保存して写しを元に揃える
        const scope = activeProjectId();
        /** 下調べを元の常駐で済ませた結果（済ませられなければ null。写しの Unity で下調べする） */
        let daemonPrepared: Awaited<ReturnType<typeof tryPrepareInDaemon>> = null;
        /** 元の未保存のシーンをもう保存した（2回呼ばない） */
        let savedBase = false;
        if (isMirrorKey(scope)) {
          const base = baseProjectOf(scope!);
          const needsScene = name === "upload-prepare" || name === "upload-execute" || name === "upload-bench";
          if (name === "upload-prepare") {
            // 下調べはまず元の常駐で（読むだけなので写しは要らない）。できなければ写しを揃えて写しの Unity で
            await runInProject(base, () => saveDirtyScenesNow(onLog));
            savedBase = true;
            const d = job.data as { scenePath?: string; targetId?: string; targetPath?: string; buildTarget?: string };
            daemonPrepared = await tryPrepareInDaemon(
              { scenePath: d.scenePath, targetId: d.targetId, targetPath: d.targetPath, buildTarget: d.buildTarget as never },
              onLog,
            );
          }
          if (!daemonPrepared && (needsScene || !fs.existsSync(path.join(mirrorPathFor(base), "Assets")))) {
            await onLog(MIRROR_START_LINE);
            if (!savedBase) await runInProject(base, () => saveDirtyScenesNow(onLog));
            syncEditorScripts(await syncMirror(base, onLog, { id: String(job.id), name }));
          }
        } else if (scope && !isReadOnlyJob(job.data) && (await mirrorSyncSettled(scope))) {
          // 写しを揃えている間は待たせた（揃えている最中に書き換えると、写しが半端になる）
          await onLog(MIRROR_WAITED_LINE);
        }
        switch (name) {
          case "screenshot":
            await captureScreenshot(job.data, onLog);
            break;

          case "fbx-import":
            await runUnityJob(
              {
                executeMethod: "UnibridgeTools.ImportFbx",
                extraArgs: ["-fbxPath", job.data.fbxPath],
                // AssetDatabase.Refresh() がドメインリロードを起こし、常駐の
                // 待ち受けが飛ぶため、この処理だけは毎回起動し直す
                requiresFreshDomain: true,
                saveDirtyScenesFirst: true,
              },
              onLog
            );
            break;

          case "scene-build":
            await runUnityJob(
              {
                executeMethod: "UnibridgeTools.BuildScene",
                extraArgs: ["-scenePath", job.data.scenePath],
              },
              onLog
            );
            break;

          case "package-import":
            // zip から取り出したものは、成否にかかわらず終わったら消す
            // （プロジェクトの外の一時置き場。残すと数百MBずつ溜まる）
            try {
              await runUnityJob(
                {
                  executeMethod: "UnibridgeTools.ImportPackage",
                  extraArgs: ["-packagePath", job.data.packagePath],
                  // 常駐を止めて起動し直すので、未保存のシーンは先に保存する（黙って捨てていた）
                  saveDirtyScenesFirst: true,
                  // 理由は fbx-import と同じ（AssetDatabase.Refresh() による
                  // ドメインリロードで常駐の待ち受けが飛ぶ）
                  requiresFreshDomain: true,
                  // 取り込みは次のエディタ更新で走る。`-quit` を付けると
                  // 取り込む前に終わるので、Unity側が取り込み済みを確かめてから自分で終わる
                  selfExits: true,
                  streamUnityLog: true,
                  // 揃わないまま居座ったときの保険（大きいアバターでも数分）
                  timeoutMs: 30 * 60 * 1000,
                },
                onLog
              );
              // ライブラリ: 落としたものを取り込んだら、どのプロジェクトに入れたかを控える
              recordImport(baseProjectOf(activeProjectId() ?? "") || null, (job.data as { runKey?: string }).runKey);
              // 取り込んだあとの品ごとの整理を裏で更新する（読むだけ）
              const scanProject = baseProjectOf(activeProjectId() ?? "");
              if (scanProject) startScan(scanProject).done.catch(() => undefined);
            } finally {
              removeExtractedPackage(job.data.packagePath);
            }
            break;

          case "list-scenes":
            await runUnityJob(
              { executeMethod: "UnibridgeTools.ListScenes", idempotent: true },
              onLog
            );
            break;

          case "scene-save":
            await runUnityJob(
              {
                executeMethod: "UnibridgeTools.SaveOpenScene",
                extraArgs: ["-scenePath", job.data.scenePath],
              },
              onLog
            );
            break;

          case "undo-op": {
            // ★Undo の積み重ねは動いている Unity の中にしか無い。止まっていれば「何も無い」が正しい答えで、
            //   メニューバーを開くたびに Unity を起こしていた（2026-11-13）
            if (job.data.action === "state" && !isUnityRunning()) {
              returnValue = { undo: "", redo: "", did: "" };
              break;
            }
            fs.mkdirSync(config.screenshotDir, { recursive: true });
            const resultPath = path.join(config.screenshotDir, `undo-op-${job.id}.json`);
            fs.rmSync(resultPath, { force: true });
            let done: unknown = null;
            await runUnityJob(
              {
                executeMethod: "UnibridgeTools.UndoOp",
                idempotent: job.data.action === "state",
                extraArgs: [
                  "-action", job.data.action,
                  ...(job.data.scenePath ? ["-scenePath", job.data.scenePath] : []),
                  "-resultPath", resultPath,
                ],
              },
              async (line, level) => {
                const m = /\[UnibridgeTools\] undo-op (\{.*\})/.exec(line);
                if (m) done = JSON.parse(m[1]);
                await onLog(line, level);
              },
            );
            if (!done && fs.existsSync(resultPath)) done = JSON.parse(fs.readFileSync(resultPath, "utf-8"));
            fs.rmSync(resultPath, { force: true });
            returnValue = done;
            break;
          }

          case "asset-refresh":
            await runUnityJob(
              {
                executeMethod: "UnibridgeTools.RefreshAssets",
                // スクリプトを含むとコンパイルとドメインリロードが起き、常駐の待ち受けが飛ぶ。そのときだけ起動し直す
                requiresFreshDomain: job.data.scripts === true,
                saveDirtyScenesFirst: true,
              },
              onLog
            );
            break;

          case "asset-op": {
            const d = job.data;
            if (d.op === "create" && d.kind === "script") {
              // スクリプトはコンパイルが要る。ファイルを書いて、Unity を起動し直して読み込ませる
              returnValue = { path: writeNewScript(requireCurrentProjectPath(), d.path, d.newName ?? "NewScript") };
              await runUnityJob(
                { executeMethod: "UnibridgeTools.RefreshAssets", requiresFreshDomain: true, saveDirtyScenesFirst: true },
                onLog,
              );
              break;
            }
            let done: { path: string } | null = null;
            fs.mkdirSync(config.screenshotDir, { recursive: true });
            const resultPath = path.join(config.screenshotDir, `asset-op-${job.id}.json`);
            fs.rmSync(resultPath, { force: true });
            const assetOp = runUnityJob(
              {
                executeMethod: "UnibridgeTools.AssetOp",
                // スクリプトを動かす・消すとコンパイルとドメインリロードが起きる。そのときだけ起動し直す
                requiresFreshDomain: d.scripts === true,
                saveDirtyScenesFirst: d.scripts === true,
                extraArgs: [
                  "-op", d.op,
                  "-path", d.path,
                  ...(d.dest ? ["-dest", d.dest] : []),
                  ...(d.newName ? ["-name", d.newName] : []),
                  ...(d.kind ? ["-kind", d.kind] : []),
                  ...(d.typeName ? ["-typeName", d.typeName] : []),
                  "-resultPath", resultPath,
                ],
              },
              async (line, level) => {
                const m = /\[UnibridgeTools\] asset-op (\{.*\})/.exec(line);
                if (m) done = JSON.parse(m[1]);
                await onLog(line, level);
              },
            );
            try {
              await assetOp;
            } catch (e) {
              if (!isCompileBlocked(e)) throw e;
              if (d.op !== "delete") {
                // 削除のほかは Unity が要る。理由は表示の言語で出す
                if (e instanceof UnityCompileError) throw new CodedError("unity_compile_error", { detail: e.errors[0] });
                throw e;
              }
              await trashAssetWithoutUnity(requireCurrentProjectPath(), d.path);
              await onLog(`[asset-op] Unity can't start (compile error). Moved to the trash without Unity: ${d.path}`, "info");
              done = { path: d.path };
            }
            if (!done && fs.existsSync(resultPath)) done = JSON.parse(fs.readFileSync(resultPath, "utf-8"));
            fs.rmSync(resultPath, { force: true });
            if (!done) throw new Error("Unity reported success but returned no path");
            returnValue = done;
            break;
          }

          case "asset-duplicate": {
            let duplicated: { source: string; path: string } | null = null;
            await runUnityJob(
              {
                executeMethod: "UnibridgeTools.DuplicateAsset",
                extraArgs: ["-assetPath", job.data.assetPath],
              },
              async (line, level) => {
                const m = /\[UnibridgeTools\] duplicated (\{.*\})/.exec(line);
                if (m) duplicated = JSON.parse(m[1]);
                await onLog(line, level);
              }
            );
            if (!duplicated) throw new Error("Unity reported success but returned no duplicated path");
            returnValue = duplicated;
            break;
          }

          case "scene-create":
            await runUnityJob(
              {
                executeMethod: "UnibridgeTools.CreateScene",
                extraArgs: ["-scenePath", job.data.scenePath],
              },
              onLog
            );
            break;

          case "hierarchy-dump":
            // prefabPathが指定されていればPrefab版のUnityメソッドを呼ぶ
            // （ジョブ種別は増やさず、既存のhierarchy-dumpのまま分岐する。Phase 2タスク4）
            await runUnityJob(
              job.data.prefabPath
                ? {
                    executeMethod: "UnibridgeTools.DumpPrefabHierarchy", idempotent: true,
                    extraArgs: ["-prefabPath", job.data.prefabPath],
                  }
                : {
                    executeMethod: "UnibridgeTools.DumpHierarchy", idempotent: true,
                    extraArgs: job.data.scenePath
                      ? ["-scenePath", job.data.scenePath]
                      : [],
                  },
              onLog
            );
            break;

          case "inspector-dump":
            await runUnityJob(
              job.data.prefabPath
                ? {
                    executeMethod: "UnibridgeTools.DumpPrefabGameObjectDetail", idempotent: true,
                    // targetIdが""（Prefabルート自身）の場合、空文字を
                    // コマンドライン引数の値として渡すとWindowsの引数変換で
                    // 消えてしまう（実機で確認: 次の引数(-quit)を誤って
                    // 値として読んでしまうバグが発生した）。フラグごと
                    // 省略することでC#側のデフォルト値（""）に委ねる
                    extraArgs: [
                      "-prefabPath", job.data.prefabPath,
                      ...(job.data.targetId ? ["-targetPath", job.data.targetId] : []),
                      ...(job.data.headerOnly ? ["-headerOnly", "1"] : []),
                      ...(job.data.headerOnly && job.data.ownTypes ? ["-ownTypes", job.data.ownTypes] : []),
                    ],
                  }
                : {
                    executeMethod: "UnibridgeTools.DumpGameObjectDetail", idempotent: true,
                    extraArgs: [
                      "-targetId", job.data.targetId,
                      ...(job.data.scenePath ? ["-scenePath", job.data.scenePath] : []),
                      ...(job.data.headerOnly ? ["-headerOnly", "1"] : []),
                      ...(job.data.headerOnly && job.data.ownTypes ? ["-ownTypes", job.data.ownTypes] : []),
                      ...(job.data.deep ? ["-deepAll", "1"] : []),
                    ],
                  },
              onLog
            );
            break;

          case "apply-edit": {
            // 編集内容はコマンドライン引数の長さ・エスケープ問題を避けるため
            // 一時JSONファイルに書き出してからUnityへパスだけ渡す
            fs.mkdirSync(config.screenshotDir, { recursive: true });
            const editsPath = path.join(config.screenshotDir, "edits.json");
            fs.writeFileSync(editsPath, JSON.stringify({ edits: job.data.edits }));

            await runUnityJobMappingStaleView(
              job.data.prefabPath
                ? {
                    executeMethod: "UnibridgeTools.ApplyPrefabGameObjectEdit",
                    // 理由はinspector-dumpの分岐と同じ（targetId=""をそのまま
                    // 渡すとWindowsの引数変換で消えるため、フラグごと省略する）
                    extraArgs: [
                      "-prefabPath", job.data.prefabPath,
                      ...(job.data.targetId ? ["-targetPath", job.data.targetId] : []),
                      "-editsPath", editsPath,
                    ],
                  }
                : {
                    executeMethod: "UnibridgeTools.ApplyGameObjectEdit",
                    extraArgs: [
                      "-targetId", job.data.targetId,
                      "-editsPath", editsPath,
                      ...(job.data.scenePath ? ["-scenePath", job.data.scenePath] : []),
                      // 録画モード: シーンに書かずにクリップへキーを打つ
                      ...(job.data.record
                        ? [
                            "-recordClip", job.data.record.clipPath,
                            "-recordRoot", job.data.record.rootId,
                            "-recordTime", String(job.data.record.time),
                          ]
                        : []),
                    ],
                  },
              onLog
            );
            break;
          }

          case "animator-edit": {
            fs.mkdirSync(config.screenshotDir, { recursive: true });
            const opsPath = path.join(config.screenshotDir, "animator-edit.json");
            // JsonUtility は省いた欄を既定値にするので、そのまま渡す（index だけは -1 を既定にする）
            fs.writeFileSync(
              opsPath,
              JSON.stringify({ ops: job.data.ops.map((o) => ({ index: -1, conditions: [], ...o })) }),
            );
            await runUnityJobMappingStaleView(
              {
                executeMethod: "UnibridgeTools.EditAnimatorController",
                extraArgs: ["-controllerPath", job.data.controllerPath, "-opsFile", opsPath],
              },
              onLog
            );
            break;
          }

          case "bake": {
            // 始めて（すぐ返る）、終わるまで2秒おきに様子を聞く。聞くたびに進み具合をログに出す
            // （裏の仕事の一覧に最後の行として出る）。聞く呼び出しが無操作の計時を始め直すので、
            // 長いベイクの途中で常駐が止まらない
            const bake = job.data;
            const BAKE_LINE = /^\[UnibridgeBake\] (\{.*\})$/;
            const ask = async (op: string) => {
              let st: { running?: boolean; progress?: number } | null = null;
              await runUnityJob(
                {
                  executeMethod: "UnibridgeTools.BakeOp",
                  extraArgs: ["-op", op, "-kind", bake.kind, ...(op === "start" ? ["-scenePath", bake.scenePath] : [])],
                },
                async (line, level) => {
                  const m = BAKE_LINE.exec(line);
                  if (m) st = JSON.parse(m[1]);
                  else await onLog(line, level);
                },
              );
              return (st ?? {}) as { running?: boolean; progress?: number };
            };
            let st = await ask("start");
            let lastPct = -1;
            const started = Date.now();
            while (st.running) {
              await new Promise((r) => setTimeout(r, 2000));
              st = await ask("status");
              const pct = Math.round((st.progress ?? 0) * 100);
              if (pct !== lastPct) {
                lastPct = pct;
                // 形は画面（BakePanel）との取り決め: `[UnibridgeBake] <lighting|occlusion> <pct>% (<秒>s)`。画面が訳して出す
                await onLog(`[UnibridgeBake] ${bake.kind} ${pct}% (${Math.round((Date.now() - started) / 1000)}s)`, "info");
              }
            }
            // 結果（LightingData・オクルージョンのデータ）の参照をシーンに保存する
            await runUnityJob({ executeMethod: "UnibridgeTools.SaveOpenScene", extraArgs: ["-scenePath", bake.scenePath] }, onLog);
            break;
          }

          case "anim-edit": {
            // 操作は一時JSONで渡す（values-edit と同じ）
            fs.mkdirSync(config.screenshotDir, { recursive: true });
            const opsPath = path.join(config.screenshotDir, "anim-edit.json");
            fs.writeFileSync(
              opsPath,
              JSON.stringify({
                ops: job.data.ops.map((o) => ({
                  op: o.op,
                  path: o.path ?? "",
                  type: o.type ?? "",
                  property: o.property ?? "",
                  time: o.time ?? 0,
                  newTime: o.newTime ?? 0,
                  value: o.value ?? 0,
                  loop: !!o.loop,
                })),
              }),
            );
            await runUnityJobMappingStaleView(
              {
                executeMethod: "UnibridgeTools.EditAnimationClip",
                extraArgs: ["-clipPath", job.data.clipPath, "-opsFile", opsPath],
              },
              onLog
            );
            break;
          }

          case "values-edit": {
            // 値は一時JSONで渡す（apply-edit と同じ理由）
            fs.mkdirSync(config.screenshotDir, { recursive: true });
            const bindingsPath = path.join(config.screenshotDir, "values-edit.json");
            fs.writeFileSync(bindingsPath, JSON.stringify({ items: job.data.values.map((v) => ({ path: v.path, type: v.type ?? "", property: v.property, value: v.value, remove: !!v.remove, setTexture: v.texture !== undefined, texture: v.texture ?? "" })) }));
            await runUnityJobMappingStaleView(
              {
                executeMethod: "UnibridgeTools.SetBindingValues",
                extraArgs: [
                  "-kind", job.data.kind,
                  "-bindingsFile", bindingsPath,
                  ...(job.data.clipPath ? ["-clipPath", job.data.clipPath] : []),
                  ...(job.data.avatarId ? ["-avatarId", job.data.avatarId] : []),
                  ...(job.data.scenePath ? ["-scenePath", job.data.scenePath] : []),
                ],
              },
              onLog
            );
            break;
          }

          case "component-types": {
            // 前回の結果を消してから走る（structural-editと同じ理由。
            // 残っていると、今回が失敗しても前回の一覧を今回のものとして読む）
            fs.mkdirSync(config.screenshotDir, { recursive: true });
            fs.rmSync(path.join(config.screenshotDir, "component-types.json"), {
              force: true,
            });
            await runUnityJob(
              { executeMethod: "UnibridgeTools.ListComponentTypes", idempotent: true },
              onLog
            );
            break;
          }

          case "menu-items": {
            // 前回の結果を消してから走る（component-types と同じ理由）
            fs.mkdirSync(config.screenshotDir, { recursive: true });
            fs.rmSync(path.join(config.screenshotDir, "menu-items.json"), { force: true });
            await runUnityJob(
              {
                executeMethod: "UnibridgeTools.ListMenuItems",
                extraArgs: [
                  ...(job.data.targetId ? ["-targetId", job.data.targetId] : []),
                  ...(job.data.scenePath ? ["-scenePath", job.data.scenePath] : []),
                ],
                idempotent: true,
              },
              onLog
            );
            break;
          }

          case "menu-run": {
            fs.mkdirSync(config.screenshotDir, { recursive: true });
            fs.rmSync(path.join(config.screenshotDir, "menu-run.json"), { force: true });

            // **idempotent を付けない**（D20）。同じ項目を2回叩くと、
            // トグルなら元に戻り、生成系なら生成物が2つできる。
            // 「返事が来なかったのでもう一度」が一番やってはいけない操作になる
            await runUnityJobMappingStaleView(
              {
                executeMethod: "UnibridgeTools.RunMenuItem",
                extraArgs: [
                  "-menuPath", job.data.menuPath,
                  "-expectedMethod", job.data.expectedMethod,
                  ...(job.data.targetId ? ["-targetId", job.data.targetId] : []),
                  ...(job.data.scenePath ? ["-scenePath", job.data.scenePath] : []),
                ],
              },
              onLog
            );

            // ★**身元を先に焼き込む**（F44-2b）。画面はこのファイルを
            //   `/api/menus/run-result` から読むので、**どのジョブのものか**を
            //   確かめられないと、断られた実行の後に前回の結果を今回として出す
            stampJobIdOnMenuRun(String(job.id), onLog);

            // 「この項目をこのモードで実行したら何が起きたか」を溜める（D10''）。
            // **履歴には載せない**（menus/outcomes.ts の頭に理由）
            recordMenuOutcomeFromFile(onLog);
            break;
          }

          case "editor-window-input": {
            // 押す＝書き込む操作なので**キューを通す**（plan.md 7.4）。
            // 中身は `unity/editor-window-input.ts` に切り出してある
            // （実測ではそちらを直接呼ぶ。この環境にはRedisが無い）
            const outcome = await runEditorWindowInput(job.data, onLog);
            // 何件受け取られたか・押した結果どの窓が開いたかは、
            // **ログではなく戻り値で**返す（frontendが座標を決め直すのに使う）
            returnValue = outcome.result;
            break;
          }

          case "tool-adapter-run": {
            // レシピ（L4）。**1ジョブの中で既存プリミティブを順に叩く**
            // （子ジョブを積むと concurrency=1 でデッドロックする。
            //  前例: アップロードも1ジョブでプラットフォーム数だけ回している）
            fs.mkdirSync(config.screenshotDir, { recursive: true });
            fs.rmSync(path.join(config.screenshotDir, "tool-adapter-run.json"), {
              force: true,
            });

            // ★**書き出しを `finally` で守る**（レビュー指摘6）。
            //   宣言は「失敗したジョブは戻り値を残せないので、
            //   結果はファイルにthrowする前に書いてある」だが、
            //   **書き出しに辿り着かない経路**があった——
            //   `runToolAdapter` 自身が最後に `onLog`（Redis）を叩くので、
            //   そこで落ちると**適用済みなのに結果が1件も残らない**。
            //   前回分は既に消してあるので、画面のフォールバック読みも404になり、
            //   「Unityに届く前に落ちた」の枝に落ちる（実際は適用済み）。
            //   宣言4がいちばん守りたかった状況そのものが抜けていた
            let outcome: ToolAdapterRunResult | null = null;
            try {
              outcome = await runToolAdapter(
                {
                  adapterId: job.data.adapterId,
                  targetId: job.data.targetId,
                  scenePath: job.data.scenePath,
                  jobId: String(job.id),
                },
                onLog
              );
            } finally {
              if (outcome) {
                // 画面を開き直した後にも読めるように残す（menu-run.json と同じ形）
                try {
                  fs.writeFileSync(
                    path.join(config.screenshotDir, "tool-adapter-run.json"),
                    JSON.stringify(outcome, null, 2),
                    "utf-8"
                  );
                } catch (e) {
                  // **書けなくても実行は終わっている。** ここで投げると
                  // 「どこまで進んだか」の報告まで巻き添えで消える
                  onLog(`[ToolAdapters] 結果を控えられませんでした: ${e}`, "error");
                }
                // 申告と観測の突き合わせを溜める（D26）。**履歴とは別**
                recordToolAdapterOutcome(outcome);
              }
            }
            returnValue = outcome;

            // ★**途中で落ちたらジョブも失敗にする。** 「3つまで適用した」は
            //   結果に載っているが、ジョブの状態まで成功にすると
            //   一覧では成功に見えてしまう（表示が嘘をつく経路）
            if (!outcome.ok) {
              const failed = outcome.steps[outcome.steps.length - 1];
              throw new Error(
                `step ${outcome.failedStep + 1} (${failed?.op ?? "?"}): ` +
                  `${failed?.failureMessage ?? "unknown"} ` +
                  `— ${outcome.completedSteps} step(s) already applied, not rolled back`
              );
            }
            break;
          }

          case "structural-edit": {
            // **前回の結果を必ず消してから走る。** 残っていると、今回が失敗しても
            // frontendが前回の結果を今回のものとして読む（Quest対応で実際に
            // 「実行すらされていないのに前回の成功が出る」を踏んでいる）
            fs.mkdirSync(config.screenshotDir, { recursive: true });
            fs.rmSync(path.join(config.screenshotDir, "structural-edit.json"), {
              force: true,
            });

            await runUnityJobMappingStaleView(buildStructuralEditJob(job.data), onLog);
            break;
          }

          case "upload-prepare": {
            // 読み取りだけ（採番もアップロードもしない）。常駐で済めば数秒、写しの Unity を起こすと 1〜2 分
            const outcome = daemonPrepared ?? await runUploadPrepare(
              {
                scenePath: job.data.scenePath,
                targetId: job.data.targetId,
                targetPath: job.data.targetPath,
                buildTarget: job.data.buildTarget,
              },
              onLog
            );

            // 結果はGET /api/upload/result/prepareで読む。errorCodeごとのUIの
            // 出し分けがあるので、Unity側の「正常な失敗」ではジョブを失敗させない。
            // ジョブの失敗は「結果すら受け取れなかった」場合に限る
            if (!outcome.result) {
              throw new Error(
                outcome.logExcerpt
                  ? `The upload pre-check failed: ${outcome.logExcerpt}`
                  : "The upload pre-check failed (Unity returned no result)"
              );
            }
            returnValue = outcome.result;
            break;
          }

          case "upload-list-avatars": {
            // 結果は GET /api/upload/avatars で読む
            const outcome = await listMyAvatars(onLog);
            if (!outcome.result?.ok) {
              throw new Error(
                outcome.result?.error ||
                  (outcome.logExcerpt
                    ? `Could not fetch your avatars: ${outcome.logExcerpt}`
                    : "Could not fetch your avatars (Unity returned no result)")
              );
            }
            returnValue = outcome.result;
            break;
          }

          case "upload-update-info": {
            // サムネイルを今の視点で撮り直すなら、まずここで撮る（アップロードと同じ。同意してすぐジョブができる）
            if (job.data.usePreviewThumbnail && job.data.captureThumbnail && !job.data.info.thumbnailPath) {
              await onLog(UPLOAD_THUMBNAIL_START_LINE);
              await captureScreenshot({ scenePath: job.data.scenePath, pose: job.data.thumbnailPose }, onLog);
              await onLog(UPLOAD_THUMBNAIL_DONE_LINE);
            }
            const outcome = await updateAvatarInfoOnly(
              job.data.avatarId,
              job.data.info,
              job.data.usePreviewThumbnail === true,
              onLog
            );
            if (!outcome.result) {
              throw new Error(
                outcome.logExcerpt
                  ? `Could not update the avatar: ${outcome.logExcerpt}`
                  : "Could not update the avatar (Unity returned no result)"
              );
            }
            returnValue = outcome.result;
            break;
          }

          case "upload-check": {
            // 結果は GET /api/upload/result/check でも読める
            const outcome = await runUploadCheck(
              { scenePath: job.data.scenePath, targetId: job.data.targetId, targetPath: job.data.targetPath },
              onLog
            );
            if (!outcome.result) {
              throw new Error(
                outcome.logExcerpt
                  ? `The VRChat SDK checks failed: ${outcome.logExcerpt}`
                  : "The VRChat SDK checks failed (Unity returned no result)"
              );
            }
            returnValue = outcome.result;
            break;
          }

          case "upload-fix": {
            // 結果（直した問題と残った問題）は GET /api/upload/result/fix で読む
            const outcome = await runUploadFix(
              {
                scenePath: job.data.scenePath,
                targetId: job.data.targetId,
                targetPath: job.data.targetPath,
                issues: job.data.issues,
              },
              onLog
            );
            if (!outcome.result) {
              throw new Error(
                outcome.logExcerpt
                  ? `The automatic fix failed: ${outcome.logExcerpt}`
                  : "The automatic fix failed (Unity returned no result)"
              );
            }
            // ★直したあとの結果は検査し直したもの。「前回の検査」としても控える。画面は開いたときに
            //   前回の検査を読むので、直したあとに更新すると、直す前の結果と直した問題が出たままだった
            if (outcome.result.report?.ran) {
              try {
                fs.copyFileSync(resultPathFor("fix"), resultPathFor("check"));
              } catch {
                // 控えられなくても直したことは変わらない
              }
            }
            returnValue = outcome.result;
            break;
          }

          case "vrchat-login": {
            // 2FAのコードを待つ間もジョブは走り続ける（最長11分）。
            // 状態は GET /api/upload/login、結果は GET /api/upload/result/login で読む。
            // 「ログインできなかった」はUnity側の正常な失敗なので、ジョブは失敗させない
            const outcome = await runVrchatLogin(job.data.token, onLog);
            if (!outcome.result) {
              throw new Error(
                outcome.logExcerpt
                  ? `The VRChat login failed: ${outcome.logExcerpt}`
                  : "The VRChat login failed (Unity returned no result)"
              );
            }
            returnValue = outcome.result;
            break;
          }

          case "upload-bench": {
            const t0 = Date.now();
            const outcomes = await runUploadExecute(
              {
                scenePath: job.data.scenePath,
                targetId: job.data.targetId,
                buildTargets: job.data.buildTargets,
                agreed: false,
                buildOnly: true,
                parallel: job.data.parallel,
              },
              onLog,
            );
            returnValue = {
              totalMs: Date.now() - t0,
              parallel: job.data.parallel,
              outcomes: outcomes.map((o) => ({ buildTarget: o.buildTarget, ok: o.result?.ok === true, buildMs: o.result?.buildMs, totalMs: o.result?.totalMs, error: o.result?.error })),
            };
            await onLog(`[Upload] ビルドだけ ${job.data.parallel ? "並べて" : "順に"}: ${Math.round((Date.now() - t0) / 1000)} 秒`);
            break;
          }

          case "upload-execute": {
            // ★サムネイルを今の視点で撮り直すなら、まずここで撮る（同意してすぐジョブができるように、
            //   画面で別のジョブとして撮るのをやめた）。上げるのは撮った latest.png（info.thumbnailPath が空のとき）
            if (job.data.captureThumbnail && !job.data.info?.thumbnailPath && !job.data.info?.keepThumbnail) {
              await onLog(UPLOAD_THUMBNAIL_START_LINE);
              await captureScreenshot({ scenePath: job.data.scenePath, pose: job.data.thumbnailPose }, onLog);
              await onLog(UPLOAD_THUMBNAIL_DONE_LINE);
            }
            // ビルドとアップロード。GUIモード必須・プロセス全体で実測197.7秒。
            // プラットフォームのループはここが持つ（Unityは1プロセス1プラットフォーム）
            const outcomes = await runUploadExecute(
              {
                scenePath: job.data.scenePath,
                targetId: job.data.targetId,
                targetPath: job.data.targetPath,
                buildTargets: job.data.buildTargets,
                agreed: job.data.agreed,
                allowOverwrite: job.data.allowOverwrite,
                expectedBlueprintId: job.data.expectedBlueprintId,
                info: job.data.info,
                parallel: config.upload.parallel,
              },
              onLog
            );

            const failed = outcomes.find((o) => !o.result?.ok);
            if (failed) {
              // バリデーション失敗の理由は結果JSONに入らない（SDKが例外に載せない）。
              // Unityログから拾えていればここに添える。失敗理由が
              // 「Avatar validation failed」だけで終わらないようにするため
              const issues = failed.logIssues?.length
                ? `: ${failed.logIssues.join(" / ")}`
                : "";

              // アップロードは押した本人が結果を待っている操作なので、失敗は
              // ジョブの失敗として出す（理由は結果JSONの errorCode / error）
              throw new Error(
                failed.result
                  ? `${failed.buildTarget}: ${failed.result.errorCode} — ${failed.result.error}${issues}`
                  : `${failed.buildTarget}: Unity returned no result` +
                    (failed.logExcerpt ? `: ${failed.logExcerpt}` : "")
              );
            }
            returnValue = outcomes.map((o) => o.result);
            // 写しで新しく作ったアバターなら、採番した ID を元のシーンにも書く（写しにしか残らなかった）
            const scopeKey = activeProjectId();
            const created = outcomes.find((o) => o.result?.ok && o.result.mode === "create" && o.result.blueprintId);
            if (created?.result && scopeKey && isMirrorKey(scopeKey) && job.data.scenePath && job.data.targetId) {
              try {
                await writeBlueprintIdBack(baseProjectOf(scopeKey), { scenePath: job.data.scenePath, targetId: job.data.targetId }, created.result.blueprintId, onLog);
              } catch (e) {
                await onLog(`[Upload] Blueprint ID を元のシーンに書き戻せませんでした: ${e instanceof Error ? e.message : String(e)}`);
              }
            }
            break;
          }

          case "history-revert": {
            // **Unityは起動しない。** やるのは控えたファイルのコピーだけで、
            // 常駐が生きていても落とす必要は無い（各ジョブが OpenScene で開き直す。
            // T1の5章で再確認済み）。ジョブにしてあるのは worker が concurrency=1 で、
            // **他のジョブの実行中にファイルが差し替わらない**ことをそれだけで
            // 保証できるため
            const done = revertToEntry(
              job.data.entryId,
              job.data.expectedCurrentSha256,
            );
            await onLog(
              `[History] ${done.assetPath} を巻き戻しました` +
                `（${done.discardedChanges}件の変更を破棄 / sha256 ${done.restoredSha256.slice(0, 12)}…）`,
            );
            // ★シーン・Prefab は各ジョブが開き直すが、.anim などのアセットは Unity が読み直さないと
            //   古い中身のまま使い続ける（表情を戻しても、撮ると戻す前の顔だった）。動いていれば読み直させる
            if (done.assetPath && !/\.(unity|prefab)$/.test(done.assetPath) && isUnityRunning()) {
              await runUnityJob({ executeMethod: "UnibridgeTools.RefreshAssets" }, onLog);
            }
            break;
          }

          case "git-pull": {
            // git pull は Unity を起動しないので直接実行する
            const { projectPath, remote = "origin", branch } = job.data;
            const args = ["-c", "core.quotepath=false", "pull", remote];
            if (branch) args.push(branch);

            await onLog(`[git] git pull ${remote}${branch ? ` ${branch}` : ""} in ${projectPath}`);

            // 登録した Git アカウントで認証する（git/accounts.ts の remoteEnv。Git パネルの pull・push と同じ決まり）
            const { stdout, stderr } = await execFileAsync("git", args, {
              cwd: projectPath,
              maxBuffer: 2 * 1024 * 1024,
              env: await remoteEnv(projectPath, remote),
            }).catch((e: { stdout?: string; stderr?: string; message: string }) => {
              throw new Error(e.stderr ?? e.message);
            });

            for (const line of (stdout + stderr).split(/\r?\n/)) {
              if (line.trim()) await onLog(line);
            }

            // 常駐UnityはAssetDatabaseを抱えたままなので、Unityの外で
            // プロジェクトが書き換わったことを知らない。落として作り直させる
            await stopUnityDaemon("git pull でプロジェクトが更新されたため");
            break;
          }

          default:
            throw new Error(`Unknown job name: ${(job.data as AnyJobData).name}`);
        }
      } catch (e) {
        // 失敗したジョブも履歴に残す。「押したのに何も起きていない」ことが
        // 履歴で分かる方が正しく、前後のsha256が同じであること自体が
        // 「1バイトも書いていない」証拠になる
        finishHistoryEntry(history, {
          state: "failed",
          error: errorText(e),
        });
        // バスへは worker の failed ハンドラが載せる（この try の外で落ちた分も拾うため）
        throw e;
      }
      finishHistoryEntry(history, { state: "completed" });

      await job.log(`[Worker] completed: ${name}`);
      pushLog(source, `[Worker] completed: ${name}`);
      return returnValue;
    }
  }
}

function attachWorkerHandlers(worker: Worker<AnyJobData>) {
  worker.on("completed", (job) => {
    console.log(`[Worker] job completed: ${job.id} (${job.data.name})`);
    // 取り込み・メニュー・新しいシーンなどでファイルが増えたかもしれない（読むだけの仕事では捨てない。
    // ★撮影・Hierarchy の読み込みのたびに捨て、次のシーン・プレハブの一覧で Assets 全体をたどり直していた。2026-11-15）
    if (!job.data || !isReadOnlyJob(job.data)) forgetAssetScan();
    jobEvents.emit("settled", job.id);
  });

  // **失敗の理由をバスに載せるのはここ1か所にする。**
  // ハンドラの中の catch でも書けるが、それだと try に入る前
  // （履歴の控えの作成など）で落ちた分が漏れる。
  //
  // これが無いと、Unityログの抜粋は各行が載っているのに
  // 「何が失敗したのか」の1行だけがログパネルに出ない状態になる
  worker.on("failed", (job, err) => {
    if (job?.id) jobEvents.emit("settled", job.id);
    const name = job?.data?.name;
    console.error(`[Worker] job failed: ${job?.id} (${name}): ${err.message}`);
    pushLog(
      name ? logSourceForJob(name) : "system",
      `[失敗] ${name ?? "job"}: ${err.message}`,
      "error"
    );
  });

  reportLog("system", "[Worker] started, waiting for jobs...");
  return worker;
}
