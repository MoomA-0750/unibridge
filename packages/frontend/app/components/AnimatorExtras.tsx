"use client";

import { useEffect, useState } from "react";
import { searchFiles, type AnimatorEditOp } from "@/lib/api";
import type { AnimBehaviour, AnimBlendTree, AnimLayer, AnimParam } from "@/lib/animation";
import type { PropertyEntry } from "@/lib/types";
import { useT } from "../context/LocaleContext";
import { Icon } from "./Icon";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// Animator パネルの、図の外で直すもの（Unity の Animator の窓と、ステートを選んだときの Inspector）。
//   - レイヤーの設定（名前・重み・ブレンド・Avatar Mask・IK Pass・並び・消す）
//   - ブレンドツリー（種類・パラメーター・子のモーションと閾値・位置・速さ・入れ子のツリー）
//   - Behaviour（VRChat の Avatar Parameter Driver など。足す・消す・欄を直す）
// どれも1回の操作が .controller を書き換える1件の仕事（AnimatorPanel の edit を通す）
// ---------------------------------------------------------------------------

type Edit = (ops: AnimatorEditOp[], label: string) => void;

const stop = (e: React.KeyboardEvent<HTMLInputElement>) => {
  e.stopPropagation();
  if (e.key === "Enter" && !e.nativeEvent.isComposing) (e.target as HTMLInputElement).blur();
};

/** 数の欄（Enter か欄の外で決める。変わっていなければ送らない） */
function NumberField({
  value,
  label,
  busy,
  onCommit,
  step = "any",
}: {
  value: number;
  label: string;
  busy: boolean;
  onCommit: (n: number) => void;
  step?: string;
}) {
  return (
    <input
      type="number"
      className={`${styles.field} ${styles.animParamNumber}`}
      defaultValue={Number(value.toFixed(5))}
      step={step}
      aria-label={label}
      disabled={busy}
      onKeyDown={stop}
      onBlur={(e) => {
        const n = Number(e.target.value);
        if (e.target.value.trim() !== "" && Number.isFinite(n) && n !== Number(value.toFixed(5))) onCommit(n);
      }}
    />
  );
}

// ---- レイヤー -------------------------------------------------------------------

export function LayerSettings({
  layer,
  index,
  count,
  busy,
  onEdit,
  onRemoved,
  onMoved,
}: {
  layer: AnimLayer;
  index: number;
  count: number;
  busy: boolean;
  onEdit: Edit;
  onRemoved: () => void;
  onMoved: (to: number) => void;
}) {
  const t = useT();
  const [masks, setMasks] = useState<string[]>([]);
  useEffect(() => {
    let alive = true;
    searchFiles("Assets", "t:AvatarMask")
      .then((r) => {
        if (alive) setMasks(r.entries.filter((e) => e.type === "file").map((e) => e.path));
      })
      .catch(() => {
        // 取れなくても今のマスクは出す
      });
    return () => {
      alive = false;
    };
  }, []);
  const maskPath = layer.avatarMaskPath ?? "";
  const set = (patch: Partial<{ weight: number; blending: string; mask: string; ik: boolean }>) =>
    onEdit(
      [
        {
          op: "set-layer",
          index,
          value: patch.weight ?? layer.defaultWeight,
          paramType: patch.blending ?? layer.blendingMode,
          motionPath: patch.mask ?? maskPath,
          flag: patch.ik ?? layer.ikPass,
        },
      ],
      t("animator.label.layer", { name: layer.name }),
    );
  const maskOptions = maskPath && !masks.includes(maskPath) ? [maskPath, ...masks] : masks;
  return (
    <div className={styles.animLayerSettings}>
      <input
        className={`${styles.field} ${styles.animNameInput}`}
        defaultValue={layer.name}
        aria-label={t("animator.layer_name")}
        disabled={busy}
        onKeyDown={stop}
        onBlur={(e) => {
          const v = e.target.value.trim();
          if (v && v !== layer.name) onEdit([{ op: "rename-layer", index, name: v }], t("animator.label.layer", { name: v }));
          else e.target.value = layer.name;
        }}
      />
      <dl className={styles.animDl}>
        <dt>{t("animator.weight")}</dt>
        <dd>
          <NumberField value={layer.defaultWeight} label={t("animator.weight")} busy={busy} onCommit={(n) => set({ weight: Math.min(1, Math.max(0, n)) })} />
        </dd>
        <dt>{t("animator.blending")}</dt>
        <dd>
          <select className={styles.field} value={layer.blendingMode} disabled={busy} onChange={(e) => set({ blending: e.target.value })}>
            <option value="Override">Override</option>
            <option value="Additive">Additive</option>
          </select>
        </dd>
        <dt>Mask</dt>
        <dd>
          <select className={styles.field} value={maskPath} disabled={busy} onChange={(e) => set({ mask: e.target.value })}>
            <option value="">{t("animator.none_motion")}</option>
            {maskOptions.map((m) => (
              <option key={m} value={m}>
                {m.split("/").pop()?.replace(/\.mask$/, "")}
              </option>
            ))}
          </select>
        </dd>
        <dt>IK Pass</dt>
        <dd>
          <input type="checkbox" checked={layer.ikPass} disabled={busy} onChange={(e) => set({ ik: e.target.checked })} />
        </dd>
      </dl>
      <div className={styles.animDetailButtons}>
        <button type="button" className={styles.inspectorMinorButton} disabled={busy || index === 0} onClick={() => onMoved(index - 1)}>
          {t("animator.layer_up")}
        </button>
        <button type="button" className={styles.inspectorMinorButton} disabled={busy || index >= count - 1} onClick={() => onMoved(index + 1)}>
          {t("animator.layer_down")}
        </button>
        <button type="button" className={styles.inspectorMinorButton} disabled={busy || count <= 1} onClick={onRemoved}>
          {t("animator.layer_delete")}
        </button>
      </div>
    </div>
  );
}

