"use client";

import { useState } from "react";
import type { InspectorResponse, PropertyEdit, PropertyEntry } from "@/lib/types";
import { submitApplyEditJob } from "@/lib/api";
import { awaitJobDone } from "@/lib/jobs";
import { notifyUnityContentChanged } from "@/lib/events";
import { useHierarchyPick } from "../context/HierarchyContext";
import { useAutoPreview } from "../context/AutoPreviewContext";
import { useHistory } from "../context/HistoryContext";
import { useT } from "../context/LocaleContext";

/**
 * 自前で描いた欄の「書いたらその場で保存する」（Unity の Inspector と同じ）。
 * 見出し（`InspectorHeader`）と、自前で描くコンポーネント（`OwnComponentBody`）で使う。
 *
 * 打ちかけの値（drafts）と書き終えた値（written）を持つ。対象の中身（detail）が届き直したら消す
 */
export function useImmediateEdit(detail: InspectorResponse) {
  const t = useT();
  const { dumpedScenePath, dumpedPrefabPath, pendingEdits } = useHierarchyPick("dumpedScenePath", "dumpedPrefabPath", "pendingEdits");
  const { requestRecapture } = useAutoPreview();
  const { bumpHistory } = useHistory();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  /** 打ちかけの値（キーは `path` か `path:軸`）。書き終えたら、または対象が変わったら消す */
  const [drafts, setDrafts] = useState<Map<string, string>>(new Map());
  /**
   * 書き終えた値（キーは path）。取り直した中身が届くまでは、これを今の値として扱う。
   * ★届く前に元の値を打ち直すと、古い中身と同じなので書かずに済ませていた
   *   （1 → 1.25 → 1 と打つと、1 に戻らなかった。スマホで取り直しが遅いと起きた）
   */
  const [written, setWritten] = useState<Map<string, string>>(new Map());
  const [shownFor, setShownFor] = useState(detail);
  if (shownFor !== detail) {
    setShownFor(detail);
    setDrafts(new Map());
    setWritten(new Map());
  }
  /** 今の値（書き終えて取り直し待ちのものを含む） */
  const valueOf = (p: PropertyEntry | undefined) => (p ? (written.get(p.path) ?? p.editValue ?? "") : "");

  /** 1つ書く。`expectedTypeId` は書く先の型（添字がずれていたら Unity が断る） */
  const apply = (edit: Omit<PropertyEdit, "expectedTypeId">, expectedTypeId: string, what: string) => {
    if (busy) return;
    // 自前の Inspector に未保存の編集があると、取り直しで消える（ギズモと同じ扱い）
    if (pendingEdits.size > 0) {
      setError(new Error(t("gizmo.unsaved_edits")));
      return;
    }
    setBusy(true);
    setError(null);
    void (async () => {
      try {
        const job = await submitApplyEditJob(
          detail.id,
          [{ ...edit, expectedTypeId }],
          dumpedScenePath ?? undefined,
          dumpedPrefabPath ?? undefined,
          t("gizmo.job_label", { name: detail.name, what }),
        );
        await awaitJobDone(job.id, "hierarchy.job.save_failed");
        setWritten((prev) => new Map(prev).set(edit.path, edit.value));
        bumpHistory();
        // Hierarchy・Inspector（自前と Unity の描画の両方）を取り直し、プレビューを撮り直す
        notifyUnityContentChanged();
        requestRecapture(dumpedScenePath ?? undefined);
      } catch (e) {
        setError(e);
        setDrafts(new Map());
      } finally {
        setBusy(false);
      }
    })();
  };

  const draft = (key: string, value: string) => setDrafts((prev) => new Map(prev).set(key, value));
  const dropDraft = (key: string) =>
    setDrafts((prev) => {
      const next = new Map(prev);
      next.delete(key);
      return next;
    });

  return { busy, error, drafts, valueOf, apply, draft, dropDraft };
}
