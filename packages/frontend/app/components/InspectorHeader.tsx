"use client";

import { useState } from "react";
import type { GameObjectNode, InspectorResponse, PropertyEdit, PropertyEntry } from "@/lib/types";
import { submitApplyEditJob } from "@/lib/api";
import { awaitJobDone } from "@/lib/jobs";
import { notifyUnityContentChanged } from "@/lib/events";
import { stopEnterPropagation } from "@/lib/inspector";
import { useHierarchy } from "../context/HierarchyContext";
import { useAutoPreview } from "../context/AutoPreviewContext";
import { useHistory } from "../context/HistoryContext";
import { useT } from "../context/LocaleContext";
import { ErrorNotice } from "./ErrorNotice";
import type { ClippedUnityParts } from "./EditorWindowsPanel";
import type { EditorWindowElement } from "@unibridge/shared";
import styles from "../ui.module.css";
import { Icon } from "./Icon";

// ---------------------------------------------------------------------------
// Inspector の上の部分（有効・名前・タグ・レイヤー・Transform）を自前で描く。
//
// ここはどの GameObject でも形が同じなので、Unity の描画に頼らず指で触りやすく作る。
// その下のコンポーネントは、ツールごとに組み立て方がばらばらなので Unity の描画を出す
// （UnityInspectorPanel が組み合わせる）。
// 書いたらその場で保存する（Unity の Inspector と同じ。下の Unity の描画もその場で書く）
//
// Static と Prefab の行（Open・Select・Overrides）は、Unity の描いた同じ部品を押す。
// 出てくるメニューや Overrides の窓は Unity のものがそのまま出る（作り直すと Unity と食い違う）
// ---------------------------------------------------------------------------

/** 同じ行にあるか（IMGUI の行は 18〜20 点。少しずれても同じ行とみなす） */
function sameRow(a: EditorWindowElement, b: EditorWindowElement): boolean {
  return Math.abs(a.y - b.y) < 6;
}

/**
 * 切った部分から、Static と Prefab の行の部品を拾う。文字ではなく GUIStyle で拾う
 * （文字は Unity の表示言語で変わる）
 */
function findUnityParts(elements: EditorWindowElement[]) {
  const staticDrop = elements.find((e) => e.style === "StaticDropdown");
  const staticToggle = staticDrop
    ? elements.filter((e) => e.style === "toggle" && sameRow(e, staticDrop) && e.x < staticDrop.x).pop()
    : undefined;
  const staticLabel = staticToggle
    ? elements.find((e) => e.style === "ControlLabel" && sameRow(e, staticToggle) && e.x > staticToggle.x)
    : undefined;
  const overrides = elements.find((e) => e.style === "MiniPullDown");
  const prefabButtons = overrides
    ? elements.filter((e) => e.style === "minibutton" && sameRow(e, overrides) && e.text)
    : [];
  // Prefab の元のアセット（Overrides の行のすぐ上の欄）
  const prefabField = overrides
    ? elements.filter((e) => e.style === "ObjectField" && e.y < overrides.y).pop()
    : undefined;
  const prefabLabel = prefabField
    ? elements.find((e) => e.style === "ControlLabel" && sameRow(e, prefabField) && e.x < prefabField.x)
    : undefined;
  return { staticDrop, staticToggle, staticLabel, overrides, prefabButtons, prefabField, prefabLabel };
}

const GAMEOBJECT_TYPE_ID = "UnityEngine.GameObject, UnityEngine.CoreModule";
export const TRANSFORM_TYPE_ID = "UnityEngine.Transform, UnityEngine.CoreModule";

const AXES = ["X", "Y", "Z"] as const;

/** 自前で描けるか（GameObject の見出しがあり、先頭が素の Transform のとき。RectTransform は Unity に任せる） */
export function canDrawInspectorHeader(detail: InspectorResponse | null): boolean {
  return !!detail?.gameObject && detail.components[0]?.typeId === TRANSFORM_TYPE_ID;
}

/**
 * 選び直した直後、Unity から中身が届くまでの仮の中身（ツリーが持っている名前・有効・Transform から作る）。
 * 書けないものとして出す（タグ・レイヤーは空）。★これが無いと、届くまでの間は見出しを
 * Unity の描画に戻すしかなく、選び直すたびに Inspector がちらついた。
 * RectTransform などツリーだけでは形が決まらないものは null（Unity の描画のまま）
 */