// ---- ブレンドツリー -------------------------------------------------------------

const BLEND_TYPES = ["Simple1D", "SimpleDirectional2D", "FreeformDirectional2D", "FreeformCartesian2D", "Direct"] as const;

export function BlendTreeEditor({
  treeId,
  trees,
  parameters,
  clips,
  busy,
  onEdit,
  depth = 0,
}: {
  treeId: string;
  trees: AnimBlendTree[];
  parameters: AnimParam[];
  clips: { name: string; assetPath: string }[];
  busy: boolean;
  onEdit: Edit;
  depth?: number;
}) {
  const t = useT();
  const tree = trees.find((x) => x.id === treeId);
  if (!tree) return null;
  const floats = parameters.filter((p) => p.type === "Float").map((p) => p.name);
  const is1D = tree.blendType === "Simple1D";
  const isDirect = tree.blendType === "Direct";
  const is2D = !is1D && !isDirect;
  const label = t("animator.label.blendtree", { name: tree.name });
  const paramSelect = (value: string, onChange: (v: string) => void, aria: string) => (
    <select className={styles.field} value={value} disabled={busy} aria-label={aria} onChange={(e) => onChange(e.target.value)}>
      {!floats.includes(value) && <option value={value}>{value}</option>}
      {floats.map((p) => (
        <option key={p} value={p}>
          {p}
        </option>
      ))}
    </select>
  );
  return (
    <div className={styles.animBlendTree} style={{ marginLeft: depth * 12 }}>
      <p className={styles.animDetailSub}>
        {t("animator.blendtree")} — {tree.name}
      </p>
      <dl className={styles.animDl}>
        <dt>{t("animator.blend_type")}</dt>
        <dd>
          <select
            className={styles.field}
            value={tree.blendType}
            disabled={busy}
            onChange={(e) => onEdit([{ op: "set-blendtree", treeId, paramType: e.target.value }], label)}
          >
            {BLEND_TYPES.map((b) => (
              <option key={b} value={b}>
                {b}
              </option>
            ))}
          </select>
        </dd>
        {!isDirect && (
          <>
            <dt>{t("animator.parameter")}</dt>
            <dd>{paramSelect(tree.blendParameter, (v) => onEdit([{ op: "set-blendtree", treeId, paramName: v }], label), t("animator.parameter"))}</dd>
          </>
        )}
        {is2D && (
          <>
            <dt>{t("animator.parameter")} Y</dt>
            <dd>{paramSelect(tree.blendParameterY, (v) => onEdit([{ op: "set-blendtree", treeId, paramName2: v }], label), `${t("animator.parameter")} Y`)}</dd>
          </>
        )}
      </dl>
      <ul className={styles.animBlendChildren}>
        {tree.children.map((c, i) => {
          const base = {
            op: "set-blend-child" as const,
            treeId,
            index: i,
            motionPath: c.motionPath,
            value: c.threshold,
            x: c.x,
            y: c.y,
            timeScale: c.timeScale,
            paramName: c.directParameter,
          };
          return (
            <li key={`${i}:${c.motion}:${c.threshold}:${c.x}:${c.y}:${c.timeScale}`} className={styles.animBlendChild}>
              {c.motionKind === "BlendTree" ? (
                <span className={styles.animBadge}>{c.motion || "Blend Tree"}</span>
              ) : (
                <select
                  className={styles.field}
                  value={c.motionPath}
                  disabled={busy}
                  aria-label={t("animator.motion")}
                  onChange={(e) => onEdit([{ ...base, motionPath: e.target.value }], label)}
                >
                  <option value="">{t("animator.none_motion")}</option>
                  {c.motionPath && !clips.some((x) => x.assetPath === c.motionPath) && <option value={c.motionPath}>{c.motion}</option>}
                  {clips.map((x) => (
                    <option key={x.assetPath + x.name} value={x.assetPath}>
                      {x.name}
                    </option>
                  ))}
                </select>
              )}
              {is1D && (
                <label className={styles.animInline}>
                  {t("animator.threshold")}
                  <NumberField value={c.threshold} label={t("animator.threshold")} busy={busy} onCommit={(n) => onEdit([{ ...base, value: n }], label)} />
                </label>
              )}
              {is2D && (
                <>
                  <label className={styles.animInline}>
                    X
                    <NumberField value={c.x} label="X" busy={busy} onCommit={(n) => onEdit([{ ...base, x: n }], label)} />
                  </label>
                  <label className={styles.animInline}>
                    Y
                    <NumberField value={c.y} label="Y" busy={busy} onCommit={(n) => onEdit([{ ...base, y: n }], label)} />
                  </label>
                </>
              )}
              {isDirect &&
                paramSelect(c.directParameter, (v) => onEdit([{ ...base, paramName: v }], label), t("animator.parameter"))}
              <label className={styles.animInline}>
                {t("animator.speed")}
                <NumberField value={c.timeScale} label={t("animator.speed")} busy={busy} onCommit={(n) => onEdit([{ ...base, timeScale: n }], label)} />
              </label>
              <button
                type="button"
                className={styles.animRowDelete}
                disabled={busy}
                title={t("animator.blend_remove")}
                aria-label={t("animator.blend_remove")}
                onClick={() => onEdit([{ op: "remove-blend-child", treeId, index: i }], label)}
              >
                <Icon name="close" size={11} />
              </button>
              {c.motionKind === "BlendTree" && c.treeId && (
                <BlendTreeEditor
                  treeId={c.treeId}
                  trees={trees}
                  parameters={parameters}
                  clips={clips}
                  busy={busy}
                  onEdit={onEdit}
                  depth={depth + 1}
                />
              )}
            </li>
          );
        })}
      </ul>
      <div className={styles.animDetailButtons}>
        <button
          type="button"
          className={styles.inspectorMinorButton}
          disabled={busy}
          onClick={() =>
            onEdit(
              [{ op: "add-blend-child", treeId, motionPath: "", value: tree.children.length, x: 0, y: 0 }],
              label,
            )
          }
        >
          {t("animator.blend_add_motion")}
        </button>
        <button
          type="button"
          className={styles.inspectorMinorButton}
          disabled={busy}
          onClick={() => onEdit([{ op: "add-blend-child-tree", treeId, value: tree.children.length }], label)}
        >
          {t("animator.blend_add_tree")}
        </button>
      </div>
    </div>
  );
}

