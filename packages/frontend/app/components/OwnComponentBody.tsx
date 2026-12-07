"use client";

import { richText } from "./NativeWindowView";
import { useRef, useState } from "react";
import type { EditorWindowElement, EditorWindowInputEvent } from "@unibridge/shared";
import type { ComponentDetail, InspectorResponse, PropertyEntry } from "@/lib/types";
import { stopEnterPropagation } from "@/lib/inspector";
import { OWN_MIRRORS, type OwnMirror } from "@/lib/own-components";
import { ErrorNotice } from "./ErrorNotice";
import { Icon } from "./Icon";
import { isNoneObject, setLastPressedColor, type UnityBand } from "./NativeWindowView";
import { useImmediateEdit } from "./useImmediateEdit";
import { formatFloat, parseNumeric } from "@/lib/numeric-input";
import { ScrubLabel } from "./ScrubLabel";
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
/** vector はベクトルの行（Bounds の Center など）。ラベル列を狭くして X・Y・Z の欄に幅を回す */
/** `scrub` があれば、ラベルを左右にドラッグして値を変えられる（数の欄） */
type RowScrub = { value: number; integer: boolean; disabled: boolean; onScrub: (text: string) => void; onCommit: (n: number) => void };
function Row({ label, indent = 0, vector = false, scrub, children }: { label: string; indent?: number; vector?: boolean; scrub?: RowScrub; children: React.ReactNode }) {
  return (
    <div className={vector ? `${styles.ownFieldRow} ${styles.ownFieldRowVector}` : styles.ownFieldRow}>
      {scrub ? (
        <ScrubLabel
          className={styles.ownFieldLabel}
          title={label}
          value={scrub.value}
          integer={scrub.integer}
          disabled={scrub.disabled}
          onScrub={scrub.onScrub}
          onCommit={scrub.onCommit}
        >
          <span style={indent ? { paddingLeft: indent * 1.25 } : undefined}>{label}</span>
        </ScrubLabel>
      ) : (
      <span className={styles.ownFieldLabel} title={label} style={indent ? { paddingLeft: indent * 1.25 } : undefined}>
        {label}
      </span>
      )}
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

  /** 今の数（キーが `path:軸` ならその軸）。`*2` のような式の基準 */
  const currentNumber = (p: PropertyEntry, key: string): number => {
    const axis = key.startsWith(`${p.path}:`) ? Number(key.slice(p.path.length + 1)) : -1;
    const cur = valueOf(p);
    return Number(axis >= 0 ? cur.split(",")[axis] : cur);
  };

  /** 打った値を確かめて書く（数でなければ戻す） */
  const commitText = (p: PropertyEntry, key: string, label: string, numeric: boolean, build: (raw: string) => string) => {
    const raw = drafts.get(key);
    if (raw === undefined) return;
    // 表示は丸めてあるので、丸めた値のままなら書き換えない
    if (numeric && raw.trim() === formatFloat(String(currentNumber(p, key)))) return dropDraft(key);
    // 数式も受ける（`1+2`・`*2`。演算子から始めたら今の値に対する計算）
    const parsed = numeric ? parseNumeric(raw, currentNumber(p, key)) : null;
    if (numeric && parsed === null) {
      dropDraft(key);
      return;
    }
    const value = build(numeric ? String(parsed) : raw);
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
      value={drafts.get(key) ?? (numeric ? formatFloat(shown) : shown)}
      disabled={busy || !p.editable}
      aria-label={label}
      onChange={(e) => draft(key, e.target.value)}
      onBlur={() => commitText(p, key, label, numeric, build)}
      onKeyDown={(e) => {
        stopEnterPropagation(e);
        if (e.key === "Enter" && !e.nativeEvent.isComposing) e.currentTarget.blur();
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
              <ScrubLabel
                className={styles.inspectorAxisLabel}
                value={Number(parts[i])}
                disabled={busy || !p.editable}
                onScrub={(text) => draft(`${p.path}:${i}`, text)}
                onCommit={(n) => {
                  const next = [...parts];
                  next[i] = String(n);
                  write(p, next.join(","), `${label} ${axis}`);
                }}
              >
                {axis}
              </ScrubLabel>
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
          step={p.type === "Integer" ? 1 : "any"}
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

  /** 数の 1 欄（Integer・Float）のラベルをドラッグできるようにする設定。数の欄でなければ undefined */
  const scrubOf = (p: PropertyEntry, label: string): RowScrub | undefined => {
    if (p.type !== "Integer" && p.type !== "Float") return undefined;
    return {
      value: Number(valueOf(p)),
      integer: p.type === "Integer",
      disabled: busy || !p.editable,
      onScrub: (text) => draft(p.path, text),
      onCommit: (n) => write(p, p.type === "Integer" ? String(Math.trunc(n)) : String(n), label),
    };
  };

  return { busy, error, input, scrubOf };
}

/** 既定の並び（GenericInspector と同じ: 上から順に、ラベルと欄） */
function DefaultDrawer(props: OwnDrawerProps) {
  const { busy, error, input, scrubOf } = useOwnInputs(props);
  const rows = props.component.properties.filter((p) => p.path !== "m_Enabled" && !p.depth);
  return (
    <div className={styles.ownComponentBody} aria-busy={busy}>
      {rows.map((p) => (
        <Row key={p.path} label={p.name} vector={/^Vector/.test(p.type)} scrub={scrubOf(p, p.name)}>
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
const isLabelLike = (e: EditorWindowElement) => e.via === "prefix" || /^(uie-)?\w*label$/i.test(e.style);
const isObjectField = (e: EditorWindowElement) => /objectfield/i.test(e.style) && !/button/i.test(e.style);
const isPopup = (e: EditorWindowElement) => /popup|pulldown|dropdown/i.test(e.style);
const isSliderTrack = (e: EditorWindowElement) => /^horizontalslider$/i.test(e.style);
/** 打ち込める欄（IMGUI の textfield、UI Toolkit の文字・数の欄） */
const isTextField = (e: EditorWindowElement) => /textfield|numberfield|floatfield|integerfield/i.test(e.style);

/**
 * Unity のスライダーを映したもの（値の場所が分からない、または範囲が分からないスライダー。
 * ブレンドシェイプなど）。なぞった位置を Unity の溝の上の点に置き換えて送る。
 * なぞっている間も送り（Scene の姿が付いてくる）、離して確定する。Ctrl+Z の1回で戻る
 */
function MirrorSlider({ band, track, label, disabled }: { band: UnityBand; track: EditorWindowElement; label: string; disabled: boolean }) {
  const thumb = band.elements.find(
    (t) => /sliderthumb$/i.test(t.style) && t.x >= track.x - 1 && t.x + t.w <= track.x + track.w + 1 && Math.abs(t.y + t.h / 2 - (track.y + track.h / 2)) < 6,
  );
  const thumbW = thumb?.w ?? 10;
  const span = Math.max(1, track.w - thumbW);
  const y = track.y + track.h / 2;
  /** 0〜1 → Unity の溝の上の点 */
  const pointAt = (f: number) => ({ x: track.x + thumbW / 2 + Math.min(1, Math.max(0, f)) * span, y });
  const thumbF = thumb ? (thumb.x - track.x) / span : null;
  const [dragF, setDragF] = useState<number | null>(null);
  // 撮り直してつまみが動いたら、指に付けていた位置は捨てる
  const [shownThumb, setShownThumb] = useState(thumb?.x);
  if (shownThumb !== thumb?.x) {
    setShownThumb(thumb?.x);
    setDragF(null);
  }
  const start = useRef<{ x: number; y: number } | null>(null);
  const live = useRef<{ key: string; at: { x: number; y: number } | null; next: { x: number; y: number } | null; flight: Promise<void> | null } | null>(null);
  const pump = () => {
    const l = live.current;
    if (!l || l.flight || !l.next || !band.liveDrag || !start.current) return;
    const from = l.at ?? start.current;
    const to = l.next;
    l.next = null;
    l.flight = band
      .liveDrag(
        [
          { type: "MouseDown", ...from, clickCount: 1 },
          { type: "MouseDrag", ...to },
          { type: "MouseUp", ...to, clickCount: 1 },
        ],
        l.key,
      )
      .then((ok) => {
        if (ok) l.at = to;
        l.flight = null;
        pump();
      });
  };
  const fOf = (ev: React.PointerEvent<HTMLElement>) => {
    const r = ev.currentTarget.getBoundingClientRect();
    return (ev.clientX - r.left) / Math.max(1, r.width);
  };
  const shownF = dragF ?? thumbF;
  return (
    <span
      className={styles.ownMirrorSlider}
      role="slider"
      aria-label={label}
      aria-disabled={disabled}
      aria-valuenow={shownF === null ? undefined : Math.round(shownF * 100)}
      onPointerDown={(ev) => {
        if (disabled) return;
        ev.currentTarget.setPointerCapture(ev.pointerId);
        // つまみが今ある点からなぞり始める（溝を押した点へ飛ばすのは Unity と同じ）
        start.current = thumb ? { x: thumb.x + thumbW / 2, y } : pointAt(fOf(ev));
        live.current = band.liveDrag
          ? { key: `drag-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`, at: null, next: null, flight: null }
          : null;
        const f = fOf(ev);
        setDragF(f);
        if (live.current) {
          live.current.next = pointAt(f);
          pump();
        }
      }}
      onPointerMove={(ev) => {
        if (!start.current) return;
        const f = Math.min(1, Math.max(0, fOf(ev)));
        setDragF(f);
        const l = live.current;
        const p = pointAt(f);
        if (l && Math.abs(p.x - (l.next ?? l.at ?? start.current).x) >= 1) {
          l.next = p;
          pump();
        }
      }}
      onPointerUp={async (ev) => {
        const s = start.current;
        const l = live.current;
        if (!s) return;
        const end = pointAt(fOf(ev));
        if (l) {
          l.next = null;
          await l.flight;
        }
        start.current = null;
        live.current = null;
        const from = l?.at ?? s;
        const events: EditorWindowInputEvent[] = [
          { type: "MouseDown", ...from, clickCount: 1 },
          ...[0.33, 0.66, 1].map((r) => ({ type: "MouseDrag" as const, x: from.x + (end.x - from.x) * r, y })),
          { type: "MouseUp", ...end, clickCount: 1 },
        ];
        band.send(events, undefined, l?.at ? { undoMergeKey: l.key } : undefined);
      }}
      onPointerCancel={() => {
        start.current = null;
        live.current = null;
        setDragF(null);
      }}
    >
      <span className={styles.nativeSliderTrack} />
      {shownF !== null && (
        <span className={styles.ownMirrorSliderThumb} style={{ left: `${Math.min(1, Math.max(0, shownF)) * 100}%` }} />
      )}
    </span>
  );
}

/** Unity の文字・数の欄を映したもの。打って確定（Enter・外す）すると Unity の欄に打ち込む */
function MirrorText({ band, e, label, disabled, numeric }: { band: UnityBand; e: EditorWindowElement; label: string; disabled: boolean; numeric: boolean }) {
  const [draft, setDraft] = useState<string | null>(null);
  const [shownFor, setShownFor] = useState(e.text);
  if (shownFor !== e.text) {
    setShownFor(e.text);
    setDraft(null);
  }
  const commit = () => {
    if (draft === null || draft === e.text || (numeric && draft === formatFloat(e.text))) return setDraft(null);
    if (numeric) {
      const n = parseNumeric(draft, Number(e.text));
      if (n === null) return setDraft(null);
      return band.type(e, String(n));
    }
    band.type(e, draft);
  };
  return (
    <input
      className={styles.inspectorEditInput}
      inputMode={numeric ? "decimal" : undefined}
      value={draft ?? (numeric ? formatFloat(e.text) : e.text)}
      disabled={disabled}
      aria-label={label}
      onChange={(ev) => setDraft(ev.target.value)}
      onBlur={commit}
      onKeyDown={(ev) => {
        stopEnterPropagation(ev);
        if (ev.key === "Enter" && !ev.nativeEvent.isComposing) ev.currentTarget.blur();
      }}
    />
  );
}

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
    const sorted = [...component.properties].sort((a, b) => (a.depth ?? 0) - (b.depth ?? 0));
    const exact = sorted.find((p) => p.name === label);
    if (exact) return exact;
    // ★行のラベルが表示名の後ろ半分だけのもの（Wind Zone の「Main」は値の表示名が「Wind Main」）。表に書いて
    //   いない型でも引けるよう、表示名の終わりが行のラベルと一致する値がちょうど1つなら、それとみなす。
    //   引けないと Unity の数の欄に打つことになり、小数点のあとが落ちた（2026-11-03）
    const tail = ` ${label.toLowerCase()}`;
    const cands = sorted.filter((p) => p.name.toLowerCase().endsWith(tail));
    return cands.length === 1 ? cands[0] : undefined;
  };

  /** 物を入れる欄。押す・◉・落とすは隠した Unity の欄へ。compact は表のマス目の中（× を出すと名前が「B…」しか
   *  残らなかった。外すのは ◉ で開く Unity の選び窓の None から） */
  const refField = (e: EditorWindowElement, text: string, compact = false) => {
    // UI Toolkit の欄（MeshFilter）は ◉ が部品として拾えないので、行の右端を ◉ とみなす
    const pickerOf = isObjectField(e) ? e : { ...e, w: Math.max(e.w, right - e.x) };
    return (
      <span className={styles.ownRefField} data-unity-drop={`${e.x + e.w / 2},${e.y + e.h / 2}`}>
        <button type="button" className={styles.ownRefMain} disabled={!can} title={text} onClick={() => band.press(e)}>
          {text}
        </button>
        {!compact && !isNoneObject(text) && !e.disabled && (
          <button
            type="button"
            className={styles.ownRefClear}
            disabled={!can}
            aria-label={t("native.object_clear")}
            title={t("native.object_clear")}
            onClick={() => band.press(e, "clear")}
          >
            <Icon name="close" size={11} />
          </button>
        )}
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
  const mirrorControl = (e: EditorWindowElement, row: EditorWindowElement[], label = "", compact = false) => {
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
    if (isObjectField(e) || e.style === "uie-label") return refField(e, e.text, compact);
    // ★絵だけのボタン（Edit Bounds・Edit Collider の道具）は文字が無い。そのまま出すと何のボタンか
    //   分からない空の四角になったので、下の「文字の無い部品」に回して名前を付ける
    if (/button/i.test(e.style) && e.text)
      return (
        <button type="button" className={styles.inspectorMinorButton} disabled={!can} onClick={() => band.press(e)}>
          {e.text}
        </button>
      );
    if (isTextField(e))
      return <MirrorText band={band} e={e} label={label} disabled={!can} numeric={e.text !== "" && Number.isFinite(Number(e.text))} />;
    // 文字の無い部品（Collider の Edit Collider のような絵だけのボタン）は、行のラベルを付けたボタンにする
    if (!e.text)
      return (
        <button
          type="button"
          className={styles.inspectorMinorButton}
          disabled={!can}
          title={e.tooltip || undefined}
          onClick={() => band.press(e)}
        >
          {e.image && <Icon name="edit" size={12} />}
          {label || e.tooltip || (e.image ? "" : "…")}
        </button>
      );
    // そのほか: 今の値を見せるだけ（押すと Unity の部品を押す）
    return (
      <button type="button" className={styles.ownMirrorText} disabled={!can} onClick={() => band.press(e)}>
        {row.length > 0 ? e.text : ""}
      </button>
    );
  };

  /**
   * 値の型が Unity の部品と合うか。★合わないのに自前の欄で出すと、Unity ではプルダウン
   * （Camera の Target Eye）なのに整数の欄（3）で出た。合わなければ Unity の部品を映す
   */
  const fits = (p: PropertyEntry, e: EditorWindowElement | undefined): boolean => {
    if (!e) return true;
    if (isPopup(e)) return p.type === "Enum";
    if (/toggle/i.test(e.style)) return p.type === "Boolean";
    if (isTextField(e)) return p.type !== "Enum" && p.type !== "Boolean";
    return true;
  };
  /** 組の行の1つの欄。表（`alias` の「行のラベル 小さなラベル」）で値の場所が分かれば自前の欄で書く */
  const pairControl = (e: EditorWindowElement, name: string, row: EditorWindowElement[]) => {
    const path = mirror.alias?.[name];
    const p = path ? component.properties.find((q) => q.path === path) : undefined;
    if (p && OWN_TYPES.has(p.type) && fits(p, e)) return input(p, name);
    return mirrorControl(e, row, name);
  };
  /** ベクトルの値（軸のラベルが X・Y・Z などと一致するもの）を名前で引く */
  const vectorProp = (name: string, axes: string[]): PropertyEntry | undefined => {
    if (!name) return undefined;
    const p = propOf(name);
    const want = p ? AXES[p.type] : undefined;
    return want && want.length === axes.length && want.every((a, i) => a === axes[i]) && OWN_TYPES.has(p!.type) ? p : undefined;
  };
  const rows = rowsOf(band);
  const nodes = rows.map((row, n) => {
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
    // 行の頭の折り畳み（SkinnedMeshRenderer の BlendShapes、リストの Sources など。見出しの帯ではない形）。
    // 後ろに数の欄などが続けば右に並べる
    if (/^foldout$/i.test(row[0].style)) {
      const fold = row[0];
      const rest = row.slice(1);
      const head = (
        <button
          type="button"
          className={styles.ownSection}
          style={{ paddingLeft: Math.max(0, fold.x - 18) * 1.25 }}
          aria-expanded={fold.on}
          disabled={!can}
          onClick={() => band.press(fold)}
        >
          <Icon name={fold.on ? "chevronDown" : "chevronRight"} size={12} />
          <span>{fold.text}</span>
        </button>
      );
      if (rest.length === 0) return <div key={key}>{head}</div>;
      return (
        <div key={key} className={styles.ownFoldRow}>
          {head}
          <span className={styles.ownPairs}>
            {rest.map((e, i) => (
              <span key={i} className={/toggle/i.test(e.style) ? undefined : styles.ownPairValue}>
                {mirrorControl(e, row, fold.text)}
              </span>
            ))}
          </span>
        </div>
      );
    }
    const help = row.find((e) => e.style === "HelpBox");
    if (help)
      return (
        <p key={key} className={styles.ownHelpBox}>
          {richText(help.text)}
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
    // 文字だけが2つ以上並ぶ行は、スライダーの両端の説明（AudioSource の High／Low、2D／3D）。値の欄の下に両端へ寄せる
    // ★表の列見出し（MA Blendshape Sync の Mesh／Source blendshape／Target blendshape）は、ラベルの列から
    //   始まる。両端に寄せると字が重なったので、下の行の欄と同じ比で並べる
    if (row.length > 1 && row.every(isLabelLike) && row[0].x < 120)
      return (
        <div key={key} className={styles.ownTableRow} style={{ paddingLeft: Math.max(0, row[0].x - 18) * 1.25 }}>
          {row.map((e, i) => (
            <span key={i} className={styles.ownTableHead} style={{ flexGrow: e.w }} title={e.text}>
              {e.text}
            </span>
          ))}
        </div>
      );
    if (row.length > 1 && row.every(isLabelLike))
      return (
        <div key={key} className={styles.ownFieldRow}>
          <span className={styles.ownFieldLabel} />
          <span className={styles.ownCaptions}>
            {row.map((e, i) => (
              <span key={i}>{e.text}</span>
            ))}
          </span>
        </div>
      );
    // 行のラベルは左端のラベル（Bounds の Center のように、後ろに X・Y・Z の小さなラベルが続く行がある）。
    // ★X・Y・Z だけで始まる行（狭いときに次の行へ回したベクトル）は、行のラベルではなく組の頭
    const axisHead = /^[XYZW]$/.test(row[0].text) && isLabelLike(row[0]);
    const label = axisHead ? undefined : row.length > 1 && isLabelLike(row[0]) ? row[0] : row.find((e) => e.via === "prefix");
    const controls = row.filter((e) => e !== label);
    // 直前の行が小見出し（ラベルだけ）なら、その文字が次の行の X・Y・Z の値の名前
    const prev = rows[n - 1];
    const heading = prev && prev.length === 1 && isLabelLike(prev[0]) ? prev[0].text : "";
    if (axisHead) {
      // 上の小見出し（Center・Size など）がベクトルの値の名前なら、自前の欄で書く
      const p = vectorProp(heading, row.filter(isLabelLike).map((e) => e.text));
      if (p)
        return (
          <Row key={key} label="" vector>
            {input(p, heading)}
          </Row>
        );
      return (
        <Row key={key} label="">
          <span className={styles.ownPairs}>
            {row.map((e, i) =>
              isLabelLike(e) ? (
                <span key={i} className={styles.inspectorAxisLabel}>
                  {e.text}
                </span>
              ) : (
                <span key={i} className={/toggle/i.test(e.style) ? undefined : styles.ownPairValue}>
                  {mirrorControl(e, row, row[i - 1]?.text ?? "")}
                </span>
              ),
            )}
          </span>
        </Row>
      );
    }
    if (!label) {
      // ラベルだけの行は小見出し（Light の Realtime Shadows）
      if (controls.length === 1 && isLabelLike(controls[0]))
        return (
          <div key={key} className={styles.ownSubheading} style={{ paddingLeft: (controls[0].x - 18) * 1.25 }}>
            {controls[0].text}
          </div>
        );
      // 絵だけのボタンと、その名前（右の文字）が並ぶ行（Skinned Mesh Renderer の Edit Bounds、
      // Collider の Edit Collider）は、名前の付いた1つのボタンにする（Unity でも一組の道具）
      const bare = controls.find((e) => /button/i.test(e.style) && !e.text);
      const captions = controls.filter((e) => e !== bare && isLabelLike(e) && e.text);
      if (bare && captions.length > 0 && controls.length === captions.length + 1)
        return (
          <div key={key} className={styles.ownFieldRow}>
            <span>{mirrorControl(bare, row, captions.map((c) => c.text).join(" "))}</span>
          </div>
        );
      // ラベルの無い、欄が横に並ぶ行（表の1行。MA Blendshape Sync の 物・元・先）。中身の幅で並べると
      // 右へはみ出したので、Unity の欄の幅の比で分ける
      const cells = controls.filter((e) => !/toggle/i.test(e.style));
      if (cells.length > 1)
        return (
          <div key={key} className={styles.ownTableRow} style={{ paddingLeft: Math.max(0, controls[0].x - 18) * 1.25 }}>
            {controls.map((e, i) =>
              /toggle/i.test(e.style) ? (
                <span key={i} style={{ flex: "0 0 auto" }}>
                  {mirrorControl(e, row)}
                </span>
              ) : (
                <span key={i} className={styles.ownPairValue} style={{ flexGrow: e.w }}>
                  {mirrorControl(e, row, "", true)}
                </span>
              ),
            )}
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
    // ★値の側から始まるラベル（Clipping Planes の下の Far）は字下げではない。ラベルの欄に入れると
    //   字下げが欄の幅を超えて文字が見えなくなったので、値の側に小さなラベルとして出す
    const valueSide = label.x - 18 > 90;
    const indent = valueSide ? 0 : Math.max(0, label.x - 18);
    if (controls.length === 0)
      return (
        <div key={key} className={styles.ownSubheading} style={{ paddingLeft: indent * 1.25 }}>
          {label.text}
        </div>
      );
    // 小さなラベルと欄が組で並ぶ行（Clipping Planes の Near、Viewport Rect の X・Y、Center の X・Y・Z）。
    // 小さなラベルだけでは値の場所が決まらない（X はどこにもある）ので、どの欄も Unity の欄に打つ
    // ★UI Toolkit の物を入れる欄（MeshFilter）は値も uie-label なので、組とみなさない
    const isSubLabel = (e: EditorWindowElement) => isLabelLike(e) && e.style !== "uie-label";
    if (controls.some(isSubLabel) && controls.some((e) => !isSubLabel(e))) {
      // 行の名前がベクトルの値の名前で、小さなラベルがその軸（X・Y・Z）なら、自前の欄で書く。
      // ★Unity の数の欄に1文字ずつ打つと、値が変わった直後の文字が落ちる（0.25 が 0 になった）
      const vp = vectorProp(label.text, controls.filter(isSubLabel).map((e) => e.text));
      if (vp)
        return (
          <Row key={key} label={label.text} indent={indent} vector>
            {input(vp, label.text)}
          </Row>
        );
      // 値の名前が引けなくても、小さなラベルが X・Y・Z だけならベクトルの行として並べる（Bounds の Center）
      const axesOnly = controls.filter(isSubLabel).every((e) => /^[XYZW]$/.test(e.text));
      return (
        <Row key={key} label={label.text} indent={indent} vector={axesOnly}>
          <span className={styles.ownPairs}>
            {controls.map((e, i) =>
              isSubLabel(e) ? (
                <span key={i} className={styles.inspectorAxisLabel}>
                  {e.text}
                </span>
              ) : (
                <span key={i} className={/toggle/i.test(e.style) ? undefined : styles.ownPairValue}>
                  {pairControl(e, `${label.text} ${controls[i - 1]?.text ?? ""}`.trim(), row)}
                </span>
              ),
            )}
          </span>
        </Row>
      );
    }
    const p = propOf(label.text);
    const main = controls.find(isObjectField) ?? controls.find((e) => !/horizontalslider/i.test(e.style)) ?? controls[0];
    const track = controls.find(isSliderTrack);
    const range = p && track ? mirror.ranges?.[p.path] : undefined;
    let control: React.ReactNode;
    if (track && !range) {
      // 範囲の分からないスライダーは Unity の溝をなぞる。数の欄は分かれば自前、無ければ Unity の欄に打つ
      const field = controls.find(isTextField);
      control = (
        <span className={styles.ownSlider}>
          <MirrorSlider band={band} track={track} label={label.text} disabled={!can} />
          {p && OWN_TYPES.has(p.type) && (p.type === "Float" || p.type === "Integer")
            ? input(p, label.text)
            : field && <MirrorText band={band} e={field} label={label.text} disabled={!can} numeric />}
        </span>
      );
    } else if (p && OWN_TYPES.has(p.type) && fits(p, main)) {
      control = input(p, label.text, range);
    } else if (main && (p?.type === "ObjectReference" || isObjectField(main) || /ObjectFieldMiniThumb/i.test(main.style))) {
      control = refField(main, main.text || p?.value || "");
    } else if (main) {
      control = mirrorControl(main, row, label.text);
    } else {
      control = null;
    }
    if (valueSide)
      return (
        <Row key={key} label="">
          <span className={styles.ownPairs}>
            <span className={styles.inspectorAxisLabel}>{label.text}</span>
            <span className={styles.ownPairValue}>{control}</span>
          </span>
        </Row>
      );
    return (
      <Row key={key} label={label.text} indent={indent} vector={/^Vector/.test(p?.type ?? "") && control !== null && OWN_TYPES.has(p?.type ?? "")}>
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
