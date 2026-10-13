"use client";

import { useState } from "react";
import type { InspectorResponse, PropertyEdit, PropertyEntry } from "@/lib/types";
import { submitApplyEditJob } from "@/lib/api";
import { awaitJobDone } from "@/lib/jobs";
import { notifyUnityContentChanged } from "@/lib/events";
import { stopEnterPropagation } from "@/lib/inspector";
import { useHierarchy } from "../context/HierarchyContext";
import { useAutoPreview } from "../context/AutoPreviewContext";
import { useHistory } from "../context/HistoryContext";
import { useT } from "../context/LocaleContext";
import { ErrorNotice } from "./ErrorNotice";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// Inspector の上の部分（有効・名前・タグ・レイヤー・Transform）を自前で描く。
//
// ここはどの GameObject でも形が同じなので、Unity の描画に頼らず指で触りやすく作る。
// その下のコンポーネントは、ツールごとに組み立て方がばらばらなので Unity の描画を出す
// （UnityInspectorPanel が組み合わせる）。
// 書いたらその場で保存する（Unity の Inspector と同じ。下の Unity の描画もその場で書く）
// ---------------------------------------------------------------------------

const GAMEOBJECT_TYPE_ID = "UnityEngine.GameObject, UnityEngine.CoreModule";
export const TRANSFORM_TYPE_ID = "UnityEngine.Transform, UnityEngine.CoreModule";

const AXES = ["X", "Y", "Z"] as const;

/** 自前で描けるか（GameObject の見出しがあり、先頭が素の Transform のとき。RectTransform は Unity に任せる） */
export function canDrawInspectorHeader(detail: InspectorResponse | null): boolean {
  return !!detail?.gameObject && detail.components[0]?.typeId === TRANSFORM_TYPE_ID;
}

function prop(list: PropertyEntry[] | undefined, path: string): PropertyEntry | undefined {
  return list?.find((p) => p.path === path);
}