// ---- Behaviour ------------------------------------------------------------------

export function BehaviourEditor({
  owner,
  behaviours,
  types,
  busy,
  onEdit,
}: {
  /** どのステート（か、ステートマシン）の Behaviour か */
  owner: { stateId?: string; machineId?: string; name: string };
  behaviours: AnimBehaviour[];
  types: { name: string; fullName: string }[];
  busy: boolean;
  onEdit: Edit;
}) {
  const t = useT();
  const [adding, setAdding] = useState("");
  const label = t("animator.label.behaviour", { name: owner.name });
  const who = owner.stateId ? { stateId: owner.stateId } : { machineId: owner.machineId };
  return (
    <div className={styles.animBehaviours}>
      <p className={styles.animDetailSub}>{t("animator.behaviours")}</p>
      {behaviours.map((b, bi) => (
        <div key={`${bi}:${b.typeName}`} className={styles.animBehaviour}>
          <div className={styles.animBehaviourHead}>
            <strong>{b.typeName}</strong>
            <button
              type="button"
              className={styles.animRowDelete}
              disabled={busy}
              title={t("animator.behaviour_remove")}
              aria-label={t("animator.behaviour_remove")}
              onClick={() => onEdit([{ op: "remove-behaviour", ...who, index: bi }], label)}
            >
              <Icon name="close" size={11} />
            </button>
          </div>
          <PropertyRows
            properties={b.properties}
            busy={busy}
            onSet={(path, propType, editValue) => onEdit([{ op: "set-behaviour", ...who, index: bi, path, propType, editValue }], label)}
          />
        </div>
      ))}
      <div className={styles.animInline}>
        <select className={styles.field} value={adding} disabled={busy} aria-label={t("animator.behaviour_add")} onChange={(e) => setAdding(e.target.value)}>
          <option value="">{t("animator.behaviour_pick")}</option>
          {types.map((x) => (
            <option key={x.fullName} value={x.fullName}>
              {x.name}
            </option>
          ))}
        </select>
        <button
          type="button"
          className={styles.inspectorMinorButton}
          disabled={busy || !adding}
          onClick={() => {
            onEdit([{ op: "add-behaviour", ...who, typeName: adding }], label);
            setAdding("");
          }}
        >
          {t("animator.behaviour_add")}
        </button>
      </div>
    </div>
  );
}

