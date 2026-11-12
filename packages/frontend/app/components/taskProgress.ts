import type { BackgroundAssistant, BackgroundJob } from "@/lib/api";
import type { MessageKey } from "@/lib/i18n";
import { toolDetail, toolKey } from "@/lib/assistant-tools";
import { executeSteps, prepareSteps } from "@/lib/upload-steps";
import type { UploadBuildTarget } from "@/lib/types";
import { UPLOAD_BUILD_TARGET_LABEL } from "../context/UploadContext";

// ---------------------------------------------------------------------------
// 裏の仕事の進み具合（右上の帯と「Unity と裏の仕事」の一覧で使う）
// ---------------------------------------------------------------------------

export type UploadView = {
  /** 0〜1。終わった段階の数＋今の段階の送った割合 */
  value: number;
  /** 今の段階が何番目か（終わった数＋1） */
  done: number;
  total: number;
  stepKey: string | null;
  detail: string | null;
  /** 送り先が2つ以上のときの、今の送り先 */
  target: string | null;
};

/** アップロードの仕事のログから、段階の数・今の段階・割合を出す（Upload パネルの段階の一覧と同じ組み立て） */
export function uploadView(j: BackgroundJob): UploadView | null {
  const u = j.upload;
  if (!u) return null;
  const targets = u.buildTargets.filter((x): x is UploadBuildTarget => x in UPLOAD_BUILD_TARGET_LABEL);
  const groups =
    j.name === "upload-prepare"
      ? prepareSteps(u.lines, false)
      : executeSteps(u.lines, targets.length ? targets : ["Win64"], { thumbnail: u.thumbnail, finished: false });
  const all = groups.flatMap((g) => g.steps.map((s) => ({ s, target: g.buildTarget })));
  if (!all.length) return null;
  const done = all.filter((x) => x.s.state === "done").length;
  const active = all.find((x) => x.s.state === "active");
  const frac = active?.s.percent != null ? active.s.percent / 100 : 0;
  return {
    value: (done + frac) / all.length,
    done: Math.min(all.length, done + (active ? 1 : 0)),
    total: all.length,
    stepKey: active ? active.s.key : null,
    // ★今の段階の割合は文に足さない。バーは全体の割合なので、並べると食い違って見えた
    //   SDK の文面に入っている割合（「Uploading File (30%)...」）も、同じ理由で外す
    detail: active?.s.detail?.kind === "status" ? active.s.detail.text.replace(/\s*\(\d+%\)/g, "") : null,
    target: groups.length > 1 && active?.target ? UPLOAD_BUILD_TARGET_LABEL[active.target] : null,
  };
}


/** 返答中の Claude が今していること（読める言葉で）。t は useT() の関数 */
export function assistantNow(a: BackgroundAssistant, t: (key: MessageKey, params?: Record<string, string | number>) => string): string {
  if (a.waitingPermission) return t("tasks.assistant_permission");
  if (!a.current) return t("tasks.assistant_thinking");
  const key = a.currentTool ? toolKey(a.currentTool) : null;
  const detail = toolDetail(a.current);
  const label = key ? t(key) : a.current;
  return t("tasks.assistant_now", { what: key && detail ? `${label} · ${detail}` : label });
}
