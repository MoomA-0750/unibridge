import fs from "fs";
import path from "path";
import { config } from "../config.js";
import { CodedError } from "../api-errors.js";
import { runUnityJob } from "../unity/process.js";
import type { OnLog } from "../logs/bus.js";
import { getToolAdapter } from "./adapters.js";
import type {
  EditorMode,
  MenuRunResult,
  SceneRootRef,
  ToolAdapterRunResult,
  ToolAdapterStep,
  ToolAdapterStepResult,
  ToolAdapterWrites,
} from "@unibridge/shared";

// ---------------------------------------------------------------------------
// レシピを走らせる（L4）
//
// ★**Unity側のコードは1行も増えない。** ここがやるのは、レシピの並びを
//   **既存のプリミティブの呼び出し**に写して順に叩くことだけ。
//
// ★**1ジョブの中で順に呼ぶ。子ジョブを積まない。**
//   キューは concurrency=1 なので、ジョブの中から子ジョブを積んで待つと
//   **親が待っている間ワーカーが空かず、子が永久に始まらない**（デッドロック）。
//   前例もある: アップロードは1ジョブの中でプラットフォームの数だけ
//   `runUnityJob` を呼んでいる（`unity/upload.ts`）。
//
//   plan.md「絶対に守ること」3の「1ジョブ1操作」に反しない。あれが禁じているのは
//   **Unityへの1回の呼び出しに複数種類の操作を混ぜること**（`apply-edit` の
//   バッチに構造変更を入れる）で、ここはUnityへの呼び出し自体は1回1種類のまま。
//
// ★**途中で落ちても巻き戻さない。どこまで進んだかを必ず出す。**
//   巻き戻しは履歴（ジョブの前に取った控え）の仕事で、ここが中途半端に
//   やり直すと、控えとの前後関係が読めなくなる。
// ---------------------------------------------------------------------------

/** `add-component` がUnity側から受け取る結果（`UnibridgeComponents.cs`） */
type StructuralEditResult = {
  ok: boolean;
  newComponentIndex: number;
  componentTypeId: string;
  alsoAdded: string[];
  failureCode: string;
  failureMessage: string;
};

const WRITES_RANK: Record<ToolAdapterWrites, number> = { none: 0, scene: 1, assets: 2 };

function resultPath(fileName: string): string {
  return path.join(config.screenshotDir, fileName);
}

/**
 * 呼ぶ前に前回の結果を消す。
 *
 * **これを省くと、今回が失敗しても前回の結果を今回のものとして読む。**
 * 既存の各ジョブが同じことをしている（Quest対応で実際に踏んだ罠）。
 * レシピは同じファイルをステップの数だけ使い回すので、**ここが一番危ない**
 */
function clearResult(fileName: string): void {
  fs.mkdirSync(config.screenshotDir, { recursive: true });
  fs.rmSync(resultPath(fileName), { force: true });
}

function readResult<T>(fileName: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(resultPath(fileName), "utf-8")) as T;
  } catch {
    return null;
  }
}

/**
 * 画面に出す1行だけを取る。
 *
 * Unityの例外はスタックトレース込みで上がってくる（`at UnibridgeTools.… in
 * /Users/…/UnibridgeTools.cs:2457`）。**全部を画面に出すと、原因の一行が
 * ファイルパスと行番号に埋もれる**（F38-3で実測）。
 * 捨てているわけではない——**全文はログに流れている**し、`failureMessage` にも残る。
 */
function firstLine(message: string): string {
  const line = message.split("\n")[0]?.trim() ?? message;
  // 常駐が付ける前置き（`unity/daemon.ts` の `Unity failed to run the operation: `）を
  // 落とす。**訳文の側が「Unityの中で失敗しました」と言っている**ので、
  // 残すと同じことを英語と日本語で二度言うことになる。
  // 外れても意味は変わらない（前置きが残るだけ）ので、取り決めが変わっても壊れない
  const stripped = line.replace(/^Unity failed to run the operation:\s*/, "");
  return stripped.length > 300 ? `${stripped.slice(0, 300)}…` : stripped;
}

/** `stale_view:` の前置きはC#側との取り決め（`UnibridgeComponents.cs`） */
function mapStaleView(e: unknown): never {
  if (e instanceof Error && e.message.includes("stale_view:")) {
    throw new CodedError("stale_view", {});
  }
  throw e;
}

export type AdapterRunOptions = {
  adapterId: string;
  targetId: string;
  scenePath?: string;
  /** 結果に焼き込むジョブのid（画面がこの結果を自分のものだと確かめるため） */
  jobId: string;
};

