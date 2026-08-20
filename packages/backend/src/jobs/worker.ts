import { Worker, type Job } from "bullmq";
import { execFile } from "child_process";
import { promisify } from "util";
import fs from "fs";
import path from "path";
import { redis } from "../redis.js";
import { config } from "../config.js";
import { runUnityJob, stopUnityDaemon } from "../unity/process.js";
import { runUploadExecute, runUploadPrepare } from "../unity/upload.js";
import { getCurrentProject } from "../projects/manager.js";
import {
  beginHistoryEntry,
  finishHistoryEntry,
  revertToEntry,
} from "../history/store.js";
import { pushLog, reportLog, type LogLevel, type LogSource } from "../logs/bus.js";
import { QUEUE_NAME } from "./queue.js";
import { poseArgs } from "./types.js";
import type { AnyJobData, JobName } from "./types.js";

const execFileAsync = promisify(execFile);

// ---------------------------------------------------------------------------
// BullMQ ワーカー：ジョブを順番に処理する
// ---------------------------------------------------------------------------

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
      return "upload";
    case "history-revert":
      return "history";
    default:
      return "unity";
  }
}

export function startWorker() {
  const worker = new Worker<AnyJobData>(
    QUEUE_NAME,
    async (job: Job<AnyJobData>) => {
      const { name } = job.data;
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
        await job.log(line);
        pushLog(source, line, level);
      };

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
      const history = beginHistoryEntry(job.data, String(job.id ?? ""));
      if (history?.entry.snapshot) {
        await onLog(`[History] 操作前の控えを作成: ${history.entry.assetPath}`);
      } else if (history?.entry.snapshotError) {
        // 控えが取れなかったことは黙って飲み込まない（画面にも出る）
        await onLog(`[History] 控えなし: ${history.entry.snapshotError}`);
      }

      try {
        switch (name) {
          case "screenshot":
            await runUnityJob(
              {
                executeMethod: "UnibridgeTools.CaptureScreenshot", idempotent: true,
                extraArgs: [
                  ...(job.data.scenePath ? ["-scenePath", job.data.scenePath] : []),
                  // 視点が渡っていればその視点で撮る（Q28）。無ければ自動フレーミング
                  ...poseArgs(job.data.pose),
                ],
              },
              onLog
            );
            // スクリーンショットを現在のプロジェクトのサムネイルとして保存
            {
              const current = getCurrentProject();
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
            break;

          case "fbx-import":
            await runUnityJob(
              {
                executeMethod: "UnibridgeTools.ImportFbx",
                extraArgs: ["-fbxPath", job.data.fbxPath],
                // AssetDatabase.Refresh() がドメインリロードを起こし、常駐の
                // 待ち受けが飛ぶため、この処理だけは毎回起動し直す
                requiresFreshDomain: true,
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
            await runUnityJob(
              {
                executeMethod: "UnibridgeTools.ImportPackage",
                extraArgs: ["-packagePath", job.data.packagePath],
                // 理由は fbx-import と同じ（AssetDatabase.Refresh() による
                // ドメインリロードで常駐の待ち受けが飛ぶ）
                requiresFreshDomain: true,
              },
              onLog
            );
            break;

          case "list-scenes":
            await runUnityJob(
              { executeMethod: "UnibridgeTools.ListScenes", idempotent: true },
              onLog
            );
            break;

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
                    ],
                  }
                : {
                    executeMethod: "UnibridgeTools.DumpGameObjectDetail", idempotent: true,
                    extraArgs: [
                      "-targetId", job.data.targetId,
                      ...(job.data.scenePath ? ["-scenePath", job.data.scenePath] : []),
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

            await runUnityJob(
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
                    ],
                  },
              onLog
            );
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

            // 空文字を引数の値として渡すとWindowsの引数変換で消え、次の引数を値として
            // 読んでしまうため、Prefabルート（""）はフラグごと省略する
            // （inspector-dump・apply-editと同じ理由）
            const data = job.data;
            let unityJob: { executeMethod: string; extraArgs: string[] };

            if (data.op === "add-prefab") {
              unityJob = data.prefabPath
                ? {
                    executeMethod: "UnibridgeTools.AddPrefabInstanceToPrefab",
                    extraArgs: [
                      "-prefabPath", data.prefabPath,
                      ...(data.parentId ? ["-parentPath", data.parentId] : []),
                      "-addPrefabPath", data.addPrefabPath,
                    ],
                  }
                : {
                    executeMethod: "UnibridgeTools.AddPrefabInstance",
                    extraArgs: [
                      "-parentId", data.parentId,
                      "-addPrefabPath", data.addPrefabPath,
                      ...(data.scenePath ? ["-scenePath", data.scenePath] : []),
                    ],
                  };
            } else if (data.op === "delete-gameobject") {
              unityJob = data.prefabPath
                ? {
                    executeMethod: "UnibridgeTools.DeleteGameObjectInPrefab",
                    // 削除ではルート（""）は拒否対象。省略した結果Unity側が
                    // 「ルート自身は削除できません」を返す形になる
                    extraArgs: [
                      "-prefabPath", data.prefabPath,
                      ...(data.targetId ? ["-targetPath", data.targetId] : []),
                    ],
                  }
                : {
                    executeMethod: "UnibridgeTools.DeleteGameObject",
                    extraArgs: [
                      "-targetId", data.targetId,
                      ...(data.scenePath ? ["-scenePath", data.scenePath] : []),
                    ],
                  };
            } else if (data.op === "revert-removed-component") {
              // 隠していたコンポーネントを1件戻す（GameObject版と同じ引数の形）
              unityJob = data.prefabPath
                ? {
                    executeMethod: "UnibridgeTools.RevertRemovedComponentInPrefab",
                    extraArgs: [
                      "-prefabPath", data.prefabPath,
                      ...(data.instanceId ? ["-instancePath", data.instanceId] : []),
                      "-assetId", data.assetId,
                    ],
                  }
                : {
                    executeMethod: "UnibridgeTools.RevertRemovedComponentInScene",
                    extraArgs: [
                      "-instanceId", data.instanceId,
                      "-assetId", data.assetId,
                      ...(data.scenePath ? ["-scenePath", data.scenePath] : []),
                    ],
                  };
            } else {
              // 隠していたGameObjectを1件戻す。Prefabモードではインスタンスのルート自身を
              // ""で表すので、他の操作と同じくフラグごと省略する
              unityJob = data.prefabPath
                ? {
                    executeMethod: "UnibridgeTools.RevertRemovedGameObjectInPrefab",
                    extraArgs: [
                      "-prefabPath", data.prefabPath,
                      ...(data.instanceId ? ["-instancePath", data.instanceId] : []),
                      "-assetId", data.assetId,
                    ],
                  }
                : {
                    executeMethod: "UnibridgeTools.RevertRemovedGameObjectInScene",
                    extraArgs: [
                      "-instanceId", data.instanceId,
                      "-assetId", data.assetId,
                      ...(data.scenePath ? ["-scenePath", data.scenePath] : []),
                    ],
                  };
            }

            await runUnityJob(unityJob, onLog);
            break;
          }

          case "upload-prepare": {
            // 読み取りだけ（採番もアップロードもしない）。実測33秒
            const outcome = await runUploadPrepare(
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

          case "upload-execute": {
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
            break;
          }

          case "git-pull": {
            // git pull は Unity を起動しないので直接実行する
            const { projectPath, remote = "origin", branch } = job.data;
            const args = ["-c", "core.quotepath=false", "pull", remote];
            if (branch) args.push(branch);

            await onLog(`[git] git pull ${remote}${branch ? ` ${branch}` : ""} in ${projectPath}`);

            const { stdout, stderr } = await execFileAsync("git", args, {
              cwd: projectPath,
              maxBuffer: 2 * 1024 * 1024,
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
          error: e instanceof Error ? e.message : String(e),
        });
        // バスへは worker の failed ハンドラが載せる（この try の外で落ちた分も拾うため）
        throw e;
      }
      finishHistoryEntry(history, { state: "completed" });

      await job.log(`[Worker] completed: ${name}`);
      pushLog(source, `[Worker] completed: ${name}`);
      return returnValue;
    },
    {
      connection: redis,
      concurrency: 1,
    }
  );

  worker.on("completed", (job) => {
    console.log(`[Worker] job completed: ${job.id} (${job.data.name})`);
  });

  // **失敗の理由をバスに載せるのはここ1か所にする。**
  // ハンドラの中の catch でも書けるが、それだと try に入る前
  // （履歴の控えの作成など）で落ちた分が漏れる。
  //
  // これが無いと、Unityログの抜粋は各行が載っているのに
  // 「何が失敗したのか」の1行だけがログパネルに出ない状態になる
  worker.on("failed", (job, err) => {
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
