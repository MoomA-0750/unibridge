import type { BackgroundJob } from "@/lib/api";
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
    detail:
      active?.s.detail?.kind === "status"
        ? active.s.percent != null
          ? `${active.s.percent}% · ${active.s.detail.text}`
          : active.s.detail.text
        : null,
    target: groups.length > 1 && active?.target ? UPLOAD_BUILD_TARGET_LABEL[active.target] : null,
  };
}