export function placeholderInspectorDetail(node: GameObjectNode): InspectorResponse | null {
  if (node.components[0] !== "Transform") return null;
  const entry = (path: string, type: string, value: string): PropertyEntry => ({
    name: path,
    value,
    editValue: value,
    path,
    type,
    editable: false,
    options: [],
  });
  const vec = (v: [number, number, number]) => v.join(",");
  return {
    id: node.id,
    name: node.name,
    gameObject: {
      type: "GameObject",
      typeId: GAMEOBJECT_TYPE_ID,
      properties: [
        entry("m_IsActive", "Boolean", node.active ? "True" : "False"),
        entry("m_Name", "String", node.name),
        entry("m_TagString", "Enum", ""),
        entry("m_Layer", "Enum", ""),
      ],
    },
    components: [
      {
        type: "Transform",
        typeId: TRANSFORM_TYPE_ID,
        properties: [
          entry("m_LocalPosition", "Vector3", vec(node.position)),
          entry("m_LocalRotation", "Quaternion", vec(node.rotation)),
          entry("m_LocalScale", "Vector3", vec(node.scale)),
        ],
      },
    ],
  };
}

function prop(list: PropertyEntry[] | undefined, path: string): PropertyEntry | undefined {
  return list?.find((p) => p.path === path);
}

export function InspectorHeader({
  detail,
  unity,
}: {
  detail: InspectorResponse;
  /** 切った部分の Unity の部品（Static・Prefab の行はこれを押す） */
  unity?: ClippedUnityParts;
}) {
  const t = useT();
  const { dumpedScenePath, dumpedPrefabPath, pendingEdits } = useHierarchy();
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

  const parts = findUnityParts(unity?.elements ?? []);
  const canPressUnity = !!unity?.canPress && !busy;
  const pressUnity = (e: EditorWindowElement | undefined, title?: string) => {
    if (e && unity && canPressUnity) unity.press(e, title);
  };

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

  /** 位置・回転・拡大の1軸。打ち終えたら（Enter・外す）3軸まとめて書く */
  const axisInput = (p: PropertyEntry, axis: number, label: string) => {
    const parts = valueOf(p).split(",");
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
          value={valueOf(p)}
          disabled={busy || !p.editable}
          onChange={(e) => apply({ componentIndex: -1, path: p.path, type: "Enum", value: e.target.value }, label)}
        >
          {/* 未定義の値（消されたタグ等）は選べないが、今の値として見せる */}
          {valueOf(p) === "" && <option value="">{p.value}</option>}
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
  const nameShown = drafts.get(nameKey) ?? (name ? valueOf(name) : detail.name);
  const commitName = () => {
    const raw = drafts.get(nameKey);
    if (!name || raw === undefined || raw === valueOf(name)) return;
    apply({ componentIndex: -1, path: "m_Name", type: name.type, value: raw }, t("inspector_head.name"));
  };

  return (
    <div className={styles.inspectorHead} aria-busy={busy}>
      <div className={styles.inspectorHeadRow}>
        {active && (
          <input
            type="checkbox"
            className={styles.inspectorHeadCheck}
            checked={valueOf(active) === "True"}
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
        {parts.staticToggle && (
          <span className={styles.inspectorHeadStatic}>
            <label className={styles.inspectorHeadPair}>
              <input
                type="checkbox"
                className={styles.inspectorHeadCheck}
                checked={parts.staticToggle.on}
                disabled={!canPressUnity}
                onChange={() => pressUnity(parts.staticToggle)}
              />
              <span>{parts.staticLabel?.text || "Static"}</span>
            </label>
            {parts.staticDrop && (
              <button
                type="button"
                className={styles.inspectorMinorButton}
                disabled={!canPressUnity}
                aria-label={parts.staticLabel?.tooltip || "Static"}
                onClick={() => pressUnity(parts.staticDrop, parts.staticLabel?.text || "Static")}
              >
                <Icon name="chevronDown" size={12} />
              </button>
            )}
          </span>
        )}
      </div>
      <div className={styles.inspectorHeadRow}>
        {enumSelect(tag, t("inspector_head.tag"))}
        {enumSelect(layer, t("inspector_head.layer"))}
      </div>
      {parts.overrides && (
        <div className={styles.inspectorHeadRow}>
          <span className={styles.inspectorHeadLabel}>{parts.prefabLabel?.text || "Prefab"}</span>
          <span className={styles.inspectorHeadPrefab}>
            {parts.prefabField && <span className={styles.inspectorHeadPrefabName}>{parts.prefabField.text}</span>}
            <button
              type="button"
              className={styles.inspectorMinorButton}
              disabled={!canPressUnity}
              onClick={() => pressUnity(parts.overrides)}
            >
              {parts.overrides.text} <Icon name="chevronDown" size={12} />
            </button>
            {parts.prefabButtons.map((b, i) => (
              <button
                key={i}
                type="button"
                className={styles.inspectorMinorButton}
                disabled={!canPressUnity}
                title={b.tooltip || undefined}
                onClick={() => pressUnity(b)}
              >
                {b.text}
              </button>
            ))}
          </span>
        </div>
      )}
      <div className={styles.inspectorHeadSection}>{t("inspector_head.transform")}</div>
      {vectorRow("m_LocalPosition", t("inspector_head.position"))}
      {vectorRow("m_LocalRotation", t("inspector_head.rotation"))}
      {vectorRow("m_LocalScale", t("inspector_head.scale"))}
      {error !== null && <ErrorNotice error={error} />}
    </div>
  );
}
