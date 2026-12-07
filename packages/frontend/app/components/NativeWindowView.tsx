"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type {
  EditorWindowElement,
  EditorWindowInputAnchor,
  EditorWindowInputEvent,
  EditorWindowShot,
} from "@unibridge/shared";
import { UnityKeyCatcher, type UnityKeyCatcherHandle } from "./UnityKeyCatcher";
import styles from "../ui.module.css";
import { useAssetDropTarget, type DraggedAsset } from "@/lib/asset-drag";
import { reflowElements } from "@/lib/native-reflow";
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
  | "color"
  | "swatch"
  | "foldout"
  | "button"
  | "popup"
  | "object"
  | "label"
  | "icon"
  | "region"
  | "rowOn"
  | "kebab"
  | "backdrop";

function kindOf(e: EditorWindowElement): Kind | null {
  const s = e.style.toLowerCase();
  // コンポーネント・窓の ⋮。文字も絵も返らないので、描かないと「Remove Component」に届かなかった
  if (s === "paneoptions") return "kebab";
  // プレビューの帯の地（Unity では暗い帯。描かないと、その上の明るい字・ボタンが白地で見えなかった）
  if ((s === "pretoolbar" || s === "prebackground") && !e.text) return "backdrop";
  if (e.via === "text" || /textfield|textarea|searchfield|numberfield/.test(s)) return "input";
  if (s === "uie-toggle" || /^toggle|toggle$/.test(s)) return "toggle";
  if (/^radio/.test(s)) return "radio";
  // 文字も絵も無い操作部品（スライダー・スクロールバー）。絵を切り抜いて置き、
  // 押した点そのものを送る（中心を押すと値が飛ぶ）
  if (/slider|scrollbar/.test(s) && !/thumb|button/.test(s)) return "region";
  if (/foldout/.test(s)) return "foldout";
  if (/popup|dropdown/.test(s)) return "popup";
  if (/objectfield$/.test(s)) return "object";
  // 色の欄（押すと色を選ぶ窓が開く）と、その中の色見本（Unity が色を返す）
  if (s === "colorfield") return "color";
  if (s === "colorswatch") return "swatch";
  // 選んだ行の地（選択窓の一覧など。Unity は文字の無い「on」の行を敷いて選びを見せる）。描かないと選んだ印が出ない
  if (e.on && !e.text && !e.image && /resultlabel|^pr label$|^tv (line|selection)/.test(s)) return "rowOn";
  if (/button|^tab|^toolbar$/.test(s) && e.text) return "button";
  if (e.text) return "label";
  if (e.image) return "icon";
  return null;
}

/**
 * 最後に押した色の欄の色（"#RRGGBBAA"）。押すと色を選ぶ窓が開き、画面の色選びはこれを初めの色にする
 * （Unity の色の窓からは色を読めない）
 */
let lastPressedColor: string | null = null;
export function takeLastPressedColor(): string | null {
  return lastPressedColor;
}
/** 自前で描いた色の欄から Unity の色の欄を押すとき、初めの色を渡す */
export function setLastPressedColor(color: string | null) {
  lastPressedColor = color;
}

/**
 * 自前の描画に差し替えたコンポーネントの中身の範囲にある、Unity の部品（見えないが Unity にはある）。
 * 自前で値の分からない行は、これの状態を映し、押すと Unity の同じ部品を押す（`OwnComponentBody`）
 */
export type UnityBand = {
  elements: EditorWindowElement[];
  canPress: boolean;
  /** 押す。"picker" は物を入れる欄の右端の ◉（選ぶ窓が開く） */
  press: (e: EditorWindowElement, how?: "click" | "picker" | "clear") => void;
  /** 文字・数の欄に打ち込んで確定する */
  type: (e: EditorWindowElement, value: string) => void;
  /** そのまま送る（スライダーをなぞって離したとき） */
  send: PressHandler;
  /** なぞっている間の送り（無ければ離したときだけ送る） */
  liveDrag?: LiveDragHandler;
};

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
/** 落とす物。Hierarchy の物は id（GlobalObjectId）、アセットはパスで Unity に渡す */
function dropTarget(a: DraggedAsset): { assetPath: string } | { objectId: string } {
  return a.from === "gameobject" ? { objectId: a.path } : { assetPath: a.path };
}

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

