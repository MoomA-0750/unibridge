"use client";

import { useEffect, useRef, useState } from "react";
import type {
  EditorWindowElement,
  EditorWindowInputAnchor,
  EditorWindowInputEvent,
  EditorWindowShot,
} from "@unibridge/shared";
import styles from "../ui.module.css";
import { useAssetDropTarget } from "@/lib/asset-drag";
import { Icon } from "./Icon";
import { useT } from "../context/LocaleContext";

// ---------------------------------------------------------------------------
// ツールの窓を、撮った絵ではなく**本物の部品**で描き直す
//
// Unity 側が撮影と同じ描き直しの間に拾った要素（GUIStyle の描画と UI Toolkit の
// 部品）を、窓と同じ位置に並べる。文字はブラウザの文字で、テキスト欄はブラウザの
// 入力欄で打てる（スマホのキーボードが出る）。押した結果は、絵をクリックしたときと
// 同じ入力（その位置への MouseDown/MouseUp、文字）で返す。
//
// 種類はスタイル名から決める。名前はツールごとに増えるので、ここは「よくある名前」
// で振り分け、当てはまらないものは文字だけ出す。
// アイコン（文字の無い画像）は、撮った絵から切り抜いて埋める。
// ---------------------------------------------------------------------------

type Kind =
  | "input"
  | "toggle"
  | "radio"
  | "foldout"
  | "button"
  | "popup"
  | "object"
  | "label"
  | "icon"
  | "region";

function kindOf(e: EditorWindowElement): Kind | null {
  const s = e.style.toLowerCase();
  if (e.via === "text" || /textfield|textarea|searchfield|numberfield/.test(s)) return "input";
  if (s === "uie-toggle" || /^toggle|toggle$/.test(s)) return "toggle";
  if (/^radio/.test(s)) return "radio";
  // 文字も絵も無い操作部品（スライダー・スクロールバー）。絵を切り抜いて置き、
  // 押した点そのものを送る（中心を押すと値が飛ぶ）
  if (/slider|scrollbar/.test(s) && !/thumb|button/.test(s)) return "region";
  if (/foldout/.test(s)) return "foldout";
  if (/popup|dropdown/.test(s)) return "popup";
  if (/objectfield$/.test(s)) return "object";
  if (/button|^tab|^toolbar$/.test(s) && e.text) return "button";
  if (e.text) return "label";
  if (e.image) return "icon";
  return null;
}

/** 物を入れる欄の右端の ◉（選択窓を開く）の幅 */
const OBJECT_PICKER_W = 19;

/** 物を入れる欄の ◉ を押す（選択窓が開く） */
function clickPicker(e: EditorWindowElement): EditorWindowInputEvent[] {
  const at = { x: e.x + e.w - 9, y: e.y + e.h / 2 };
  return [
    { type: "MouseDown", ...at, clickCount: 1 },
    { type: "MouseUp", ...at, clickCount: 1 },
  ];
}

/** 要素の中心（押す位置） */
function centerOf(e: EditorWindowElement) {
  // ★見出し（Foldout）は、Unity の既定では**左端の矢印**を押したときだけ開く（文字を押しても
  //   開かない）。真ん中を押していたので、VRC Avatar Descriptor の見出しが開かなかった
  if (/foldout/i.test(e.style) && e.w > 20) return { x: e.x + 7, y: e.y + e.h / 2 };
  // ★物を入れる欄（ObjectField）は、右端の ◉ を除いた所の真ん中（押すとその物を指し示す。Unity と同じ）
  if (/objectfield$/i.test(e.style) && e.w > 30) return { x: e.x + (e.w - OBJECT_PICKER_W) / 2, y: e.y + e.h / 2 };
  return { x: e.x + e.w / 2, y: e.y + e.h / 2 };
}

/** 押そうとした部品の目印。撮ったあとで配置が動いていたら Unity 側が点をずらす */
export function anchorOf(e: EditorWindowElement): EditorWindowInputAnchor {
  return { style: e.style, text: e.text, x: e.x, y: e.y, w: e.w, h: e.h };
}