export async function runToolAdapter(
  options: AdapterRunOptions,
  onLog: OnLog
): Promise<ToolAdapterRunResult> {
  // **実行の直前にもう一度読む。** 一覧を見てから編集されているかもしれないし、
  // カタログの状態も変わりうる（この間にパッケージが消えた等）
  const adapter = getToolAdapter(options.adapterId);
  if (!adapter) throw new CodedError("tool_adapter_not_found", { id: options.adapterId });
  if (adapter.state !== "ok") {
    throw new CodedError("tool_adapter_not_runnable", {
      id: options.adapterId,
      state: adapter.state,
    });
  }

  const mode: EditorMode = config.unityDaemon.mode;
  const startedAt = Date.now();

  const result: ToolAdapterRunResult = {
    ok: false,
    jobId: options.jobId,
    adapterId: adapter.id,
    mode,
    targetId: options.targetId,
    scenePath: options.scenePath ?? "",
    declaredWrites: adapter.writes,
    steps: [],
    // **レシピの総数をここで固定する。** `steps` には試したものしか入らないので、
    // 後から `steps.length` で総数を数えると、1つ目で落ちたレシピが
    // 「1ステップのレシピ」になる（F35-9で実測）
    totalSteps: adapter.steps.length,
    completedSteps: 0,
    failedStep: -1,
    createdAssets: [],
    addedSceneRoots: [],
    playModeEntered: false,
    exceededDeclaration: false,
    elapsedMs: 0,
  };

  /** `add-component` の結果。`set-property` が指す添字はここから引く */
  const addedIndex = new Map<number, { index: number; typeId: string }>();

  const sceneArgs = options.scenePath ? ["-scenePath", options.scenePath] : [];

  for (const [index, step] of adapter.steps.entries()) {
    const stepStarted = Date.now();
    const stepResult: ToolAdapterStepResult = {
      index,
      op: step.op,
      ok: false,
      componentIndex: -1,
      alsoAdded: [],
      failureCode: "",
      failureParams: {},
      failureMessage: "",
      elapsedMs: 0,
    };

    try {
      await runStep(step, index, {
        options,
        sceneArgs,
        addedIndex,
        stepResult,
        result,
        onLog,
      });
      stepResult.ok = true;
      result.completedSteps++;
    } catch (e) {
      stepResult.failureMessage = e instanceof Error ? e.message : String(e);
      if (e instanceof CodedError) {
        stepResult.failureCode = e.code;
        // **コードと一緒に値も運ぶ。** 片方だけだと訳文の `{step}` が埋まらない
        stepResult.failureParams = e.params ?? {};
      } else {
        // ★**Unityの例外がそのまま上がってくる経路にもコードを付ける**（F38-4）。
        //   ここを空のままにしていたので、**いちばん普通の失敗**
        //   （Unityの中で例外が出た）だけが訳を通らず、日本語の画面に
        //   `Unity failed to run the operation: [Error] …` と英語で出ていた。
        //   Unityが言っている中身自体は訳せない（C#が組み立てた文字列）ので、
        //   **枠だけを日本語にして、中身はそのまま見せる**。
        stepResult.failureCode = "tool_adapter_step_unity_failed";
        stepResult.failureParams = {
          step: index + 1,
          op: step.op,
          detail: firstLine(stepResult.failureMessage),
        };
      }
      stepResult.elapsedMs = Date.now() - stepStarted;
      result.steps.push(stepResult);
      result.failedStep = index;
      result.elapsedMs = Date.now() - startedAt;
      // ★**残りのステップを走らせない。** 前提が崩れた状態で続けると、
      //   「足せていないコンポーネントに書き込む」ような操作が並ぶ
      await onLog(
        `[ToolAdapters] ${adapter.id}: ステップ${index + 1}（${step.op}）で止まりました。` +
          `${result.completedSteps}件は適用済みで、巻き戻していません`,
        "error"
      );
      result.exceededDeclaration = computeExceeded(result);
      return result;
    }

    stepResult.elapsedMs = Date.now() - stepStarted;
    result.steps.push(stepResult);
  }

  result.ok = true;
  result.elapsedMs = Date.now() - startedAt;
  result.exceededDeclaration = computeExceeded(result);
  return result;
}

/**
 * 観測が申告を上回ったか（D26の突き合わせ）。
 *
 * **上回ったこと自体は失敗ではない。** 失敗にすると、正直に広く申告するより
 * 狭く申告して黙っている方が得になってしまう。ここでやるのは
 * 「申告と違うことが起きた」を**言う**ことだけ
 */
function computeExceeded(result: ToolAdapterRunResult): boolean {
  const observed: ToolAdapterWrites =
    result.createdAssets.length > 0
      ? "assets"
      : result.addedSceneRoots.length > 0 || result.completedSteps > 0
        ? "scene"
        : "none";
  return WRITES_RANK[observed] > WRITES_RANK[result.declaredWrites];
}