/** 物を入れる欄が空（None）か。Unity は「None (型)」と出す */
export function isNoneObject(text: string): boolean {
  // 「None (Transform)」「(None)」のどちらも空
  return /^\(?none\b/i.test(text.trim()) || text.trim() === "";
}

/**
 * 物を入れる欄を空（None）にする。欄を押して選んでから Delete を送る（Unity で欄を選んで Delete を
 * 押したのと同じ。1回の Undo で戻る）
 */
export function clearObjectField(e: EditorWindowElement): EditorWindowInputEvent[] {
  const at = centerOf(e);
  return [...click(e), { type: "KeyDown", ...at, key: "Delete" }];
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
 * 押してから文字を打つと置き換わる（F34-4）。最後に Return で確定する。
 * ★検索欄は Return を送らない（打つそばから絞り込む欄で、選ぶ窓では Return が「選んで閉じる」になる）
 */
function typeInto(e: EditorWindowElement, value: string): EditorWindowInputEvent[] {
  const at = centerOf(e);
  return [
    ...click(e),
    // クリックで全選択されるのは、欄がまだフォーカスを持っていないときだけ。
    // 直前に同じ欄を編集していると後ろに足されるので、明示的に全選択する
    { type: "SelectAll", ...at },
    ...[...value].map((c) => ({ type: "KeyDown" as const, ...at, character: c })),
    ...(e.style === "ToolbarSearchTextField"
      ? value === ""
        ? [{ type: "KeyDown" as const, ...at, key: "Backspace" }]
        : []
      : confirmKeys(at)),
  ];
}

function confirmKeys(at: { x: number; y: number }): EditorWindowInputEvent[] {
  return [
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
  thumb,
  shot,
  canPress,
  onPress,
  onLiveDrag,
  box,
}: {
  element: EditorWindowElement;
  /** スライダーのつまみ（Unity が描いた位置）。仮の窓ではこれを丸で描く */
  thumb?: EditorWindowElement;
  shot: EditorWindowShot;
  canPress: boolean;
  onPress: PressHandler;
  onLiveDrag?: LiveDragHandler;
  box: React.CSSProperties;
}) {
  const start = useRef<{ x: number; y: number } | null>(null);
  /**
   * 引いている間の送り。Unity のつまみが今ある点（送り終えた点）・次に送る点・送っている途中か。
   * 送るのは同時に1件で、途中に動いた分は最後の点だけ送る（往復の速さで間引かれる）
   */
  const live = useRef<{ key: string; at: { x: number; y: number } | null; next: { x: number; y: number } | null; flight: Promise<void> | null } | null>(null);
  const pump = () => {
    const l = live.current;
    if (!l || l.flight || !l.next || !onLiveDrag || !start.current) return;
    const from = l.at ?? start.current;
    const to = l.next;
    l.next = null;
    l.flight = onLiveDrag(
      [
        { type: "MouseDown", ...from, clickCount: 1 },
        { type: "MouseDrag", x: to.x, y: to.y },
        { type: "MouseUp", ...to, clickCount: 1 },
      ],
      l.key,
    ).then((ok) => {
      if (ok) l.at = to;
      l.flight = null;
      pump();
    });
  };
  /** なぞっている間のつまみの位置（窓の座標の x）。離して Unity が描き直すまで指に付いてくる */
  const [dragX, setDragX] = useState<number | null>(null);
  const meta = shot.meta!;
  const at = (ev: React.PointerEvent) => ({
    x: element.x + ev.nativeEvent.offsetX,
    y: element.y + ev.nativeEvent.offsetY,
  });
  const vertical = /vertical/i.test(element.style);
  const slider = meta.isVirtual && /slider/i.test(element.style) && !vertical;
  const thumbW = thumb?.w ?? 10;
  // 撮り直してつまみが動いたら、指に付けていた位置は捨てる
  const [shownThumbX, setShownThumbX] = useState(thumb?.x);
  if (shownThumbX !== thumb?.x) {
    setShownThumbX(thumb?.x);
    setDragX(null);
  }
  const thumbLeft =
    dragX !== null
      ? Math.min(Math.max(dragX - thumbW / 2, element.x), element.x + element.w - thumbW) - element.x
      : thumb
        ? thumb.x - element.x
        : null;
  return (
    <span
      aria-hidden
      className={`${styles.nativeEl} ${slider ? styles.nativeSlider : ""}`}
      style={{
        ...box,
        ...(meta.isVirtual
          ? slider
            ? {}
            : // 仮の窓には撮った絵が無い。スクロールバーなどは溝だけを描く（押した点はそのまま送る）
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
        live.current = slider && onLiveDrag
          ? { key: `drag-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`, at: null, next: null, flight: null }
          : null;
        if (slider) setDragX(at(ev).x);
      }}
      onPointerMove={(ev) => {
        if (!start.current || !slider) return;
        const p = at(ev);
        setDragX(p.x);
        // ★引いている間も Unity に値を送り、Scene の姿を付いてこさせる（離したときだけ送っていた）
        const l = live.current;
        if (l && Math.abs(p.x - (l.next ?? l.at ?? start.current).x) >= 1) {
          l.next = p;
          pump();
        }
      }}
      onPointerUp={async (ev) => {
        const s = start.current;
        const l = live.current;
        if (!s || !canPress) {
          start.current = null;
          live.current = null;
          return;
        }
        const end = at(ev);
        // 送っている途中の分が終わってから、つまみが今ある点から離した点まで引いて確定する
        if (l) {
          l.next = null;
          await l.flight;
        }
        start.current = null;
        live.current = null;
        const from = l?.at ?? s;
        const moved = Math.hypot(end.x - from.x, end.y - from.y) > 2;
        onPress(
          [
            { type: "MouseDown", ...from, clickCount: 1 },
            ...(moved
              ? [0.33, 0.66, 1].map((r) => ({
                  type: "MouseDrag" as const,
                  x: from.x + (end.x - from.x) * r,
                  y: from.y + (end.y - from.y) * r,
                }))
              : []),
            { type: "MouseUp", ...end, clickCount: 1 },
          ],
          undefined,
          l?.at ? { undoMergeKey: l.key } : undefined,
        );
      }}
      onPointerCancel={() => {
        start.current = null;
        live.current = null;
        setDragX(null);
      }}
    >
      {slider && (
        <>
          <span className={styles.nativeSliderTrack} />
          {thumbLeft !== null && (
            <span className={styles.nativeSliderThumb} style={{ left: thumbLeft, width: thumbW, height: thumbW }} />
          )}
        </>
      )}
    </span>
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
/**
 * Unity の書式の印（<b>・<i>・<color=…>・<size=…>）。AAO の説明などが使う。太字・斜体は描き、色と大きさの印は外す
 * （そのまま出すと「<b>Any</b>」と字で出た）。印の無い文字はそのまま返す
 */
const RICH_TAG = /<\/?(b|i|color|size)(=[^>]*)?>/gi;
export function richText(text: string): React.ReactNode {
  if (!/<\/?(b|i|color|size)(=[^>]*)?>/i.test(text)) return text;
  const out: React.ReactNode[] = [];
  let bold = 0;
  let italic = 0;
  let at = 0;
  let n = 0;
  const push = (t: string) => {
    if (!t) return;
    out.push(
      bold || italic ? (
        <span key={n++} style={{ fontWeight: bold ? 600 : undefined, fontStyle: italic ? "italic" : undefined }}>
          {t}
        </span>
      ) : (
        t
      ),
    );
  };
  for (const m of text.matchAll(RICH_TAG)) {
    push(text.slice(at, m.index));
    at = m.index! + m[0].length;
    const close = m[0][1] === "/";
    const tag = m[1].toLowerCase();
    if (tag === "b") bold = Math.max(0, bold + (close ? -1 : 1));
    if (tag === "i") italic = Math.max(0, italic + (close ? -1 : 1));
  }
  push(text.slice(at));
  // ★部品の箱は flex なので、ばらばらに返すと太字の部分が別の塊として横に並んだ（「Any」が文の左に離れた）
  return <span>{out}</span>;
}

/**
 * Unity の枠に収まらない字。Murecho は Unity の字より幅が広く、折り返す文（HelpBox の中など）は最後の行が切れ、
 * 1行のラベル（「VQT Avatar Converter Setti」「Default Material Conve」）は「…」も無く切れて隣の欄に食い込んだ。
 * 収まらないときだけ字を少しずつ小さくする（折り返す文は 9px、1行の字は 10px まで）
 */
function FitText({
  fitKey,
  wrap,
  children,
  ...rest
}: React.HTMLAttributes<HTMLSpanElement> & { fitKey: string; wrap: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  const inner = useRef<HTMLSpanElement>(null);
  const [size, setSize] = useState<number | null>(null);
  const width = rest.style?.width;
  const height = rest.style?.height;
  useLayoutEffect(() => {
    let alive = true;
    const fit = () => {
      const el = ref.current;
      const text = inner.current;
      if (!alive || !el || !text) return;
      // 折り返す文は縦に、1行の字は横にあふれていないかを見る
      const over = () => (wrap ? el.scrollHeight > el.clientHeight : text.scrollWidth > text.clientWidth);
      el.style.fontSize = "";
      let px = parseFloat(getComputedStyle(el).fontSize) || 12;
      const start = px;
      // ★1px の余裕を見ると、最後の行が 1px だけ切れたまま「収まる」とした
      while (over() && px > (wrap ? 9 : 10)) {
        px -= 0.5;
        el.style.fontSize = `${px}px`;
      }
      // ★測ったあとに消すと、React が付けた大きさまで消え、同じ値では付け直されず 12px に戻った
      el.style.fontSize = px < start ? `${px}px` : "";
      setSize(px < start ? px : null);
    };
    fit();
    // ★置いた瞬間は字体（Murecho）がまだ届いていないことがある。届いてから測り直す
    void document.fonts?.ready.then(fit);
    return () => {
      alive = false;
    };
  }, [fitKey, wrap, width, height]);
  return (
    <span ref={ref} {...rest} style={{ ...rest.style, ...(size !== null ? { fontSize: size } : null) }}>
      {/* 1行の字は、縮めても収まらなければ「…」で切る（flex の箱では省略が効かないので中に包む） */}
      <span ref={inner} className={wrap ? undefined : styles.nativeText} style={wrap ? undefined : { minWidth: 0 }}>
        {children}
      </span>
    </span>
  );
}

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
  // ★検索欄は Unity と同じく打つそばから絞り込む。送っている間も欄は無効にせず（焦点が外れる）、
  //   撮り直した古い字で打ちかけを上書きしない
  const search = element.style === "ToolbarSearchTextField";
  const [value, setValue] = useState(element.text);
  const [composing, setComposing] = useState(false);
  /** 最後に送った値。撮り直しで element.text が変わるまで同じ値を送り直さない */
  const committed = useRef<string | null>(null);
  // 撮り直しで中身が変わったら、打っている値を合わせる（描く途中で。effect だと一度古い値で描いていた）
  const [seenText, setSeenText] = useState(element.text);
  if (!search && seenText !== element.text) {
    setSeenText(element.text);
    setValue(element.text);
  }
  useEffect(() => {
    if (!search) committed.current = null;
  }, [search, element.text]);
  useEffect(() => {
    // 前の分を Unity が受けている間は待ち、終わったら最後に打った字を送る
    // 日本語の変換中は送らない（確定前のかなで絞り込まれた）。確定すると composing が下りて送る
    if (!search || disabled || composing || value === (committed.current ?? element.text)) return;
    const id = window.setTimeout(() => {
      committed.current = value;
      onCommit(value);
    }, 400);
    return () => window.clearTimeout(id);
    // onCommit は描くたびに変わるので見ない
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, disabled, composing, value, element.text]);
  // ★値の字が欄からあふれると頭や末尾が欠けた（View Position の Y「1.098」の 8）。Murecho は Unity の字より
  //   幅が広い。あふれるときだけ字を縮める（10px まで）
  const ref = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => {
      el.style.fontSize = "";
      let px = parseFloat(getComputedStyle(el).fontSize) || 12;
      while (el.scrollWidth > el.clientWidth && px > 10) {
        px -= 0.5;
        el.style.fontSize = `${px}px`;
      }
    };
    fit();
    void document.fonts?.ready.then(fit);
  }, [value, element.w]);
  return (
    <input
      ref={ref}
      type="text"
      spellCheck={false}
      // ★SDK の組み方で数文字も入らない幅になる欄がある（Expression Menu の名前は幅 8pt）。焦点の間だけ広げる
      className={element.w < NARROW_INPUT_PT ? `${styles.nativeInput} ${styles.nativeInputNarrow}` : styles.nativeInput}
      title={element.w < NARROW_INPUT_PT ? value : undefined}
      value={value}
      disabled={disabled && !search}
      onChange={(ev) => setValue(ev.target.value)}
      onCompositionStart={() => setComposing(true)}
      onCompositionEnd={() => setComposing(false)}
      // ★確定を送るのは blur の1か所だけ。Enter でも送ると、送信中に欄が無効になって
      //   blur が起き、**同じ値を2回打つ**（2回目は全選択されず後ろに足された。実測
      //   「Pattern APattern A」）。Enter はフォーカスを外すだけ
      onKeyDown={(ev) => {
        ev.stopPropagation();
        if (ev.key === "Enter" && !ev.nativeEvent.isComposing) ev.currentTarget.blur();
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

/** 押す。opts.undoMergeKey は、引いている間に送った分と Ctrl+Z の1回にまとめる目印 */
export type PressHandler = (
  events: EditorWindowInputEvent[],
  anchor?: EditorWindowInputAnchor,
  opts?: { undoMergeKey?: string },
) => unknown;

/** 引いている間の送り。Unity が受けたら true（断られた・失敗したら false。離したときに確定する） */
export type LiveDragHandler = (events: EditorWindowInputEvent[], undoMergeKey: string) => Promise<boolean>;

/**
 * Unity の1点を画面の何 px で出すか。
 * ★1点＝1px で出すと、Unity が描いた窓（Inspector の欄・ツールの窓）の文字と行が、unibridge が
 *   自分で描く画面（Hierarchy・ファイル）の約 0.8 倍になり、並べると小さく見えた（本人の指摘。
 *   文字の高さを測ると、こちらの 13px の文字は Unity の文字の 1.25〜1.3 倍）。Unity の
 *   「UI の拡大 125%」と同じ倍率で出し、行の高さ（Unity 20 点）も 25px でこちらの行（26px）にそろえる
 */
export const UNITY_ZOOM = 1.25;
/** 絵の上でこれより動いたらドラッグ（px） */
const LAYER_DRAG_PX = 6;
/** これより細い文字の欄は、打つ間だけ広げる（点） */
const NARROW_INPUT_PT = 32;

/**
 * プレビューの帯の見出し（地）。右クリック・指の長押しでメニューを出す（本家の「Convert to Floating Window」）。
 * 上に重なるボタンはそれぞれが受けるので、空いた所だけがこれに当たる
 */
function PreviewToolbarBackdrop({
  className,
  style,
  onMenu,
}: {
  className: string;
  style: React.CSSProperties;
  onMenu: (x: number, y: number) => void;
}) {
  const pressRef = useRef<{ timer: number; x: number; y: number } | null>(null);
  const cancel = () => {
    if (pressRef.current) window.clearTimeout(pressRef.current.timer);
    pressRef.current = null;
  };
  return (
    <span
      aria-hidden
      className={className}
      style={{ ...style, pointerEvents: "auto" }}
      onContextMenu={(ev) => {
        ev.preventDefault();
        onMenu(ev.clientX, ev.clientY);
      }}
      onPointerDown={(ev) => {
        if (ev.pointerType === "mouse") return;
        cancel();
        const { clientX: x, clientY: y } = ev;
        pressRef.current = {
          x,
          y,
          timer: window.setTimeout(() => {
            pressRef.current = null;
            onMenu(x, y);
          }, 500),
        };
      }}
      onPointerMove={(ev) => {
        const p = pressRef.current;
        if (p && Math.hypot(ev.clientX - p.x, ev.clientY - p.y) > 8) cancel();
      }}
      onPointerUp={cancel}
      onPointerCancel={cancel}
    />
  );
}

export function NativeWindowView({
  shot,
  elements,
  canPress,
  onPress,
  onLiveDrag,
  clipTop = 0,
  layoutWidth,
  ownBodies,
  onPreviewMenu,
}: {
  shot: EditorWindowShot;
  elements: EditorWindowElement[];
  canPress: boolean;
  onPress: PressHandler;
  /** スライダーを引いている間の値の送り（無ければ離したときだけ送る） */
  onLiveDrag?: LiveDragHandler;
  /**
   * 窓の上からこの高さ（点）を出さない。Inspector の見出しと Transform を自前で描くとき、
   * Unity の描いた同じ部分を切る。押す位置は窓の座標のままなので、ずらすのは見た目だけ
   */
  clipTop?: number;
  /**
   * この幅（点）で並べ直して出す。タブの幅が変わってから Unity の組み直しが届くまでのつなぎ
   * （`lib/native-reflow.ts`）。押す位置は撮ったときの部品のまま（Unity はまだその並び）
   */
  layoutWidth?: number;
  /**
   * コンポーネントの中身を自前の描画に差し替える（`lib/own-components.ts`）。`index` は何番目の
   * コンポーネントか（見出しの「IN Title」の並び順。Transform が 0）。見出しの数が `count` より
   * 少なければ対応が取れないので差し替えない（多い分はマテリアルの見出し）。畳んであるコンポーネントは中身が無いので出さない
   */
  ownBodies?: { count: number; items: { index: number; render: (band: UnityBand) => React.ReactNode }[] };
  /**
   * プレビューの帯の見出しを右クリック（指は長押し）したとき（画面の座標）。本家と同じく
   * 「別のタブに出す」のメニューを出すのに使う。無ければ見出しは押せない
   */
  onPreviewMenu?: (x: number, y: number) => void;
}) {
  const t = useT();
  const meta = shot.meta;
  /** 高さの上限のある小窓（`data-fit-height`）に入っているときの、使える高さ（px） */
  const [availHeightPx, setAvailHeightPx] = useState<number | null>(null);
  /**
   * ★倍率は UNITY_ZOOM で固定する。パネルの幅に合わせて縮めると、Unity の部品だけ文字と行が
   *   周りより小さくなった（本人の指摘）。幅はタブの幅に合わせて Unity に組み直させ
   *   （EditorWindowsPanel の fitWidth）、それより広く組む窓は横に送って見る。
   *   ただし窓の最小の幅がタブより広い窓（FaceEmo は 1068 点）は、横に送ると右の部品に届かず
   *   「かなり操作できない」ので、そのときだけタブの幅に収まるまで縮める（下の scale）
   */
  /** この窓を入れている箱（タブ）の幅（px）。縮めるかどうかの見込みに使う */
  const [availPx, setAvailPx] = useState<number | null>(null);
  // Project からアセットを落とす: 落とした点（窓の座標）へ Unity の中でドラッグ＆ドロップする。
  // 物を入れる欄なら差し込まれ、Inspector の空いた所にスクリプトならコンポーネントとして付く
  // 窓は帯（Unity の描画の範囲）ごとに切って積むので、落とした点がどの帯かで窓の座標に戻す
  const outerRef = useRef<HTMLDivElement | null>(null);
  const keysRef = useRef<UnityKeyCatcherHandle>(null);
  const layerDownRef = useRef<{ x: number; y: number; clientX: number; clientY: number } | null>(null);
  const dropRef = useAssetDropTarget<HTMLDivElement>((d) => {
    const el = outerRef.current;
    if (!el || !canPress) return;
    // 自前で描いた物を入れる欄の上なら、隠した Unity の同じ欄へ落とす
    const own = document.elementFromPoint(d.clientX, d.clientY)?.closest<HTMLElement>("[data-unity-drop]");
    if (own && el.contains(own)) {
      const [x, y] = (own.dataset.unityDrop ?? "").split(",").map(Number);
      onPress([{ type: "DropAsset", x, y, ...dropTarget(d.asset) }]);
      return;
    }
    for (const slice of el.querySelectorAll<HTMLElement>("[data-slice-top]")) {
      const r = slice.getBoundingClientRect();
      if (d.clientY < r.top || d.clientY >= r.bottom) continue;
      const top = Number(slice.dataset.sliceTop);
      onPress([
        { type: "DropAsset", x: (d.clientX - r.left) / scale, y: top + (d.clientY - r.top) / scale, ...dropTarget(d.asset) },
      ]);
      return;
    }
  });

  // ★ツールが窓の幅より広く組むことがある（FaceEmo は幅1000の窓に 1047 まで並べた）。
  //   本物の窓なら広げれば見えるが、ここでは大きさを変えられないので、はみ出した部品まで
  //   含めた広さで並べる。切ると右端の部品に届かなかった
  //   見えている範囲（スクロールで切れた分を除く）で測る
  // ★UI Toolkit の絵を敷いた窓は、絵と部品がずれるので並べ直さない。ダイアログの小窓も並べ直さず
  //   そのまま縮める（細い画面で並べ直すと、右の端の答えのボタンがつぶれて消えた）
  const reflow =
    !!meta && availHeightPx === null && layoutWidth !== undefined && !meta.uiLayer && Math.abs(layoutWidth - meta.width) >= 1;
  const boxes = useMemo(
    () => (reflow && meta ? reflowElements(elements, meta.width, layoutWidth!, meta.type) : null),
    [reflow, meta, elements, layoutWidth],
  );
  const width = Math.max(
    boxes ? layoutWidth! : (meta?.width ?? 0),
    ...elements.map((e, i) => Math.min(boxes ? boxes[i].x + boxes[i].w : e.x + e.w, e.cx + e.cw + (boxes ? boxes[i].x - e.x : 0))),
  );
  const height = Math.max(meta?.height ?? 0, ...elements.map((e) => Math.min(e.y + e.h, e.cy + e.ch)));
  // ★Inspector（自前の部品・上を切る窓）も、Unity の最小の幅（275 点）よりタブが少し細いときは、右が切れないように
  //   8 割まで縮める（拡大率 125% の端末の幅で、欄の右と選ぶボタンが見えなかった）。それより細ければ横に送る
  const minScale = !ownBodies && clipTop === 0 ? 0.5 : UNITY_ZOOM * 0.8;
  // ★ダイアログの小窓は高さも収まるまで縮める。ツールのモーダルは下の端に答えのボタンを置くので、
  //   送らないと見えず、何を押せばよいか分からなかった（FaceEmo の「Enable / Don't enable」）
  const scale = Math.min(
    availPx && width * UNITY_ZOOM > availPx + 2 ? Math.max(minScale, availPx / width) : UNITY_ZOOM,
    availHeightPx && height ? Math.max(minScale, availHeightPx / height) : UNITY_ZOOM,
  );
  useEffect(() => {
    const outer = outerRef.current;
    const box = outer?.closest<HTMLElement>("[data-fit-height]");
    if (!outer || !box) return;
    const measure = () => {
      const used = outer.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
      const max = parseFloat(getComputedStyle(box).maxHeight);
      setAvailHeightPx(max ? max - used - 4 : null);
    };
    measure();
    addEventListener("resize", measure);
    return () => removeEventListener("resize", measure);
  }, [meta?.id]);
  useEffect(() => {
    const parent = outerRef.current?.parentElement;
    if (!parent) return;
    const measure = () => setAvailPx(parent.clientWidth || null);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(parent);
    return () => ro.disconnect();
  }, [meta?.id]);


  if (!meta) return null;

  /** スライダーの溝の中にある、Unity が描いたつまみ */
  const thumbOf = (track: EditorWindowElement) =>
    elements.find(
      (t) =>
        /sliderthumb$/i.test(t.style) &&
        t.x >= track.x - 1 &&
        t.x + t.w <= track.x + track.w + 1 &&
        t.y >= track.y - 1 &&
        t.y + t.h <= track.y + track.h + 1,
    );

  // 窓を縦の帯に切る: Unity の描画 [a, b) と、自前で描いた中身を交互に積む
  type Slice = { kind: "unity"; a: number; b: number } | { kind: "own"; index: number; node: React.ReactNode };
  const bandOf = (a: number, b: number): UnityBand => ({
    elements: elements.filter((e) => e.y >= a && e.y < b),
    canPress,
    press: (e, how = "click") =>
      onPress(how === "picker" ? clickPicker(e) : how === "clear" ? clearObjectField(e) : click(e), anchorOf(e)),
    type: (e, value) => onPress(typeInto(e, value), anchorOf(e)),
    send: onPress,
    liveDrag: onLiveDrag,
  });
  const slices: Slice[] = [];
  {
    const titles = elements.filter((e) => e.style === "IN Title").sort((p, q) => p.y - q.y);
    const addButton = elements.find((e) => e.style === "AC Button");
    const replace =
      // ★マテリアルの見出し（MeshRenderer の下の GrabMat など）も同じ形で後ろに並ぶので、
      //   先頭からコンポーネントの数だけを対応させる
      ownBodies && titles.length >= ownBodies.count
        ? ownBodies.items
            .map((o) => {
              const title = titles[o.index];
              const top = title.y + title.h;
              // 下端は次の見出し。最後のコンポーネントは、マテリアルの見出し（IN BigTitle）か Add Component まで
              const nextHead = elements
                .filter((e) => /^IN (Big)?Title$/.test(e.style) && e.y > title.y)
                .reduce((m, e) => Math.min(m, e.y), Infinity);
              const bottom = Number.isFinite(nextHead) ? nextHead : addButton ? addButton.y - 8 : height;
              return { ...o, top, bottom };
            })
            // 畳んであれば中身が無い
            .filter((o) => o.bottom - o.top >= 4 && o.top >= clipTop)
            .sort((p, q) => p.top - q.top)
        : [];
    let at = clipTop;
    for (const o of replace) {
      if (o.top > at) slices.push({ kind: "unity", a: at, b: o.top });
      slices.push({ kind: "own", index: o.index, node: o.render(bandOf(o.top, o.bottom)) });
      at = o.bottom;
    }
    if (height > at) slices.push({ kind: "unity", a: at, b: height });
  }

  // ★Unity はプレビューの説明（PreOverlayLabel）を、縁取りのために上下左右へずらして何度も描き、最後に
  //   本体を描く。全部を同じ色で重ねると字が太く潰れた。同じ文字のものは最後の1つだけ置く
  // プレビューの帯の地（この上にある字は、帯の部品でなくても明るい字にする。AssetBundle の行など）
  // ★プレビューを別の窓にしたもの（PreviewWindow）は、上の帯が明るい地の Toolbar で、その上の RGB などの絵は
  //   暗い地向けの明るい絵なので読めなかった。プレビューの窓では、この帯も Inspector の帯と同じ暗い地で描く
  const previewWindow = elements.some((e) => e.style === "PreBackground");
  const isPreviewToolbar = (e: EditorWindowElement) => previewWindow && e.style === "Toolbar" && !e.text;
  const backdrops = elements.filter((e) => kindOf(e) === "backdrop" || isPreviewToolbar(e));
  const onBackdrop = (e: EditorWindowElement) =>
    backdrops.some((d) => e.x >= d.x - 1 && e.y >= d.y - 1 && e.x + e.w <= d.x + d.w + 1 && e.y + e.h <= d.y + d.h + 1);
  const lastOverlay = new Map<string, number>();
  elements.forEach((e, i) => {
    if (e.style === "PreOverlayLabel" && e.text) lastOverlay.set(e.text, i);
  });
  const renderElements = (a: number, b: number) =>
    elements.map((e, i) => {
          const kind = isPreviewToolbar(e) ? "backdrop" : kindOf(e);
          if (!kind) return null;
          if (e.style === "PreOverlayLabel" && lastOverlay.get(e.text) !== i) return null;
          // 帯の外の部品は置かない（見えない欄にフォーカスが入ると、そこへ送られて表示がずれる）
          if (e.y + e.h <= a || e.y >= b) return null;
          // 絵を敷いたときは、UI Toolkit の文字・画像は絵に入っている（並べると二重になる）。
          // ★ただしアイコンだけのボタンは、絵にアイコンが写らず無地の四角に見える（FaceEmo の表情の追加・削除）。
          //   一覧の下の ＋−（RL FooterButton）も、Unity の薄い灰色のアイコンが明るい地に溶けて見えなかった
          const iconButton = (e.style === "uie-iconbutton" || e.style === "RL FooterButton") && !!e.imageData;
          if (meta.isVirtual && meta.uiLayer && e.via === "uie" && !iconButton && (kind === "label" || kind === "icon")) return null;
          const box: React.CSSProperties = {
            left: boxes ? boxes[i].x : e.x,
            top: e.y,
            width: boxes ? boxes[i].w : e.w,
            height: e.h,
            ...clipStyle(e),
          };
          // 幅に収まらない文字（Unity も狭い窓では「Hidden/lilToo」「VRC Avatar Descriptor (Scr」と切って描く）は、
          // 指を置くと全部出す。Unity の説明（tooltip）があればそちらを出す
          const fits = !e.text || e.wordWrap || e.text.length * (e.fontSize || 12) * 0.55 <= Number(box.width) - 6;
          const tip = e.tooltip || (fits ? undefined : e.text);
          // 字を縮めて収めるかを測るもの。見込みは甘め（0.45）に取り、収まりそうでも測る
          const mayOverflow = !!e.text && !e.wordWrap && e.text.length * (e.fontSize || 12) * 0.45 > Number(box.width) - 6;
          const bold = /bold/i.test(e.fontStyle) || /bold|title/i.test(e.style);
          // プレビューの帯の中の部品（PreButton・PreLabel など）は、Unity と同じく暗い地に明るい字
          const pre =
            /^Pre/.test(e.style) || ((kind === "label" || kind === "button") && onBackdrop(e)) ? ` ${styles.nativePre}` : "";
          const align = /center/i.test(e.align) ? "center" : /right/i.test(e.align) ? "flex-end" : "flex-start";
          const key = `${i}-${e.style}`;

          if (iconButton) {
            return (
              <button
                key={key}
                type="button"
                className={`${styles.nativeEl} ${styles.nativeHit} ${styles.nativeIconButton}`}
                style={box}
                title={e.tooltip || undefined}
                aria-label={e.tooltip || undefined}
                disabled={!canPress || e.disabled}
                onClick={() => onPress(click(e), anchorOf(e))}
              >
                <span aria-hidden style={{ maskImage: `url(${e.imageData})` }} />
              </button>
            );
          }

          switch (kind) {
            case "rowOn":
              return <span key={key} aria-hidden className={`${styles.nativeEl} ${styles.nativeRowOn}`} style={box} />;
            case "backdrop":
              // 上に何も載らないプレビューの帯は描かない（資産の Inspector の下に、中身の無い黒い帯が出た）
              if (e.style === "PreToolbar" && !elements.some((o) => o.text && o.y >= e.y - 2 && o.y + o.h <= e.y + e.h + 2)) return null;
              return (
                e.style === "PreToolbar" && onPreviewMenu ? (
                  <PreviewToolbarBackdrop
                    key={key}
                    className={`${styles.nativeEl} ${styles.nativePreToolbar}`}
                    style={box}
                    onMenu={onPreviewMenu}
                  />
                ) : (
                <span
                  key={key}
                  aria-hidden
                  className={`${styles.nativeEl} ${e.style === "PreToolbar" || isPreviewToolbar(e) ? styles.nativePreToolbar : styles.nativePreBackground}`}
                  style={box}
                />
                )
              );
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
              // 絵を敷いたときの UI Toolkit のトグルは、ラベルと箱を絵が描いている（ラベルは左、箱は欄の位置）。
              // ★こちらでも左端に箱と字を描いていて、二重に重なった（VRC Scene Descriptor の
              //   Forbid User Portals）。押す所だけ置く
              if (meta.isVirtual && meta.uiLayer && e.via === "uie") {
                return (
                  <button
                    key={key}
                    type="button"
                    role="checkbox"
                    aria-checked={e.on}
                    aria-label={e.text || undefined}
                    title={tip}
                    className={`${styles.nativeEl} ${styles.nativeHit}`}
                    style={box}
                    disabled={!canPress}
                    onClick={() => onPress(click(e), anchorOf(e))}
                  />
                );
              }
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
                <Region
                  key={key}
                  element={e}
                  thumb={thumbOf(e)}
                  shot={shot}
                  canPress={canPress}
                  onPress={(events, _anchor, opts) => onPress(events, anchorOf(e), opts)}
                  onLiveDrag={onLiveDrag}
                  box={box}
                />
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
            case "color":
              return (
                <button
                  key={key}
                  type="button"
                  title={e.tooltip || undefined}
                  className={`${styles.nativeEl} ${styles.nativeField}`}
                  style={box}
                  disabled={!canPress}
                  onClick={() => {
                    const sw = elements.find(
                      (x) => x.style === "ColorSwatch" && x.x >= e.x && x.y >= e.y && x.x < e.x + e.w && x.y < e.y + e.h,
                    );
                    lastPressedColor = sw?.swatch ?? null;
                    onPress(click(e), anchorOf(e));
                  }}
                />
              );
            case "swatch":
              // 色見本は押した点を欄（下の button）へ通す。透けて見えるよう市松の上に色を重ねる
              return (
                <span
                  key={key}
                  aria-hidden
                  className={`${styles.nativeEl} ${styles.nativeSwatch}`}
                  style={{ ...box, ["--swatch" as string]: e.swatch || "transparent" }}
                />
              );
            case "object":
              // 真ん中を押すとその物を指し示し（Project・Hierarchy で光る）、右端の ◉ で選ぶ窓が開く（Unity と同じ）
              return (
                <span
                  key={key}
                  className={`${styles.nativeEl} ${styles.nativeObjectField}`}
                  style={box}
                  // 運んでいる間、指の下の欄を光らせる（落とした点は窓が受けて Unity へ送る）
                  {...(canPress ? { "data-asset-drop": "", "data-asset-from": "asset,gameobject" } : {})}
                >
                  <button
                    type="button"
                    title={tip}
                    className={`${styles.nativeField} ${styles.nativeObjectFieldMain}`}
                    disabled={!canPress}
                    onClick={() => onPress(click(e), anchorOf(e))}
                  >
                    <span className={styles.nativeText}>{e.text}</span>
                  </button>
                  {!isNoneObject(e.text) && !e.disabled && (
                    <button
                      type="button"
                      className={styles.nativeObjectClear}
                      aria-label={t("native.object_clear")}
                      title={t("native.object_clear")}
                      disabled={!canPress}
                      onClick={() => onPress(clearObjectField(e), anchorOf(e))}
                    >
                      <Icon name="close" size={9} />
                    </button>
                  )}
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
            case "kebab":
              return (
                <button
                  key={key}
                  type="button"
                  className={`${styles.nativeEl} ${styles.nativeKebab}`}
                  style={box}
                  title={t("native.component_menu")}
                  aria-label={t("native.component_menu")}
                  disabled={!canPress}
                  onClick={() => onPress(click(e), anchorOf(e))}
                >
                  <Icon name="more" size={13} />
                </button>
              );
            case "button":
            case "popup":
              return (
                <button
                  key={key}
                  type="button"
                  title={tip}
                  className={`${styles.nativeEl} ${
                    kind === "button" ? styles.nativeButton : styles.nativeField
                  } ${e.on ? styles.nativeOn : ""} ${kind === "popup" && !e.text ? styles.nativePopupBare : ""}${pre ? ` ${styles.nativePreButton}` : ""}`}
                  style={{ ...box, justifyContent: kind === "button" ? "center" : "space-between" }}
                  disabled={!canPress}
                  onClick={() => onPress(click(e), anchorOf(e))}
                >
                  {e.text && <span className={styles.nativeText}>{e.text}</span>}
                  {kind === "popup" && <Icon name="chevronDown" size={Math.max(6, Math.min(10, e.w - 2))} />}
                </button>
              );
            case "icon":
              return (
                <span
                  key={key}
                  aria-hidden
                  title={e.tooltip || undefined}
                  className={styles.nativeEl}
                  style={{ ...box, ...pictureStyle(e, shot) }}
                  onClick={() => canPress && onPress(click(e), anchorOf(e))}
                />
              );
            default: {
              // ★見出し（ShurikenModuleTitle など）の頭に折り畳みの ▶ が重なって描かれる。Unity は字の左に余白を
              //   取るが、こちらは枠の左端から書くので「A›dvanced」と重なった。重なる分だけ字を右へずらす
              const fold = elements.find(
                (f) =>
                  /foldout/i.test(f.style) &&
                  !f.text &&
                  f.x >= e.x - 2 &&
                  f.x < e.x + 16 &&
                  f.y < e.y + e.h &&
                  f.y + f.h > e.y,
              );
              const props: React.HTMLAttributes<HTMLSpanElement> = {
                title: tip,
                className: `${styles.nativeEl} ${styles.nativeLabel}${pre}${e.style === "PreOverlayLabel" ? ` ${styles.nativePreOverlay}` : ""}${e.style === "ObjectPickerTab" && e.on ? ` ${styles.nativeTabOn}` : ""}`,
                style: {
                  ...box,
                  justifyContent: align,
                  fontWeight: bold ? 600 : undefined,
                  whiteSpace: e.wordWrap ? "normal" : "nowrap",
                  ...(fold && e.text ? { paddingLeft: fold.x + fold.w - e.x + 3 } : null),
                  // 一覧の行の字の左に、同じ位置で絵（アイコン）が重なっているときは、絵の分だけ字をずらす
                  ...(/resultlabel/i.test(e.style) &&
                  elements.some((o) => o !== e && o.image && o.x >= e.x && o.x < e.x + 4 && Math.abs(o.y - e.y) < 3)
                    ? { paddingLeft: 20 }
                    : null),
                },
                onClick: () => canPress && onPress(click(e), anchorOf(e)),
              };
              // 見出しの右クリックは、同じ行の ⋮ のメニュー（Unity と同じ）
              if (e.style === "IN TitleText") {
                const more = elements.find((o) => o.style === "PaneOptions" && Math.abs(o.y + o.h / 2 - (e.y + e.h / 2)) < 6);
                if (more)
                  props.onContextMenu = (ev) => {
                    ev.preventDefault();
                    if (canPress) onPress(click(more), anchorOf(more));
                  };
              }
              // 折り返す文と収まらない字は、Unity の枠に収まるよう字を縮める
              // 1行の字は、収まらないと見込んだものだけ測る（全部の部品を測ると重い）
              return e.wordWrap || mayOverflow ? (
                <FitText key={key} fitKey={e.text} wrap={!!e.wordWrap} {...props}>
                  {richText(e.text)}
                </FitText>
              ) : (
                <span key={key} {...props}>
                  {richText(e.text)}
                </span>
              );
            }
          }
        });

  return (
    <div
      className={styles.nativeWindowOuter}
      ref={(el) => {
        outerRef.current = el;
        dropRef(el);
      }}
      {...(canPress ? { "data-asset-drop": "", "data-asset-from": "asset,gameobject" } : {})}
    >
      {meta.isVirtual && meta.uiLayer && <UnityKeyCatcher ref={keysRef} canPress={canPress} onPress={onPress} />}
      <div style={{ width: width * scale }}>
        {slices.map((s, n) =>
          s.kind === "own" ? (
            <div key={`own-${s.index}`} className={styles.nativeOwnSlice}>
              {s.node}
            </div>
          ) : (
            <div
              key={`unity-${n}`}
              className={styles.nativeSlice}
              data-slice-top={s.a}
              style={{ height: (s.b - s.a) * scale }}
            >
              <div
                className={styles.nativeWindow}
                style={{ width, height, transform: `translateY(${-s.a * scale}px) scale(${scale})` }}
              >
                {/* 帯ごとに敷く（帯の分だけ見える）。★先頭の帯だけに敷くと、UI Toolkit で描く
                    コンポーネント（MeshFilter）を自前に差し替えたとき、その下の帯で絵が抜けた */}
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
                    onPointerDown={(ev) => {
                      layerDownRef.current = null;
                      // 押せない間（前の操作の返事待ち）に別の所を押したら、打った字が前の欄に入り続けないようにする
                      if (!canPress) return keysRef.current?.blur();
                      if (ev.button !== 0) return;
                      layerDownRef.current = {
                        x: ev.nativeEvent.offsetX,
                        y: ev.nativeEvent.offsetY,
                        clientX: ev.clientX,
                        clientY: ev.clientY,
                      };
                      // 指のなぞりはパネルのスクロールに任せる。マウスは絵の外で離しても受ける
                      if (ev.pointerType !== "touch") ev.currentTarget.setPointerCapture(ev.pointerId);
                    }}
                    onPointerCancel={() => {
                      layerDownRef.current = null;
                    }}
                    onPointerUp={(ev) => {
                      const from = layerDownRef.current;
                      layerDownRef.current = null;
                      if (!from || !canPress) return;
                      const at = { x: from.x, y: from.y };
                      const end = { x: ev.nativeEvent.offsetX, y: ev.nativeEvent.offsetY };
                      const dragged = Math.hypot(ev.clientX - from.clientX, ev.clientY - from.clientY) > LAYER_DRAG_PX;
                      if (dragged && ev.pointerType === "touch") return;
                      // ドラッグは絵だけの一覧の並べ替え（Expression Parameters の「=」）やスライダーに要る。
                      // 途中の点を挟む（1回で飛ばすと掴み損ねる作りがある）
                      const events: EditorWindowInputEvent[] = [
                        { type: "MouseDown", ...at, clickCount: 1 },
                        ...(dragged
                          ? [0.33, 0.66, 1].map((r) => ({
                              type: "MouseDrag" as const,
                              x: at.x + (end.x - at.x) * r,
                              y: at.y + (end.y - at.y) * r,
                            }))
                          : []),
                        { type: "MouseUp", ...(dragged ? end : at), clickCount: 1 },
                      ];
                      // 指で押したときは焦点を移さない（欄でない所を押すたびに文字盤が出てしまう）
                      const outer = outerRef.current;
                      if (ev.pointerType === "touch" || !keysRef.current || !outer) {
                        onPress(events);
                        return;
                      }
                      const r = outer.getBoundingClientRect();
                      keysRef.current.press(events, at, ev.clientX - r.left + outer.scrollLeft, ev.clientY - r.top);
                    }}
                  />
                )}
                {renderElements(s.a, s.b)}
              </div>
            </div>
          ),
        )}
      </div>
    </div>
  );
}