export function click(e: EditorWindowElement): EditorWindowInputEvent[] {
  const at = centerOf(e);
  return [
    { type: "MouseDown", ...at, clickCount: 1 },
    { type: "MouseUp", ...at, clickCount: 1 },
  ];
}

/**
 * テキスト欄に値を入れる。IMGUI のテキスト欄は**クリックすると中身が全選択される**ので、
 * 押してから文字を打つと置き換わる（F34-4）。最後に Return で確定する
 */
function typeInto(e: EditorWindowElement, value: string): EditorWindowInputEvent[] {
  const at = centerOf(e);
  return [
    ...click(e),
    // クリックで全選択されるのは、欄がまだフォーカスを持っていないときだけ。
    // 直前に同じ欄を編集していると後ろに足されるので、明示的に全選択する
    { type: "SelectAll", ...at },
    ...[...value].map((c) => ({ type: "KeyDown" as const, ...at, character: c })),
    { type: "KeyDown", ...at, key: "Return" },
    // ★本物の Enter は「キー Return」と「文字 '\n'」の2つのイベントになる。確定してから反映する
    //   文字欄（DelayedTextField。Inspector の名前など）は文字の方で確定するので、両方送る
    //   （キーだけだと、打った文字が見えるだけで確定しなかった）
    { type: "KeyDown", ...at, character: "\n" },
    { type: "KeyUp", ...at, key: "Return" },
  ];
}

/**
 * 絵を切り抜いて置き、押した点・なぞった跡をそのまま送る。スライダー用。
 * offsetX/Y は拡大縮小前の要素の座標なので、窓の点にそのまま足せる
 */
function Region({
  element,
  shot,
  canPress,
  onPress,
  box,
}: {
  element: EditorWindowElement;
  shot: EditorWindowShot;
  canPress: boolean;
  onPress: (events: EditorWindowInputEvent[], anchor?: EditorWindowInputAnchor) => void;
  box: React.CSSProperties;
}) {
  const start = useRef<{ x: number; y: number } | null>(null);
  const meta = shot.meta!;
  const at = (ev: React.PointerEvent) => ({
    x: element.x + ev.nativeEvent.offsetX,
    y: element.y + ev.nativeEvent.offsetY,
  });
  return (
    <span
      aria-hidden
      className={styles.nativeEl}
      style={{
        ...box,
        ...(meta.isVirtual
          ? // 仮の窓には撮った絵が無い。スライダーの溝だけを描く（押した点はそのまま送る）
            { borderTop: "2px solid var(--border-strong)", marginTop: 0, backgroundClip: "content-box" }
          : {
              backgroundImage: `url(${shot.url})`,
              backgroundPosition: `${-element.x}px ${-element.y}px`,
              backgroundSize: `${meta.width}px ${meta.height}px`,
            }),
        cursor: canPress ? "pointer" : "default",
        touchAction: "none",
      }}
      onPointerDown={(ev) => {
        if (!canPress) return;
        ev.currentTarget.setPointerCapture(ev.pointerId);
        start.current = at(ev);
      }}
      onPointerUp={(ev) => {
        const s = start.current;
        start.current = null;
        if (!s || !canPress) return;
        const end = at(ev);
        const moved = Math.hypot(end.x - s.x, end.y - s.y) > 2;
        onPress([
          { type: "MouseDown", ...s, clickCount: 1 },
          ...(moved
            ? [0.33, 0.66, 1].map((r) => ({
                type: "MouseDrag" as const,
                x: s.x + (end.x - s.x) * r,
                y: s.y + (end.y - s.y) * r,
              }))
            : []),
          { type: "MouseUp", ...end, clickCount: 1 },
        ]);
      }}
    />
  );
}

/**
 * 絵の置き方。Unity がテクスチャから作った画像があればそれを、無ければ撮った絵から
 * 同じ場所を切り抜く。仮の窓（撮った絵が無い）で画像も無ければ何も置かない
 */
