import fs from "fs";
import path from "path";
import { config } from "../config.js";
import { getWantedMode } from "../unity/daemon.js";
import { CodedError } from "../api-errors.js";
import { runUnityJob } from "../unity/process.js";
import type { OnLog } from "../logs/bus.js";
import { getToolAdapter } from "./adapters.js";
import { recordMenuOutcome } from "../menus/outcomes.js";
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

/**
 * その失敗がUnityまで届いたものか。
 *
 * 届いた失敗は常駐かspawnが必ずこの前置きを付ける
 * （`unity/daemon.ts` / `unity/process.ts`）。付いていないものは、
 * **こちら側**（ファイル書き込み・ログ・引数の組み立て）で落ちている。
 * 判定を外しても意味が反転するだけで済むよう、**より安全な方**
 * （＝「こちらで落ちた」と言う）に倒れる形にしてある。
 */
function reachedUnity(message: string): boolean {
  return /Unity failed to run the operation|stale_view:|\[UnibridgeTools\]/.test(message);
}

/**
 * メニュー実行が実測して返した観測を、レシピ全体の結果へ足す（D26）。
 *
 * ★**増えた方だけでなく、減った方も拾う。** 以前は `createdAssets` と
 * `addedSceneRoots` しか読んでおらず、`deletedAssets` / `removedSceneRoots` を
 * 捨てていた。単発のメニュー実行の画面では出しているので、
 * **同じ項目をレシピ経由で叩いた時だけ黙る**という形になっていた。
 * 消えたアセットは履歴では戻せないので、ここで言わないとどこにも残らない。
 */
function absorbObservations(result: ToolAdapterRunResult, run: MenuRunResult): void {
  result.createdAssets.push(...(run.createdAssets ?? []));
  result.deletedAssets.push(...(run.deletedAssets ?? []));
  // ★**`Assets` の外は別の欄へ**（F48）。判定には混ぜないが捨てもしない
  result.createdOutside.push(...(run.createdOutside ?? []));
  result.deletedOutside.push(...(run.deletedOutside ?? []));
  result.addedSceneRoots.push(...((run.addedSceneRoots ?? []) as SceneRootRef[]));
  result.removedSceneRoots.push(...((run.removedSceneRoots ?? []) as SceneRootRef[]));
  result.playModeEntered = result.playModeEntered || run.playModeEntered === true;
}

/**
 * `stale_view:` の前置きはC#側との取り決め（`UnibridgeComponents.cs`）。
 *
 * ★**Unityが言った中身を捨てない**（レビュー指摘9）。以前は `{}` で投げていたので、
 *   `componentIndex 4 は X のはずでしたが、現在は Y です` という**唯一の手がかり**が
 *   `failureMessage` からも消えていた（`CodedError` は message を英文で上書きする）。
 *   しかも汎用の文言は「一覧を取り直してからやり直してください」で、
 *   レシピの添字は画面の一覧ではなく**同じ実行の中で採れたもの**なので、
 *   その助言は実行できない。**レシピ用の言い方**で、中身を添えて投げる。
 */