/** Behaviour の欄（Inspector と同じ形の値。配列は要素を足す・消す） */
function PropertyRows({
  properties,
  busy,
  onSet,
}: {
  properties: PropertyEntry[];
  busy: boolean;
  onSet: (path: string, type: string, value: string) => void;
}) {
  const t = useT();
  return (
    <ul className={styles.animPropList}>
      {properties.map((p) => {
        const indent = (p.depth ?? 0) * 12;
        // 配列の要素（Element 0 などの見出し）。消すボタンを付ける
        const elementMatch = /^(.*)\.Array\.data\[(\d+)\]$/.exec(p.path);
        const v = p.editValue ?? "";
        let field: React.ReactNode = <span className={styles.muted}>{p.value}</span>;
        if (p.isArray) {
          field = (
            <button
              type="button"
              className={styles.inspectorMinorButton}
              disabled={busy}
              onClick={() => onSet(p.path, "ArrayInsert", String(p.arraySize ?? 0))}
            >
              {t("animator.array_add")}
            </button>
          );
        } else if (p.editable) {
          if (p.type === "Boolean")
            field = <input type="checkbox" checked={v === "True" || v === "true"} disabled={busy} onChange={(e) => onSet(p.path, "Boolean", e.target.checked ? "true" : "false")} />;
          else if (p.type === "Enum")
            field = (
              <select className={styles.field} value={v} disabled={busy} onChange={(e) => onSet(p.path, "Enum", e.target.value)}>
                {(p.options ?? []).map((o, i) => (
                  <option key={o + i} value={String(i)}>
                    {o}
                  </option>
                ))}
              </select>
            );
          else if (p.type === "Float" || p.type === "Integer")
            field = (
              <NumberField
                value={Number(v) || 0}
                label={p.name}
                busy={busy}
                step={p.type === "Integer" ? "1" : "any"}
                onCommit={(n) => onSet(p.path, p.type, String(p.type === "Integer" ? Math.round(n) : n))}
              />
            );
          else if (p.type === "String")
            field = (
              <input
                className={styles.field}
                defaultValue={v}
                disabled={busy}
                aria-label={p.name}
                onKeyDown={stop}
                onBlur={(e) => {
                  if (e.target.value !== v) onSet(p.path, "String", e.target.value);
                }}
              />
            );
        }
        return (
          <li key={`${p.path}:${v}:${p.arraySize ?? ""}`} className={styles.animPropRow} style={{ paddingLeft: indent }}>
            <span className={styles.animPropName}>{p.name}</span>
            {field}
            {elementMatch && !p.isArray && p.type === "Generic" && (
              <button
                type="button"
                className={styles.animRowDelete}
                disabled={busy}
                title={t("animator.array_remove")}
                aria-label={t("animator.array_remove")}
                onClick={() => onSet(elementMatch[1], "ArrayDelete", elementMatch[2])}
              >
                <Icon name="close" size={11} />
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}