function pictureStyle(e: EditorWindowElement, shot: EditorWindowShot): React.CSSProperties {
  if (e.imageData) {
    return {
      backgroundImage: `url(${e.imageData})`,
      backgroundSize: e.stretch ? "100% 100%" : "contain",
      backgroundPosition: "center",
      backgroundRepeat: "no-repeat",
    };
  }
  const meta = shot.meta;
  if (!meta || meta.isVirtual) return {};
  return {
    // 撮った絵から同じ場所を切り抜く（画素と点の比は pixelsPerPoint）
    backgroundImage: `url(${shot.url})`,
    backgroundPosition: `${-e.x}px ${-e.y}px`,
    backgroundSize: `${meta.width}px ${meta.height}px`,
  };
}

/** スクロールの外にはみ出した分を切る（見えている範囲は Unity が返す） */
function clipStyle(e: EditorWindowElement): React.CSSProperties {
  const top = Math.max(0, e.cy - e.y);
  const left = Math.max(0, e.cx - e.x);
  const bottom = Math.max(0, e.y + e.h - (e.cy + e.ch));
  const right = Math.max(0, e.x + e.w - (e.cx + e.cw));
  if (top + left + bottom + right === 0) return {};
  return { clipPath: `inset(${top}px ${right}px ${bottom}px ${left}px)` };
}

function TextInput({
  element,
  disabled,
  onCommit,
}: {
  element: EditorWindowElement;
  disabled: boolean;
  onCommit: (value: string) => void;
}) {
  const [value, setValue] = useState(element.text);
  /** 最後に送った値。撮り直しで element.text が変わるまで同じ値を送り直さない */
  const committed = useRef<string | null>(null);
  useEffect(() => {
    setValue(element.text);
    committed.current = null;
  }, [element.text]);
  return (
    <input
      type="text"
      className={styles.nativeInput}
      value={value}
      disabled={disabled}
      onChange={(ev) => setValue(ev.target.value)}
      // ★確定を送るのは blur の1か所だけ。Enter でも送ると、送信中に欄が無効になって
      //   blur が起き、**同じ値を2回打つ**（2回目は全選択されず後ろに足された。実測
      //   「Pattern APattern A」）。Enter はフォーカスを外すだけ
      onKeyDown={(ev) => {
        ev.stopPropagation();
        if (ev.key === "Enter") ev.currentTarget.blur();
        if (ev.key === "Escape") {
          setValue(element.text);
          committed.current = element.text;
          ev.currentTarget.blur();
        }
      }}
      onBlur={() => {
        if (value === element.text || value === committed.current) return;
        committed.current = value;
        onCommit(value);
      }}
    />
  );
}

/** 窓を縮める下限（12px の文字が 9.6px まで。これより小さいと読めない） */
const MIN_SCALE = 0.8;

