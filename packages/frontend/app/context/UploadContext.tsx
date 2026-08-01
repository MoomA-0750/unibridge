"use client";

import { createContext, useCallback, useContext, useRef, useState } from "react";
import {
  fetchUploadResult,
  submitUploadExecute,
  submitUploadPrepare,
} from "@/lib/api";
import type {
  UploadBuildTarget,
  UploadInfo,
  UploadResult,
} from "@/lib/types";

// ---------------------------------------------------------------------------
// VRChatアバターのアップロードの導線（Phase 3 タスク3）
//
// **同意はブラウザでユーザーに取る**（2026-07-31のユーザー決定）。
// そのため prepare と execute の間に必ず人の操作が1回入る:
//
//   prepare（読み取りだけ・約28秒）
//     → 確認ダイアログ（同意文を全文表示。上書きなら対象も表示）
//     → ユーザーが承諾
//     → execute（約143秒。ここで初めて採番・ビルド・アップロードが起きる）
//
// **`agreed` を立てるのはこのファイルの agreeAndExecute だけ**で、
// 呼び出せるのは confirming（＝ダイアログが出ている）ときに限る。
// プログラムの判断で execute を投げる経路を作らないこと。
//
// AutoPreviewContext と同じくprovider階層に置いてある。理由は2つ:
//   - executeは3分近くかかる。dockviewのタブを切り替えるとパネルは
//     アンマウントされるので、パネル内に状態を置くと進捗が失われる
//   - 確認ダイアログはパネルの中ではなく画面全体のモーダルとして出したい
// ---------------------------------------------------------------------------

/** 進捗行 `[UnibridgeUpload] progress <build|upload> <0-100|-> <status>` */
const PROGRESS_LINE = /^\[UnibridgeUpload\] progress (build|upload) (\d+|-) (.*)$/;

export type UploadStage =
  | "idle"
  /** prepareのジョブが走っている */
  | "preparing"
  /** 確認ダイアログを出している。**ここでしか同意は取れない** */
  | "confirming"
  /** executeのジョブが走っている */
  | "executing"
  | "succeeded"
  | "failed";

export type UploadProgress = {
  kind: "build" | "upload";
  /** ビルドは百分率を持たない（Unity側が `-` を送る） */
  percent: number | null;
  status: string;
};

/** 失敗の記録。errorCodeごとの出し分けは UploadErrorNotice が行う */
export type UploadFailure = {
  phase: "prepare" | "execute";
  /** Unityが結果JSONを書けた場合の中身（errorCode入り）。無い＝書く前に死んだ */
  result: UploadResult | null;
  /** ジョブの失敗理由（結果JSONが無い場合の唯一の手がかり） */
  reason: string;
};

type UploadContextValue = {
  stage: UploadStage;
  /** 確認ダイアログの材料（prepareの結果） */
  prepared: UploadResult | null;
  /** 同意した時点で確定したアバター情報。ダイアログに出した内容がそのまま送られる */
  info: UploadInfo | null;
  /** executeの結果（成功時） */
  executed: UploadResult | null;
  failure: UploadFailure | null;
  progress: UploadProgress | null;
  log: string[];
  /** API・SSEレベルの失敗（結果JSON以前の問題） */
  error: unknown;

  /**
   * 下調べを始める。**この時点ではVRChat側は何も変わらない**。
   *
   * `targetId`（GlobalObjectId）と `targetPath`（シーンルートからのパス）は
   * シーンにアバターが複数ある場合の指定（タスク5）。どちらも省略すると
   * Unity側が自動で選び、複数あれば `ambiguous_target` で候補を返す。
   */
  prepare: (req: {
    scenePath?: string;
    targetId?: string;
    targetPath?: string;
    info: UploadInfo;
  }) => void;
  /**
   * ユーザーが同意文を読んで承諾した。**ここで初めて execute を投げる。**
   * confirming 以外では何もしない（プログラムからの自動同意を防ぐ）。
   */
  agreeAndExecute: () => void;
  /** 確認ダイアログを閉じる（アップロードはしない） */
  cancel: () => void;
  /** 結果表示を消して最初に戻る */
  reset: () => void;
};

const UploadContext = createContext<UploadContextValue | null>(null);

export function useUpload(): UploadContextValue {
  const ctx = useContext(UploadContext);
  if (!ctx) {
    throw new Error("useUpload must be used within UploadProvider");
  }
  return ctx;
}

type JobOutcome = { state: "completed" | "failed"; reason?: string };

/**
 * ジョブ1件をSSEで最後まで追う。
 *
 * 他のパネルと違い**失敗でもrejectしない**。アップロードは失敗しても
 * Unityが結果JSON（errorCode入り）を書いているので、状態を返して
 * 呼び出し側に結果JSONを読ませる必要があるため。
 */
function followJob(jobId: string, onLog: (line: string) => void): Promise<JobOutcome> {
  const es = new EventSource(`/api/jobs/${jobId}/logs/stream`);

  return new Promise<JobOutcome>((resolve, reject) => {
    es.addEventListener("log", (ev) => {
      const data = JSON.parse((ev as MessageEvent).data) as { line: string };
      onLog(data.line);
    });
    es.addEventListener("done", (ev) => {
      const data = JSON.parse((ev as MessageEvent).data) as JobOutcome;
      es.close();
      resolve(data);
    });
    es.addEventListener("error", () => {
      es.close();
      reject(new Error("ジョブの進捗ストリームが切断されました"));
    });
  });
}