export function InspectorHeader({ detail }: { detail: InspectorResponse }) {
  const t = useT();
  const { dumpedScenePath, dumpedPrefabPath, pendingEdits } = useHierarchy();
  const { requestRecapture } = useAutoPreview();
  const { bumpHistory } = useHistory();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  /** 打ちかけの値（キーは `path` か `path:軸`）。書き終えたら、または対象が変わったら消す */
  const [drafts, setDrafts] = useState<Map<string, string>>(new Map());
  const [shownFor, setShownFor] = useState(detail);
  if (shownFor !== detail) {
    setShownFor(detail);
    setDrafts(new Map());
  }

  const go = detail.gameObject?.properties;
  const tf = detail.components[0]?.properties;
  const active = prop(go, "m_IsActive");
  const name = prop(go, "m_Name");
  const tag = prop(go, "m_TagString");
  const layer = prop(go, "m_Layer");

  const apply = (edit: Omit<PropertyEdit, "expectedTypeId">, what: string) => {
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
          [{ ...edit, expectedTypeId: edit.componentIndex === -1 ? GAMEOBJECT_TYPE_ID : TRANSFORM_TYPE_ID }],
          dumpedScenePath ?? undefined,
          dumpedPrefabPath ?? undefined,
          t("gizmo.job_label", { name: detail.name, what }),
        );
        await awaitJobDone(job.id, "hierarchy.job.save_failed");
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

  /** 位置・回転・拡大の1軸。打ち終えたら（Enter・外す）3軸まとめて書く */
  const axisInput = (p: PropertyEntry, axis: number, label: string) => {
    const parts = (p.editValue ?? "").split(",");
    const key = `${p.path}:${axis}`;
    const shown = drafts.get(key) ?? parts[axis] ?? "";
    const commit = () => {
      const raw = drafts.get(key);
      if (raw === undefined || raw.trim() === parts[axis]) return;
      if (raw.trim() === "" || !Number.isFinite(Number(raw))) {
        setDrafts((prev) => {
          const next = new Map(prev);
          next.delete(key);
          return next;
        });
        return;
      }
      const next = [...parts];
      next[axis] = String(Number(raw));
      apply({ componentIndex: 0, path: p.path, type: p.type, value: next.join(",") }, label);
    };
    return (
      <label key={key} className={styles.inspectorAxis}>
        <span className={styles.inspectorAxisLabel}>{AXES[axis]}</span>
        <input
          className={styles.inspectorAxisInput}
          inputMode="decimal"
          value={shown}
          disabled={busy || !p.editable}
          onChange={(e) => draft(key, e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            stopEnterPropagation(e);
            if (e.key === "Enter") e.currentTarget.blur();
          }}
        />
      </label>
    );
  };

  const vectorRow = (path: string, label: string) => {
    const p = prop(tf, path);
    if (!p) return null;
    return (
      <div className={styles.inspectorHeadRow} key={path}>
        <span className={styles.inspectorHeadLabel}>{label}</span>
        <span className={styles.inspectorAxisRow}>{AXES.map((_, i) => axisInput(p, i, label))}</span>
      </div>
    );
  };

  const enumSelect = (p: PropertyEntry | undefined, label: string) => {
    if (!p) return null;
    return (
      <label className={styles.inspectorHeadPair}>
        <span className={styles.inspectorHeadLabel}>{label}</span>
        <select
          className={styles.inspectorEditInput}
          value={p.editValue}
          disabled={busy || !p.editable}
          onChange={(e) => apply({ componentIndex: -1, path: p.path, type: "Enum", value: e.target.value }, label)}
        >
          {/* 未定義の値（消されたタグ等）は選べないが、今の値として見せる */}
          {p.editValue === "" && <option value="">{p.value}</option>}
          {(p.options ?? []).map((o, i) => (
            <option key={i} value={String(i)}>
              {o}
            </option>
          ))}
        </select>
      </label>
    );
  };

  const nameKey = "m_Name";
  const nameShown = drafts.get(nameKey) ?? name?.editValue ?? detail.name;
  const commitName = () => {
    const raw = drafts.get(nameKey);
    if (!name || raw === undefined || raw === name.editValue) return;
    apply({ componentIndex: -1, path: "m_Name", type: name.type, value: raw }, t("inspector_head.name"));
  };

  return (
    <div className={styles.inspectorHead} aria-busy={busy}>
      <div className={styles.inspectorHeadRow}>
        {active && (
          <input
            type="checkbox"
            className={styles.inspectorHeadCheck}
            checked={active.editValue === "True"}
            disabled={busy || !active.editable}
            aria-label={t("inspector_head.active")}
            onChange={(e) =>
              apply(
                { componentIndex: -1, path: "m_IsActive", type: "Boolean", value: e.target.checked ? "True" : "False" },
                t("inspector_head.active"),
              )
            }
          />
        )}
        <input
          className={`${styles.inspectorEditInput} ${styles.inspectorHeadName}`}
          value={nameShown}
          disabled={busy || !name?.editable}
          aria-label={t("inspector_head.name")}
          onChange={(e) => draft(nameKey, e.target.value)}
          onBlur={commitName}
          onKeyDown={(e) => {
            stopEnterPropagation(e);
            if (e.key === "Enter") e.currentTarget.blur();
          }}
        />
      </div>
      <div className={styles.inspectorHeadRow}>
        {enumSelect(tag, t("inspector_head.tag"))}
        {enumSelect(layer, t("inspector_head.layer"))}
      </div>
      <div className={styles.inspectorHeadSection}>{t("inspector_head.transform")}</div>
      {vectorRow("m_LocalPosition", t("inspector_head.position"))}
      {vectorRow("m_LocalRotation", t("inspector_head.rotation"))}
      {vectorRow("m_LocalScale", t("inspector_head.scale"))}
      {error !== null && <ErrorNotice error={error} />}
    </div>
  );
}