type StepContext = {
  options: AdapterRunOptions;
  sceneArgs: string[];
  addedIndex: Map<number, { index: number; typeId: string }>;
  stepResult: ToolAdapterStepResult;
  result: ToolAdapterRunResult;
  onLog: OnLog;
};

async function runStep(step: ToolAdapterStep, index: number, ctx: StepContext): Promise<void> {
  switch (step.op) {
    case "add-component": {
      clearResult("structural-edit.json");
      await ctx.onLog(`[ToolAdapters] ステップ${index + 1}: ${step.typeId} を追加します`);

      await runUnityJob(
        {
          executeMethod: "UnibridgeTools.AddComponentToGameObject",
          extraArgs: ["-targetId", ctx.options.targetId, "-typeId", step.typeId, ...ctx.sceneArgs],
        },
        ctx.onLog
      ).catch(mapStaleView);

      const added = readResult<StructuralEditResult>("structural-edit.json");
      if (!added || !added.ok) {
        throw new CodedError("tool_adapter_step_no_result", { step: index + 1, op: step.op });
      }
      ctx.stepResult.componentIndex = added.newComponentIndex;
      ctx.stepResult.alsoAdded = added.alsoAdded ?? [];
      // **Unityが返した型IDを使う**（レシピに書かれた文字列ではなく）。
      // 次のステップの `expectedTypeId` はUnityが名乗ったものと一致していないと
      // 意味が無い（表記ゆれで自分の照合を素通りさせない）
      ctx.addedIndex.set(index, {
        index: added.newComponentIndex,
        typeId: added.componentTypeId || step.typeId,
      });
      return;
    }

    case "set-property": {
      const source = ctx.addedIndex.get(step.componentFromStep);
      if (!source) {
        // スキーマ検証で弾いてあるので、ここに来るのは実装の穴
        throw new CodedError("tool_adapter_step_no_result", { step: index + 1, op: step.op });
      }

      // 編集内容は既存の `apply-edit` と同じく一時JSON経由で渡す
      fs.mkdirSync(config.screenshotDir, { recursive: true });
      const editsPath = path.join(config.screenshotDir, "edits.json");
      fs.writeFileSync(
        editsPath,
        JSON.stringify({
          edits: [
            {
              componentIndex: source.index,
              // **D24。添字と一緒に必ず型を送る。** これが効くので、
              // ステップの間で添字がずれても**黙って別のコンポーネントに
              // 書き込むことはなく**、`stale_view` で止まる
              expectedTypeId: source.typeId,
              path: step.path,
              type: step.type,
              value: step.value,
            },
          ],
        })
      );

      await ctx.onLog(
        `[ToolAdapters] ステップ${index + 1}: ${step.path} = ${step.value} を書き込みます`
      );
      await runUnityJob(
        {
          executeMethod: "UnibridgeTools.ApplyGameObjectEdit",
          extraArgs: [
            "-targetId", ctx.options.targetId,
            "-editsPath", editsPath,
            ...ctx.sceneArgs,
          ],
        },
        ctx.onLog
      ).catch(mapStaleView);
      return;
    }

    case "run-menu-item": {
      clearResult("menu-run.json");
      await ctx.onLog(`[ToolAdapters] ステップ${index + 1}: ${step.menuPath} を実行します`);

      await runUnityJob(
        {
          executeMethod: "UnibridgeTools.RunMenuItem",
          extraArgs: [
            "-menuPath", step.menuPath,
            "-expectedMethod", step.expectedMethod,
            ...(ctx.options.targetId ? ["-targetId", ctx.options.targetId] : []),
            ...ctx.sceneArgs,
          ],
        },
        ctx.onLog
      ).catch(mapStaleView);

      const run = readResult<MenuRunResult>("menu-run.json");
      if (!run) {
        throw new CodedError("tool_adapter_step_no_result", { step: index + 1, op: step.op });
      }

      // **観測はここで拾う**（D26）。何が増えたかはUnityが実測して返している
      ctx.result.createdAssets.push(...(run.createdAssets ?? []));
      ctx.result.addedSceneRoots.push(...((run.addedSceneRoots ?? []) as SceneRootRef[]));
      ctx.result.playModeEntered = ctx.result.playModeEntered || run.playModeEntered === true;

      // ★`returnValue` は成功を意味しない（findings F4）。例外が出ていたら止める
      if (run.hadErrors || run.failureCode) {
        throw new CodedError("tool_adapter_step_failed", {
          // 見出しと同じ1始まりに揃える（片方だけ0始まりだと同じ行で番号が食い違う）
          step: index + 1,
          menuPath: step.menuPath,
          reason: run.failureCode || "errors",
        });
      }
      return;
    }
  }
}