export function UploadProvider({ children }: { children: React.ReactNode }) {
  const [stage, setStage] = useState<UploadStage>("idle");
  const [prepared, setPrepared] = useState<UploadResult | null>(null);
  const [info, setInfo] = useState<UploadInfo | null>(null);
  const [executed, setExecuted] = useState<UploadResult | null>(null);
  const [failure, setFailure] = useState<UploadFailure | null>(null);
  const [progress, setProgress] = useState<UploadProgress | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const [error, setError] = useState<unknown>(null);

  // stageのsetStateの反映を待たずに二重投入を弾く（連打対策）。
  // executeは押し間違いがそのままVRChatへの書き込みになるので、
  // 「たぶん大丈夫」ではなく確実に1回に絞る
  const busyRef = useRef(false);

  const appendLog = useCallback((line: string) => {
    setLog((prev) => [...prev, line]);
    const m = PROGRESS_LINE.exec(line);
    if (m) {
      setProgress({
        kind: m[1] as "build" | "upload",
        percent: m[2] === "-" ? null : Number(m[2]),
        status: m[3],
      });
    }
  }, []);

  const prepare = useCallback(
    (req: {
      scenePath?: string;
      targetId?: string;
      targetPath?: string;
      info: UploadInfo;
    }) => {
      if (busyRef.current) return;
      busyRef.current = true;

      void (async () => {
        setStage("preparing");
        setPrepared(null);
        setExecuted(null);
        setFailure(null);
        setProgress(null);
        setError(null);
        // 同意ダイアログに出す内容はここで確定させる。ダイアログを開いてから
        // 入力欄をいじられると「確認した内容」と「送る内容」がずれるため
        setInfo(req.info);
        setLog([
          "アップロードの下調べを始めます（読み取りだけで、VRChat側には何も作られません）。Unityの起動を含めて30秒ほどかかります…",
        ]);

        try {
          const job = await submitUploadPrepare({
            scenePath: req.scenePath,
            targetId: req.targetId,
            targetPath: req.targetPath,
          });
          const outcome = await followJob(job.id, appendLog);
          const result = await fetchUploadResult("prepare").catch(() => null);

          if (!result) {
            setFailure({
              phase: "prepare",
              result: null,
              reason: outcome.reason ?? "Unityが結果を返しませんでした",
            });
            setStage("failed");
            return;
          }
          if (!result.ok) {
            setFailure({ phase: "prepare", result, reason: result.error });
            setStage("failed");
            return;
          }

          setPrepared(result);
          setStage("confirming");
        } catch (e) {
          setError(e);
          setStage("failed");
        } finally {
          busyRef.current = false;
        }
      })();
    },
    [appendLog],
  );

  const agreeAndExecute = useCallback(() => {
    // 「confirming である」＝確認ダイアログが出ていて、ユーザーがそこで
    // 押した、ということ。この条件を外すと自動同意の経路ができてしまう
    if (stage !== "confirming" || !prepared || busyRef.current) return;
    busyRef.current = true;

    const target = prepared;
    const overwrite = target.mode === "overwrite";

    void (async () => {
      setStage("executing");
      setProgress(null);
      setFailure(null);
      setError(null);
      setLog([
        overwrite
          ? `「${target.remote.name}」を上書きします。ビルドとアップロードで3分ほどかかります…`
          : "アバターを新規作成します。ビルドとアップロードで3分ほどかかります…",
      ]);

      try {
        // 対象はprepareの結果をそのまま使う（自動選択でもtargetIdは必ず埋まっている）。
        // 確認したものと違うアバターを上げないための固定
        const job = await submitUploadExecute({
          scenePath: target.scenePath || undefined,
          targetId: target.targetId || undefined,
          agreed: true,
          ...(overwrite
            ? { allowOverwrite: true, expectedBlueprintId: target.blueprintId }
            : {}),
          info: info ?? undefined,
        });

        const outcome = await followJob(job.id, appendLog);
        const buildTarget: UploadBuildTarget = "Win64";
        const result = await fetchUploadResult("execute", buildTarget).catch(() => null);

        if (!result || !result.ok) {
          setFailure({
            phase: "execute",
            result,
            reason: outcome.reason ?? result?.error ?? "アップロードに失敗しました",
          });
          setStage("failed");
          return;
        }

        setExecuted(result);
        setStage("succeeded");
      } catch (e) {
        setError(e);
        setStage("failed");
      } finally {
        busyRef.current = false;
      }
    })();
  }, [stage, prepared, info, appendLog]);

  const cancel = useCallback(() => {
    // 承諾せずに閉じた場合。prepareは何も採番していないので後始末は要らない。
    //
    // **prepared は消さない。** 上書きのときにパネルが「リモートの現在値」を
    // 見せて入力欄へ取り込ませるため（タスク5）。stageがidleに落ちるので
    // ダイアログは閉じるし、agreeAndExecute は confirming でしか動かないので、
    // 残っている prepared が勝手にアップロードに使われることはない
    setStage("idle");
    setLog((prev) => [...prev, "アップロードを取りやめました（VRChat側には何も作られていません）"]);
  }, []);

  const reset = useCallback(() => {
    if (busyRef.current) return;
    setStage("idle");
    setPrepared(null);
    setExecuted(null);
    setFailure(null);
    setProgress(null);
    setError(null);
    setLog([]);
  }, []);

  return (
    <UploadContext.Provider
      value={{
        stage,
        prepared,
        info,
        executed,
        failure,
        progress,
        log,
        error,
        prepare,
        agreeAndExecute,
        cancel,
        reset,
      }}
    >
      {children}
    </UploadContext.Provider>
  );
}