export function NativeWindowView({
  shot,
  elements,
  canPress,
  onPress,
  clipTop = 0,
}: {
  shot: EditorWindowShot;
  elements: EditorWindowElement[];
  canPress: boolean;
  onPress: (events: EditorWindowInputEvent[], anchor?: EditorWindowInputAnchor) => void;
  /**
   * 窓の上からこの高さ（点）を出さない。Inspector の見出しと Transform を自前で描くとき、
   * Unity の描いた同じ部分を切る。押す位置は窓の座標のままなので、ずらすのは見た目だけ
   */
  clipTop?: number;
}) {
  const t = useT();
  const meta = shot.meta;
  const outerRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  // Project からアセットを落とす: 落とした点（窓の座標）へ Unity の中でドラッグ＆ドロップする。
  // 物を入れる欄なら差し込まれ、Inspector の空いた所にスクリプトならコンポーネントとして付く
  const windowRef = useRef<HTMLDivElement | null>(null);
  const dropRef = useAssetDropTarget<HTMLDivElement>((d) => {
    const el = windowRef.current;
    if (!el || !canPress) return;
    const r = el.getBoundingClientRect();
    const k = r.width / (el.offsetWidth || 1);
    onPress([{ type: "DropAsset", x: (d.clientX - r.left) / k, y: (d.clientY - r.top) / k, assetPath: d.asset.path }]);
  });

  // ★ツールが窓の幅より広く組むことがある（FaceEmo は幅1000の窓に 1047 まで並べた）。
  //   本物の窓なら広げれば見えるが、ここでは大きさを変えられないので、はみ出した部品まで
  //   含めた広さで並べる。切ると右端の部品に届かなかった
  //   見えている範囲（スクロールで切れた分を除く）で測る
  const width = Math.max(meta?.width ?? 0, ...elements.map((e) => Math.min(e.x + e.w, e.cx + e.cw)));
  const height = Math.max(meta?.height ?? 0, ...elements.map((e) => Math.min(e.y + e.h, e.cy + e.ch)));

  // 窓の大きさのまま並べ、パネルより広ければ縮める（絵の max-width:100% と同じ）。
  // ★縮めるのは MIN_SCALE まで。広い窓（幅1000超）を半分のパネルに収めると文字が 7px 前後に
  //   なって読めなかった。それより広い分は横に送って見る
  useEffect(() => {
    const el = outerRef.current;
    if (!el || !width) return;
    const update = () => setScale(Math.min(1, Math.max(MIN_SCALE, el.clientWidth / width)));
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [width]);

  if (!meta) return null;

  return (
    <div ref={outerRef} className={styles.nativeWindowOuter} style={{ height: (height - clipTop) * scale }}>
      {/* 縮めた後の広さを持たせる（中身は absolute なので、これが無いと横に送れない） */}
      <div style={{ width: width * scale, height: 1 }} />
      <div
        className={styles.nativeWindow}
        ref={(el) => {
          windowRef.current = el;
          dropRef(el);
        }}
        {...(canPress ? { "data-asset-drop": "" } : {})}
        style={{
          width,
          height,
          transform: `translateY(${-clipTop * scale}px) scale(${scale})`,
        }}
      >
        {meta.isVirtual && meta.uiLayer && (
          // UI Toolkit の部分（ツールが自分で描く円形メニューなど）は Unity が描いた絵を敷く。
          // 部品の無い場所を押したら、その点をそのまま送る（円形メニューは IMGUI が押した点を見る）
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={shot.url}
            alt=""
            draggable={false}
            className={styles.nativeLayer}
            style={{ width: meta.width, height: meta.height, cursor: canPress ? "pointer" : "default" }}
            onClick={(ev) => {
              if (!canPress) return;
              const at = { x: ev.nativeEvent.offsetX, y: ev.nativeEvent.offsetY };
              onPress([
                { type: "MouseDown", ...at, clickCount: 1 },
                { type: "MouseUp", ...at, clickCount: 1 },
              ]);
            }}
          />
        )}
        {elements.map((e, i) => {
          const kind = kindOf(e);
          if (!kind) return null;
          // 切った部分の部品は置かない（見えない欄にフォーカスが入ると、そこへ送られて表示がずれる）
          if (e.y + e.h <= clipTop) return null;
          // 絵を敷いたときは、UI Toolkit の文字・画像は絵に入っている（並べると二重になる）
          if (meta.isVirtual && meta.uiLayer && e.via === "uie" && (kind === "label" || kind === "icon")) return null;
          const box: React.CSSProperties = {
            left: e.x,
            top: e.y,
            width: e.w,
            height: e.h,
            ...clipStyle(e),
          };
          const bold = /bold/i.test(e.fontStyle) || /bold|title/i.test(e.style);
          const align = /center/i.test(e.align) ? "center" : /right/i.test(e.align) ? "flex-end" : "flex-start";
          const key = `${i}-${e.style}`;

          switch (kind) {
            case "input":
              return (
                <div key={key} className={styles.nativeEl} style={box}>
                  <TextInput
                    element={e}
                    disabled={!canPress}
                    onCommit={(v) => onPress(typeInto(e, v), anchorOf(e))}
                  />
                </div>
              );
            case "toggle":
              return (
                <label key={key} className={`${styles.nativeEl} ${styles.nativeToggle}`} style={box}>
                  <input
                    type="checkbox"
                    checked={e.on}
                    disabled={!canPress}
                    onChange={() => onPress(click(e), anchorOf(e))}
                  />
                  {e.text && <span>{e.text}</span>}
                </label>
              );
            case "radio":
              return (
                <label key={key} className={`${styles.nativeEl} ${styles.nativeToggle}`} style={box}>
                  <input
                    type="radio"
                    checked={e.on}
                    disabled={!canPress}
                    onChange={() => onPress(click(e), anchorOf(e))}
                  />
                  {e.text && <span>{e.text}</span>}
                </label>
              );
            case "region":
              return (
                <Region key={key} element={e} shot={shot} canPress={canPress} onPress={(events) => onPress(events, anchorOf(e))} box={box} />
              );
            case "foldout":
              return (
                <button
                  key={key}
                  type="button"
                  className={`${styles.nativeEl} ${styles.nativeFoldout}`}
                  style={box}
                  disabled={!canPress}
                  onClick={() => onPress(click(e), anchorOf(e))}
                >
                  <Icon name={e.on ? "chevronDown" : "chevronRight"} size={10} /> {e.text}
                </button>
              );
            case "object":
              // 真ん中を押すとその物を指し示し（Project・Hierarchy で光る）、右端の ◉ で選ぶ窓が開く（Unity と同じ）
              return (
                <span
                  key={key}
                  className={`${styles.nativeEl} ${styles.nativeObjectField}`}
                  style={box}
                  // 運んでいる間、指の下の欄を光らせる（落とした点は窓が受けて Unity へ送る）
                  {...(canPress ? { "data-asset-drop": "" } : {})}
                >
                  <button
                    type="button"
                    title={e.tooltip || undefined}
                    className={`${styles.nativeField} ${styles.nativeObjectFieldMain}`}
                    disabled={!canPress}
                    onClick={() => onPress(click(e), anchorOf(e))}
                  >
                    <span className={styles.nativeText}>{e.text}</span>
                  </button>
                  <button
                    type="button"
                    className={styles.nativeObjectPicker}
                    aria-label={t("native.object_picker")}
                    title={t("native.object_picker")}
                    disabled={!canPress}
                    onClick={() => onPress(clickPicker(e), anchorOf(e))}
                  >
                    <Icon name="target" size={10} />
                  </button>
                </span>
              );
            case "button":
            case "popup":
              return (
                <button
                  key={key}
                  type="button"
                  title={e.tooltip || undefined}
                  className={`${styles.nativeEl} ${
                    kind === "button" ? styles.nativeButton : styles.nativeField
                  } ${e.on ? styles.nativeOn : ""}`}
                  style={{ ...box, justifyContent: kind === "button" ? "center" : "space-between" }}
                  disabled={!canPress}
                  onClick={() => onPress(click(e), anchorOf(e))}
                >
                  <span className={styles.nativeText}>{e.text}</span>
                  {kind === "popup" && <Icon name="chevronDown" size={10} />}
                </button>
              );
            case "icon":
              return (
                <span
                  key={key}
                  aria-hidden
                  className={styles.nativeEl}
                  style={{ ...box, ...pictureStyle(e, shot) }}
                  onClick={() => canPress && onPress(click(e), anchorOf(e))}
                />
              );
            default:
              return (
                <span
                  key={key}
                  title={e.tooltip || undefined}
                  className={`${styles.nativeEl} ${styles.nativeLabel}`}
                  style={{
                    ...box,
                    justifyContent: align,
                    fontWeight: bold ? 600 : undefined,
                    whiteSpace: e.wordWrap ? "normal" : "nowrap",
                  }}
                  onClick={() => canPress && onPress(click(e), anchorOf(e))}
                >
                  {e.text}
                </span>
              );
          }
        })}
      </div>
    </div>
  );
}