function mapStaleView(e: unknown): never {
  if (e instanceof Error && e.message.includes("stale_view:")) {
    const detail = e.message.slice(e.message.indexOf("stale_view:") + "stale_view:".length).trim();
    throw new CodedError("tool_adapter_stale_index", { detail: firstLine(detail) });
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

  const mode: EditorMode = getWantedMode();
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
    deletedAssets: [],
    createdOutside: [],
    deletedOutside: [],
    addedSceneRoots: [],
    removedSceneRoots: [],
    playModeEntered: false,
    exceededDeclaration: false,
    elapsedMs: 0,
  };

  /** `add-component` の結果。`set-property` が指す添字はここから引く */
  const addedIndex = new Map<number, { index: number; typeId: string }>();

  const sceneArgs = options.scenePath ? ["-scenePath", options.scenePath] : [];

  // ステップを跨いで持ち回る入れ物（`indexTrustBroken` を書き換えるため1つにする）
  const ctx: StepContext = {
    options,
    sceneArgs,
    addedIndex,
    indexTrustBroken: false,
    // ステップごとに差し替える
    stepResult: null as unknown as ToolAdapterStepResult,
    result,
    onLog,
  };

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
      ctx.stepResult = stepResult;
      await runStep(step, index, ctx);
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
        //
        // ★ただし**Unityに届く前に落ちたものを「Unityの中で」と言わない**
        //   （レビュー指摘5）。同じtryの中に、ディスクへの書き込み
        //   （`edits.json`）とログ（Redis）がある。ENOSPC・EACCESで落ちたのに
        //   「Unityの中で失敗しました」と出ると、**次に調べる場所を間違える**
        //   （Unityのログを見に行っても何も無い）。
        //   `shared/index.d.ts` の「呼べなかったと、呼んだが落ちたを分ける」の、
        //   レシピ層での同じ話
        stepResult.failureCode = reachedUnity(stepResult.failureMessage)
          ? "tool_adapter_step_unity_failed"
          : "tool_adapter_step_local_failed";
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
 *
 * ---
 * ★★**この関数は現構成では常に false を返す。既知の事実**（F48-3、2026-08-25）。
 *
 * 申告が下限を下回るとローダが `invalid` にして実行させないので、
 * 実行に到達したレシピは必ず「申告 ≧ 下限 ≧ 観測」に収まる。
 *
 * **バグではないので直さないこと。** `writes` は
 * 「この実行で何が起きたか」ではなく **「起こりうる書き込み範囲」を
 * 安全側に申告するもの**であり、広めの申告は正しい振る舞いである。
 * だから「下限 vs 観測」に変えて**過大申告を警告する必要はない**
 * （広く申告した人を責めることになり、上の「狭く申告する方が得」を招く）。
 *
 * **D26の目的は、観測結果を具体的に表示・保存できていれば満たされる**
 * ——`createdAssets` / `deletedAssets` / `createdOutside` / `deletedOutside` /
 * `addedSceneRoots` / `removedSceneRoots` は結果にも画面にも出ている。
 *
 * この関数と、それを読む画面側の枝（`adapters.result_exceeded`）を
 * 消すか作り直すかは**将来の別課題**として残してある（2026-08-25の判断）。
 */
function computeExceeded(result: ToolAdapterRunResult): boolean {
  // ★**消えた方も数える**（F48）。以前は増えた方しか見ていなかったので、
  //   `writes: "scene"` と申告したレシピが `Assets/` のファイルを**消しても**
  //   申告超えにならなかった。F44-1で「消えたものを拾えた」と確かめたのに、
  //   拾った値が判定に使われていなかった。**消すのは作るより戻しにくい**
  //
  // ★**`createdOutside` / `deletedOutside` は入れない**（F47-1）。
  //   `assets` が語彙の天井なので、入れても判定は何も変わらない。
  //   あちらは「判定はしないが隠さない」欄として結果に載せるだけ
  const touchedAssets = result.createdAssets.length > 0 || result.deletedAssets.length > 0;
  const touchedScene = result.addedSceneRoots.length > 0 || result.removedSceneRoots.length > 0;
  const observed: ToolAdapterWrites = touchedAssets
    ? "assets"
    : touchedScene || result.completedSteps > 0
      ? "scene"
      : "none";
  return WRITES_RANK[observed] > WRITES_RANK[result.declaredWrites];
}

type StepContext = {
  options: AdapterRunOptions;
  sceneArgs: string[];
  addedIndex: Map<number, { index: number; typeId: string }>;
  /**
   * ★**メニュー実行を1つでも通したか。**
   *
   * 通った後の `componentIndex` は信用できない（メニューが何をするかは
   * 事前に分からず、コンポーネントが消えれば並びが繰り上がる）。
   * 立ったら後続の `set-property` は走らせず、理由を言って止める。
   */
  indexTrustBroken: boolean;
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
      // ★Unityが `-1` を返しうる（一覧に見つからなかった場合）。
      //   そのまま覚えると、後続の `set-property` が「範囲外」として
      //   `stale_view` になり、**画面には「一覧を取り直してください」という
      //   実行できない助言**が出る。ここで止めた方が理由が読める
      if (!Number.isInteger(added.newComponentIndex) || added.newComponentIndex < 0) {
        throw new CodedError("tool_adapter_step_no_result", { step: index + 1, op: step.op });
      }
      ctx.addedIndex.set(index, {
        index: added.newComponentIndex,
        typeId: added.componentTypeId || step.typeId,
      });
      return;
    }

    case "set-property": {
      // ★**メニュー実行を跨いだ添字は信用しない**（レビュー指摘4）。
      //   D24（添字と一緒に型を送る）は「型が違えば止まる」までしか保証できない。
      //   同じ型を2枚足したレシピでメニューが前方の1枚を消すと、並びが繰り上がって
      //   **型は一致したまま別のコンポーネントを指す**——`[DisallowMultipleComponent]`
      //   は普遍ではないので「型で指す」を却下したはずが、そこへ退化する。
      //   メニューが何をするかは事前に分からない以上、跨いだ時点で覚えた添字を捨てる
      if (ctx.indexTrustBroken) {
        throw new CodedError("tool_adapter_index_untrusted", { step: index + 1 });
      }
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

      try {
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
        );
      } catch (e) {
        // ★**投げる前に観測を拾う。** 常駐が応答しなくなった・時間切れになった
        //   経路は、`daemon.ts` が自分で「**届いた可能性がある処理は再試行しない**」
        //   と書いているとおり、**メニューは実行された可能性が高い**。
        //   ここで拾わないと `createdAssets` が空のままになり、画面は
        //   「何も残っていない」という顔で止まる——実際には `Assets/` に
        //   生成物が残っていることがある。
        //   結果ファイルは呼ぶ前に消してあるので、在るなら今回のもの
        const partial = readResult<MenuRunResult>("menu-run.json");
        if (partial) {
          absorbObservations(ctx.result, partial);
          recordMenuOutcome(partial);
        }
        // 落ちた以上、この先の添字は信用できない（メニューは走った可能性がある）
        ctx.indexTrustBroken = true;
        mapStaleView(e);
      }

      const run = readResult<MenuRunResult>("menu-run.json");
      if (!run) {
        throw new CodedError("tool_adapter_step_no_result", { step: index + 1, op: step.op });
      }

      absorbObservations(ctx.result, run);
      // ★**メニュー側の記録にも載せる**（レビュー指摘8）。以前はレシピ経由の
      //   実行が `menus/outcomes.ts` に何も書かず、**レシピで初めて叩かれた
      //   危険な項目が、メニューのパネルでは「未実行」のまま**警告なしで並んでいた。
      //   D10''の記録は「次に押す前の判断材料」なので、入口が違っても同じ項目は
      //   同じ観測に足す。レシピ側の記録（`adapter-outcomes.ts`）はidでキーを
      //   持つので、こちらの穴は埋まらない
      recordMenuOutcome(run);
      // このステップから先、覚えている添字は信用できない（上の `set-property` 参照）
      ctx.indexTrustBroken = true;

      // ★**Play Modeに入ったらそこで止める。**
      //   以前は測って持っているだけで、そのまま次のステップへ進んでいた。
      //   Play Modeに入ると以降の編集は保存されない（`shared/index.d.ts` に
      //   自分でそう書いてある）ので、**残らないと分かっている変更を
      //   「適用しました」と報告する**ことになっていた。
      //   実際、履歴側は「1バイトも書いていない」と言うので、
      //   同じ実行について画面と履歴が反対のことを言う
      if (ctx.result.playModeEntered) {
        throw new CodedError("tool_adapter_play_mode", { step: index + 1 });
      }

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
