"use client";

import { useEffect, useState } from "react";
import type { GameObjectNode, InspectorResponse, PropertyEdit, PropertyEntry } from "@/lib/types";
import { stopEnterPropagation } from "@/lib/inspector";
import { useT } from "../context/LocaleContext";
import { useImmediateEdit } from "./useImmediateEdit";
import { ErrorNotice } from "./ErrorNotice";
import type { ClippedUnityParts } from "./EditorWindowsPanel";
import type { EditorWindowElement } from "@unibridge/shared";
import styles from "../ui.module.css";
import { Icon } from "./Icon";
import { formatFloat, parseNumeric } from "@/lib/numeric-input";
import { ScrubLabel } from "./ScrubLabel";
import { PrefabOverridesPopup, useRemovedRowsUnder } from "./PrefabOverridesPopup";

// ---------------------------------------------------------------------------
// Inspector の上の部分（有効・名前・タグ・レイヤー・Transform）を自前で描く。
//
// ここはどの GameObject でも形が同じなので、Unity の描画に頼らず指で触りやすく作る。
// その下のコンポーネントは、ツールごとに組み立て方がばらばらなので Unity の描画を出す
// （UnityInspectorPanel が組み合わせる）。
// 書いたらその場で保存する（Unity の Inspector と同じ。下の Unity の描画もその場で書く）
//
// Static と Prefab の行（Open・Select）は、Unity の描いた同じ部品を押す。
// 出てくるメニューは Unity のものがそのまま出る（作り直すと Unity と食い違う）。
// Overrides は自前の小窓を開く（Prefab から消した物を戻す。値の変更・Apply は小窓から Unity の窓を開く）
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
  // GameObject のアイコン（見出しの左上の絵）と、Transform の題の行のアイコン。絵は Unity が返す
  const withImage = elements.filter((e) => e.image && !e.style && !!e.imageData);
  const goIcon = withImage.find((e) => e.y < 40 && e.x < 40 && e.w >= 20);
  const transformTitle = elements.find((e) => e.style === "IN Title");
  const transformIcon = transformTitle
    ? withImage.find((e) => sameRow(e, transformTitle) && e.x < transformTitle.x + 40 && e.w <= 20)
    : undefined;
  return { staticDrop, staticToggle, staticLabel, overrides, prefabButtons, prefabField, prefabLabel, goIcon, transformIcon };
}

const TRANSFORM_OPEN_KEY = "unibridge.inspector.transformOpen";

/** Transform の折りたたみ（ほかのコンポーネントと同じく、端末に覚える） */
function useTransformOpen(): [boolean, () => void] {
  const [open, setOpen] = useState(true);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        if (localStorage.getItem(TRANSFORM_OPEN_KEY) === "0") setOpen(false);
      } catch {
        // 覚えていなければ開いたまま
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);
  const toggle = () =>
    setOpen((v) => {
      try {
        localStorage.setItem(TRANSFORM_OPEN_KEY, v ? "0" : "1");
      } catch {
        // 覚えられなくても切り替えは効く
      }
      return !v;
    });
  return [open, toggle];
}

