"use client";

import type { ComponentType } from "react";
import type { ComponentDetail, InspectorResponse, PropertyEntry } from "@/lib/types";
import { stopEnterPropagation } from "@/lib/inspector";
import { ErrorNotice } from "./ErrorNotice";
import { useImmediateEdit } from "./useImmediateEdit";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// コンポーネントの中身を自前で描く（見出しの下。見出しは Unity の描画のまま）。
// どれを描くかは `lib/own-components.ts`。書いたらその場で保存する（Unity の Inspector と同じ）
// ---------------------------------------------------------------------------

/** 型ごとの描き方。`OWN_COMPONENT_TYPE_IDS` に足した型をここで描く（無ければ既定の並び） */
export type OwnDrawerProps = {
  detail: InspectorResponse;
  index: number;
  component: ComponentDetail;
};
const TYPE_DRAWERS: Record<string, ComponentType<OwnDrawerProps>> = {};

export function OwnComponentBody(props: OwnDrawerProps) {
  const Drawer = TYPE_DRAWERS[props.component.typeId ?? ""] ?? DefaultDrawer;
  return <Drawer {...props} />;
}

const AXES: Record<string, string[]> = {
  Vector2: ["X", "Y"],
  Vector3: ["X", "Y", "Z"],
  Vector4: ["X", "Y", "Z", "W"],
  Color: ["R", "G", "B", "A"],
};

/** 既定の並び（GenericInspector と同じ: 上から順に、ラベルと欄） */
function DefaultDrawer({ detail, index, component }: OwnDrawerProps) {
  const rows = component.properties.filter((p) => p.path !== "m_Enabled" && p.depth === 0);
  return (
    <OwnFields detail={detail} index={index} component={component}>
      {(field) => rows.map((p) => field(p))}
    </OwnFields>
  );
}

/**
 * 欄を1つずつ描く道具を渡す。型ごとの描き方もこれで欄を並べる（並びだけを決める）
 */
export function OwnFields({
  detail,
  index,
  component,
  children,
}: OwnDrawerProps & { children: (field: (p: PropertyEntry | undefined, label?: string) => React.ReactNode) => React.ReactNode }) {
  const { busy, error, drafts, valueOf, apply, draft, dropDraft } = useImmediateEdit(detail);
  const typeId = component.typeId ?? "";
  const write = (p: PropertyEntry, value: string, label: string) =>
    apply({ componentIndex: index, path: p.path, type: p.type, value }, typeId, label);

  /** 打った値を確かめて書く（数でなければ戻す） */
  const commitText = (p: PropertyEntry, key: string, label: string, numeric: boolean, build: (raw: string) => string) => {
    const raw = drafts.get(key);
    if (raw === undefined) return;
    if (numeric && (raw.trim() === "" || !Number.isFinite(Number(raw)))) {
      dropDraft(key);
      return;
    }
    const value = build(numeric ? String(Number(raw)) : raw);
    if (value === valueOf(p)) {
      dropDraft(key);
      return;
    }
    write(p, value, label);
  };

  const textInput = (p: PropertyEntry, key: string, label: string, numeric: boolean, shown: string, build: (raw: string) => string, className: string) => (
    <input
      key={key}
      className={className}
      inputMode={numeric ? "decimal" : undefined}
      value={drafts.get(key) ?? shown}
      disabled={busy || !p.editable}
      aria-label={label}
      onChange={(e) => draft(key, e.target.value)}
      onBlur={() => commitText(p, key, label, numeric, build)}
      onKeyDown={(e) => {
        stopEnterPropagation(e);
        if (e.key === "Enter") e.currentTarget.blur();
      }}
    />
  );

  const field = (p: PropertyEntry | undefined, labelOverride?: string) => {
    if (!p) return null;
    const label = labelOverride ?? p.name;
    const current = valueOf(p);
    let input: React.ReactNode;
    if (p.type === "Boolean") {
      input = (
        <input
          type="checkbox"
          className={styles.inspectorHeadCheck}
          checked={current === "True"}
          disabled={busy || !p.editable}
          aria-label={label}
          onChange={(e) => write(p, e.target.checked ? "True" : "False", label)}
        />
      );
    } else if (p.type === "Enum") {
      input = (
        <select
          className={styles.inspectorEditInput}
          value={current}
          disabled={busy || !p.editable}
          aria-label={label}
          onChange={(e) => write(p, e.target.value, label)}
          onKeyDown={stopEnterPropagation}
        >
          {current === "" && <option value="">{p.value}</option>}
          {(p.options ?? []).map((o, i) => (
            <option key={i} value={String(i)}>
              {o}
            </option>
          ))}
        </select>
      );
    } else if (AXES[p.type]) {
      const parts = current.split(",");
      input = (
        <span className={styles.inspectorAxisRow}>
          {p.type === "Color" && (
            <span className={styles.inspectorColorSwatch}>
              <span
                className={styles.inspectorColorSwatchFill}
                style={{
                  background: `rgba(${parts.slice(0, 3).map((v) => Math.round(Number(v) * 255)).join(",")},${parts[3] ?? 1})`,
                }}
              />
            </span>
          )}
          {AXES[p.type].map((axis, i) => (
            <label key={axis} className={styles.inspectorAxis}>
              <span className={styles.inspectorAxisLabel}>{axis}</span>
              {textInput(p, `${p.path}:${i}`, `${label} ${axis}`, true, parts[i] ?? "", (raw) => {
                const next = [...parts];
                next[i] = raw;
                return next.join(",");
              }, styles.inspectorAxisInput)}
            </label>
          ))}
        </span>
      );
    } else {
      const numeric = p.type === "Integer" || p.type === "Float";
      input = textInput(p, p.path, label, numeric, current, (raw) => (p.type === "Integer" ? String(Math.trunc(Number(raw))) : raw), styles.inspectorEditInput);
    }
    return (
      <div className={styles.ownFieldRow} key={p.path}>
        <span className={styles.ownFieldLabel} title={label}>
          {label}
        </span>
        <span className={styles.ownFieldValue}>{input}</span>
      </div>
    );
  };

  return (
    <div className={styles.ownComponentBody} aria-busy={busy}>
      {children(field)}
      {error !== null && <ErrorNotice error={error} />}
    </div>
  );
}
