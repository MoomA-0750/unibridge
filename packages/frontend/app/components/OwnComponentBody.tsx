"use client";

import type { EditorWindowElement } from "@unibridge/shared";
import type { ComponentDetail, InspectorResponse, PropertyEntry } from "@/lib/types";
import { stopEnterPropagation } from "@/lib/inspector";
import { OWN_MIRRORS, type OwnMirror } from "@/lib/own-components";
import { ErrorNotice } from "./ErrorNotice";
import { Icon } from "./Icon";
import { setLastPressedColor, type UnityBand } from "./NativeWindowView";
import { useImmediateEdit } from "./useImmediateEdit";
import { useT } from "../context/LocaleContext";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// コンポーネントの中身を自前で描く（見出しの下。見出しは Unity の描画のまま）。
// どれを描くかは `lib/own-components.ts`。書いたらその場で保存する（Unity の Inspector と同じ）
// ---------------------------------------------------------------------------

export type OwnDrawerProps = {
  detail: InspectorResponse;
  index: number;
  component: ComponentDetail;
  /** 隠した Unity の描画の、この中身の範囲の部品（映して描く型で使う） */
  band?: UnityBand;
};

export function OwnComponentBody(props: OwnDrawerProps) {
  const mirror = OWN_MIRRORS[props.component.typeId ?? ""];
  if (mirror && props.band) return <MirrorDrawer {...props} band={props.band} mirror={mirror} />;
  return <DefaultDrawer {...props} />;
}

const AXES: Record<string, string[]> = {
  Vector2: ["X", "Y"],
  Vector3: ["X", "Y", "Z"],
  Vector4: ["X", "Y", "Z", "W"],
  Color: ["R", "G", "B", "A"],
};

/** 自前の欄で書ける値の型 */
const OWN_TYPES = new Set(["Boolean", "Integer", "Float", "String", "Enum", "Vector2", "Vector3", "Vector4"]);

/** 1行（ラベルと欄）。`indent` は字下げ（点） */
function Row({ label, indent = 0, children }: { label: string; indent?: number; children: React.ReactNode }) {
  return (
    <div className={styles.ownFieldRow}>
      <span className={styles.ownFieldLabel} title={label} style={indent ? { paddingLeft: indent * 1.25 } : undefined}>
        {label}
      </span>
      <span className={styles.ownFieldValue}>{children}</span>
    </div>
  );
}

/**
 * 値を書く欄を作る道具。打ちかけは手元に持ち、確定（Enter・外す・スライダーを離す）で書く
 */