/** Unity が返した小さな絵（アイコン）を、その大きさで置く */
function UnityIcon({ e, size }: { e: EditorWindowElement | undefined; size: number }) {
  if (!e?.imageData) return <span className={styles.inspectorHeadIconSlot} style={{ width: size, height: size }} aria-hidden />;
  return (
    <span
      className={styles.inspectorHeadIcon}
      style={{ width: size, height: size, backgroundImage: `url(${e.imageData})` }}
      aria-hidden
    />
  );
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
  const { busy, error, drafts, valueOf, apply: applyTo, draft, dropDraft } = useImmediateEdit(detail);

  const parts = findUnityParts(unity?.elements ?? []);
  const [transformOpen, toggleTransform] = useTransformOpen();
  const removedRows = useRemovedRowsUnder(detail.id);
  /** Overrides の小窓（開いたボタンの位置と、開いた対象。選び直したら閉じる） */
  const [overridesAt, setOverridesAt] = useState<{ rect: DOMRect; id: string } | null>(null);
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

  const apply = (edit: Omit<PropertyEdit, "expectedTypeId">, what: string) =>
    applyTo(edit, edit.componentIndex === -1 ? GAMEOBJECT_TYPE_ID : TRANSFORM_TYPE_ID, what);

  /** 位置・回転・拡大の1軸。打ち終えたら（Enter・外す）3軸まとめて書く */
  const axisInput = (p: PropertyEntry, axis: number, label: string) => {
    const parts = valueOf(p).split(",");
    const key = `${p.path}:${axis}`;
    const shown = drafts.get(key) ?? formatFloat(parts[axis] ?? "");
    const write = (n: number) => {
      const next = [...parts];
      next[axis] = String(n);
      apply({ componentIndex: 0, path: p.path, type: p.type, value: next.join(",") }, label);
    };
    const commit = () => {
      const raw = drafts.get(key);
      // 表示は丸めてあるので、丸めた値のままなら書き換えない
      if (raw === undefined || raw.trim() === parts[axis] || raw.trim() === formatFloat(parts[axis])) return;
      // 数式も受ける（`1+2`・`*2`）。読めなければ元に戻す
      const n = parseNumeric(raw, Number(parts[axis]));
      if (n === null) {
        dropDraft(key);
        return;
      }
      write(n);
    };
    return (
      <label key={key} className={styles.inspectorAxis}>
        <ScrubLabel
          className={styles.inspectorAxisLabel}
          value={Number(parts[axis])}
          disabled={busy || !p.editable}
          onScrub={(text) => draft(key, text)}
          onCommit={write}
        >
          {AXES[axis]}
        </ScrubLabel>
        <input
          className={styles.inspectorAxisInput}
          inputMode="decimal"
          value={shown}
          // 欄に入りきらない値（9.738016E-07 など）は指を置くと全部見える
          title={drafts.get(key) ?? parts[axis]}
          disabled={busy || !p.editable}
          onChange={(e) => draft(key, e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            stopEnterPropagation(e);
            if (e.key === "Enter" && !e.nativeEvent.isComposing) e.currentTarget.blur();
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
        <UnityIcon e={parts.goIcon} size={24} />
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
            if (e.key === "Enter" && !e.nativeEvent.isComposing) e.currentTarget.blur();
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
              data-overrides-anchor
              aria-expanded={overridesAt?.id === detail.id}
              onClick={(e) =>
                setOverridesAt(
                  overridesAt?.id === detail.id
                    ? null
                    : { rect: e.currentTarget.getBoundingClientRect(), id: detail.id },
                )
              }
            >
              {parts.overrides.text} <Icon name="chevronDown" size={12} />
            </button>
            {overridesAt?.id === detail.id && (
              <PrefabOverridesPopup
                name={detail.name}
                rows={removedRows}
                anchor={overridesAt.rect}
                onOpenUnity={canPressUnity ? () => pressUnity(parts.overrides) : undefined}
                onClose={() => setOverridesAt(null)}
              />
            )}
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
      <button
        type="button"
        className={styles.inspectorHeadSection}
        aria-expanded={transformOpen}
        onClick={toggleTransform}
      >
        <Icon name={transformOpen ? "chevronDown" : "chevronRight"} size={12} />
        <UnityIcon e={parts.transformIcon} size={16} />
        <span>{t("inspector_head.transform")}</span>
      </button>
      {transformOpen && (
        <>
          {vectorRow("m_LocalPosition", t("inspector_head.position"))}
          {vectorRow("m_LocalRotation", t("inspector_head.rotation"))}
          {vectorRow("m_LocalScale", t("inspector_head.scale"))}
        </>
      )}
      {error !== null && <ErrorNotice error={error} />}
    </div>
  );
}