function useOwnInputs({ detail, index, component }: OwnDrawerProps) {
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

  const textInput = (
    p: PropertyEntry,
    key: string,
    label: string,
    numeric: boolean,
    shown: string,
    build: (raw: string) => string,
    className: string,
  ) => (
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

  /** 値の欄（ラベル抜き）。`range` があればスライダーと数の欄 */
  const input = (p: PropertyEntry, label: string, range?: [number, number]): React.ReactNode => {
    const current = valueOf(p);
    if (p.type === "Boolean") {
      return (
        <input
          type="checkbox"
          className={styles.inspectorHeadCheck}
          checked={current === "True"}
          disabled={busy || !p.editable}
          aria-label={label}
          onChange={(e) => write(p, e.target.checked ? "True" : "False", label)}
        />
      );
    }
    if (p.type === "Enum") {
      return (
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
    }
    if (AXES[p.type]) {
      const parts = current.split(",");
      return (
        <span className={styles.inspectorAxisRow}>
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
    }
    const numeric = p.type === "Integer" || p.type === "Float";
    const build = (raw: string) => (p.type === "Integer" ? String(Math.trunc(Number(raw))) : raw);
    const box = textInput(p, p.path, label, numeric, current, build, styles.inspectorEditInput);
    if (!range || !numeric) return box;
    // スライダー: 引いている間は打ちかけ、離したら書く（Unity と同じく数の欄も並べる）
    const shown = drafts.get(p.path) ?? current;
    return (
      <span className={styles.ownSlider}>
        <input
          type="range"
          min={range[0]}
          max={range[1]}
          step={p.type === "Integer" ? 1 : (range[1] - range[0]) / 1000}
          value={Number(shown) || 0}
          disabled={busy || !p.editable}
          aria-label={label}
          onChange={(e) => draft(p.path, e.target.value)}
          onPointerUp={() => commitText(p, p.path, label, true, build)}
          onKeyUp={() => commitText(p, p.path, label, true, build)}
        />
        {box}
      </span>
    );
  };

  return { busy, error, input };
}

/** 既定の並び（GenericInspector と同じ: 上から順に、ラベルと欄） */
function DefaultDrawer(props: OwnDrawerProps) {
  const { busy, error, input } = useOwnInputs(props);
  const rows = props.component.properties.filter((p) => p.path !== "m_Enabled" && !p.depth);
  return (
    <div className={styles.ownComponentBody} aria-busy={busy}>
      {rows.map((p) => (
        <Row key={p.path} label={p.name}>
          {input(p, p.name)}
        </Row>
      ))}
      {error !== null && <ErrorNotice error={error} />}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Unity の行を映して描く
// ---------------------------------------------------------------------------

/** 行を読むときに見ない部品（欄の飾り・つまみ・背景） */
const DECORATION =
  /^(ObjectFieldButton|HorizontalSliderThumbExtent|horizontalsliderthumb|ColorSwatch|uie-image|RL Empty Header|RL Header|RL Background|RL Element|RL DragHandle|RL Footer)$/i;
const isLabelLike = (e: EditorWindowElement) => e.via === "prefix" || /^(ControlLabel|uie-label|label)$/i.test(e.style);
const isObjectField = (e: EditorWindowElement) => /objectfield/i.test(e.style) && !/button/i.test(e.style);
const isPopup = (e: EditorWindowElement) => /popup|pulldown|dropdown/i.test(e.style);

/** Unity の行（縦の位置が近い部品のまとまり）。背景の大きな枠は除く（情報の枠は残す） */
function rowsOf(band: UnityBand): EditorWindowElement[][] {
  const els = band.elements
    .filter((e) => e.style && !DECORATION.test(e.style) && (e.h <= 30 || e.style === "HelpBox"))
    .sort((a, b) => a.y - b.y || a.x - b.x);
  const rows: EditorWindowElement[][] = [];
  for (const e of els) {
    const last = rows[rows.length - 1];
    if (last && Math.abs(last[0].y - e.y) < 6) last.push(e);
    else rows.push([e]);
  }
  return rows.map((r) => r.sort((a, b) => a.x - b.x));
}

function MirrorDrawer(props: OwnDrawerProps & { band: UnityBand; mirror: OwnMirror }) {
  const t = useT();
  const { band, mirror, component } = props;
  const { busy, error, input } = useOwnInputs(props);
  const can = band.canPress && !busy;
  const right = Math.max(0, ...band.elements.map((e) => e.x + e.w));

  /** 行のラベルから値を引く（同じ表示名なら上の階層を先に） */
  const propOf = (label: string): PropertyEntry | undefined => {
    const path = mirror.alias?.[label];
    if (path) return component.properties.find((p) => p.path === path);
    return [...component.properties].sort((a, b) => (a.depth ?? 0) - (b.depth ?? 0)).find((p) => p.name === label);
  };

  /** 物を入れる欄。押す・◉・落とすは隠した Unity の欄へ */
  const refField = (e: EditorWindowElement, text: string) => {
    // UI Toolkit の欄（MeshFilter）は ◉ が部品として拾えないので、行の右端を ◉ とみなす
    const pickerOf = isObjectField(e) ? e : { ...e, w: Math.max(e.w, right - e.x) };
    return (
      <span className={styles.ownRefField} data-unity-drop={`${e.x + e.w / 2},${e.y + e.h / 2}`}>
        <button type="button" className={styles.ownRefMain} disabled={!can} title={text} onClick={() => band.press(e)}>
          {text}
        </button>
        <button
          type="button"
          className={styles.ownRefPicker}
          disabled={!can}
          aria-label={t("native.object_picker")}
          title={t("native.object_picker")}
          onClick={() => band.press(pickerOf, "picker")}
        >
          <Icon name="target" size={12} />
        </button>
      </span>
    );
  };

  /** 値の分からない部品は、Unity の部品の状態を映して、押すと Unity の部品を押す */
  const mirrorControl = (e: EditorWindowElement, row: EditorWindowElement[]) => {
    if (/toggle/i.test(e.style))
      return (
        <input
          type="checkbox"
          className={styles.inspectorHeadCheck}
          checked={e.on}
          disabled={!can}
          onChange={() => band.press(e)}
        />
      );
    if (isPopup(e))
      return (
        <button type="button" className={styles.ownMirrorPopup} disabled={!can} onClick={() => band.press(e)}>
          <span>{e.text}</span>
          <Icon name="chevronDown" size={12} />
        </button>
      );
    if (/colorfield/i.test(e.style)) {
      const swatch = band.elements.find((x) => x.style === "ColorSwatch" && Math.abs(x.y - e.y) < 4)?.swatch;
      return (
        <button
          type="button"
          className={styles.ownColorButton}
          disabled={!can}
          style={{ ["--swatch" as string]: swatch || "transparent" }}
          onClick={() => {
            setLastPressedColor(swatch ?? null);
            band.press(e);
          }}
        />
      );
    }
    if (isObjectField(e) || e.style === "uie-label") return refField(e, e.text);
    if (/button/i.test(e.style))
      return (
        <button type="button" className={styles.inspectorMinorButton} disabled={!can} onClick={() => band.press(e)}>
          {e.text}
        </button>
      );
    // 文字の欄など: 今の値を見せるだけ（押すと Unity の欄に入る）
    return (
      <button type="button" className={styles.ownMirrorText} disabled={!can} onClick={() => band.press(e)}>
        {row.length > 0 ? e.text : ""}
      </button>
    );
  };

  const nodes = rowsOf(band).map((row, n) => {
    const key = `${n}-${row[0].y}`;
    const header = row.find((e) => e.style === "FoldoutHeader");
    if (header) {
      // 折り畳みの見出し（Materials・Lighting など）。開け閉めは Unity の見出しを押す（Unity が覚える）
      const count = row.find((e) => e !== header && /textfield/i.test(e.style));
      return (
        <button
          key={key}
          type="button"
          className={styles.ownSection}
          aria-expanded={header.on}
          disabled={!can}
          onClick={() => band.press(header)}
        >
          <Icon name={header.on ? "chevronDown" : "chevronRight"} size={12} />
          <span>{header.text}</span>
          {count && <span className={styles.ownSectionCount}>{count.text}</span>}
        </button>
      );
    }
    const help = row.find((e) => e.style === "HelpBox");
    if (help)
      return (
        <p key={key} className={styles.ownHelpBox}>
          {help.text}
        </p>
      );
    // 並べ替えのリストの下の帯（＋・−）。Unity と同じく右に寄せる
    if (row.every((e) => e.style === "RL FooterButton"))
      return (
        <div key={key} className={styles.ownListFooter}>
          {row.map((e, i) => (
            <button key={i} type="button" className={styles.inspectorMinorButton} disabled={!can} onClick={() => band.press(e)}>
              {i === 0 ? "＋" : "−"}
            </button>
          ))}
        </div>
      );
    const label = row.find((e) => e.via === "prefix") ?? (row.length > 1 && isLabelLike(row[0]) ? row[0] : undefined);
    const controls = row.filter((e) => e !== label);
    if (!label) {
      // ラベルだけの行は小見出し（Light の Realtime Shadows）
      if (controls.length === 1 && isLabelLike(controls[0]))
        return (
          <div key={key} className={styles.ownSubheading} style={{ paddingLeft: (controls[0].x - 18) * 1.25 }}>
            {controls[0].text}
          </div>
        );
      return (
        <div key={key} className={styles.ownFieldRow}>
          {controls.map((e, i) => (
            <span key={i}>{mirrorControl(e, row)}</span>
          ))}
        </div>
      );
    }
    const indent = Math.max(0, label.x - 18);
    const p = propOf(label.text);
    const main = controls.find(isObjectField) ?? controls.find((e) => !/horizontalslider/i.test(e.style)) ?? controls[0];
    let control: React.ReactNode;
    if (p && OWN_TYPES.has(p.type)) {
      const slider = controls.some((e) => /horizontalslider/i.test(e.style));
      control = input(p, label.text, slider ? mirror.ranges?.[p.path] : undefined);
    } else if (main && (p?.type === "ObjectReference" || isObjectField(main) || /ObjectFieldMiniThumb/i.test(main.style))) {
      control = refField(main, main.text || p?.value || "");
    } else if (main) {
      control = mirrorControl(main, row);
    } else {
      control = null;
    }
    return (
      <Row key={key} label={label.text} indent={indent}>
        {control}
      </Row>
    );
  });

  return (
    <div className={styles.ownComponentBody} aria-busy={busy}>
      {nodes}
      {error !== null && <ErrorNotice error={error} />}
    </div>
  );
}
