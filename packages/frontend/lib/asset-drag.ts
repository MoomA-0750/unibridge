"use client";

import { useCallback, useEffect, useRef } from "react";
import { onMultiTouch } from "./multi-select";

// ---------------------------------------------------------------------------
// アセットを Project から Hierarchy・Inspector へドラッグする（Unity と同じ）。
//
// HTML5 のドラッグはスマホで使えない（指では始まらない）ので、指とマウスを同じ形で扱う自前の仕組みにした。
// - マウス: 押して 6px 動かしたら始まる
// - 指: 横に動かしたらすぐ始まる（縦は一覧のスクロールに任せる。行は touch-action: pan-y）。
//   動かさずに押し続けた（450ms）あとなら、どの向きに動かしても始まる。押し続けると行の
//   長押しメニューが出るが、動かしたら閉じる（タブの長押しからのドラッグと同じ）
// - ★端末が途中で指を取り上げた（pointercancel。iPhone の長押しなど）あとも、構えていれば
//   touch の合図で運び続ける。取り上げられると、長押しのメニューだけが出て運べなかった
// 受け手は `data-asset-drop` を付けた要素で、落とすと `ASSET_DROP_EVENT` がその要素から出る。
// `data-asset-accept`（拡張子をカンマで）があれば、合うものだけを受ける（合わなければ光らない）。
// `data-asset-zones`（from をカンマで）があれば、その種類を運んできたときは要素の上・下の端を
// 「前へ」「後ろへ」として分ける（Hierarchy の並べ替え。真ん中は「中へ」）。どこかは
// `data-asset-zone` に出し、落としたときは detail の zone で渡す
// ---------------------------------------------------------------------------

export type DraggedAsset = {
  /**
   * from が asset なら開いているプロジェクトの中のパス（`Assets/...`）、download なら落としたものの中のパス、
   * project ならそのプロジェクトの中のパス、gameobject ならシーンの物の id（GlobalObjectId）
   */
  path: string;
  name: string;
  /** どこから運んでいるか。受け手は `data-asset-from` で受けるものを決める */
  from: "asset" | "download" | "project" | "gameobject";
  /** from が project のとき、どのプロジェクトか */
  project?: string;
  /** 選んでいた物をまとめて運ぶとき、ほかの物（受け手は asset と合わせて順に扱う） */
  more?: DraggedAsset[];
};

export const ASSET_DROP_EVENT = "unibridge:asset-drop";

/** シーンに置けるアセット（Prefab とモデル）の拡張子 */
export const MODEL_ASSET_ACCEPT = "prefab,fbx,obj,blend,dae,3ds,dxf";
export const MODEL_ASSET = new RegExp(`\\.(${MODEL_ASSET_ACCEPT.replaceAll(",", "|")})$`, "i");

export type AssetDropZone = "before" | "in" | "after";

export type AssetDropDetail = {
  asset: DraggedAsset;
  clientX: number;
  clientY: number;
  /** 受け手が `data-asset-zones` で分けているとき、落とした所（無ければ "in"） */
  zone: AssetDropZone;
};

const MOUSE_START_PX = 6;
const TOUCH_HOLD_MS = 450;
const TOUCH_SLOP_PX = 10;
const TAB_HOVER_MS = 500;

function accepts(el: Element, asset: DraggedAsset): boolean {
  // 受けるところ（既定は開いているプロジェクトのアセットだけ）
  const from = (el.getAttribute("data-asset-from") ?? "asset").split(",");
  if (!from.includes(asset.from)) return false;
  // 拡張子で選ぶのはファイルだけ（シーンの物には拡張子が無い）
  if (asset.from === "gameobject") return true;
  const list = el.getAttribute("data-asset-accept");
  if (!list) return true;
  const ext = asset.name.includes(".")
    ? asset.name.slice(asset.name.lastIndexOf(".") + 1).toLowerCase()
    : "";
  return list.split(",").some((x) => x.trim().toLowerCase() === ext);
}

/** 指の下で受けられる要素（受けないものの上では null） */
function targetAt(x: number, y: number, asset: DraggedAsset): Element | null {
  // 受けないものの上なら、外側の受けるところを探す（フォルダの行 → 一覧全体）
  let el = document.elementFromPoint(x, y)?.closest("[data-asset-drop]") ?? null;
  while (el && !accepts(el, asset)) el = el.parentElement?.closest("[data-asset-drop]") ?? null;
  return el;
}

function makeGhost(asset: DraggedAsset): HTMLDivElement {
  const g = document.createElement("div");
  g.textContent = asset.more?.length ? `${asset.name} +${asset.more.length}` : asset.name;
  Object.assign(g.style, {
    position: "fixed",
    left: "0",
    top: "0",
    zIndex: "1000",
    pointerEvents: "none",
    padding: "4px 10px",
    borderRadius: "6px",
    background: "var(--panel)",
    color: "var(--foreground)",
    border: "1px solid var(--accent)",
    boxShadow: "var(--shadow)",
    font: "13px var(--font-sans, sans-serif)",
    whiteSpace: "nowrap",
    maxWidth: "60vw",
    overflow: "hidden",
    textOverflow: "ellipsis",
  } as CSSStyleDeclaration);
  document.body.appendChild(g);
  return g;
}

/** 受け手のどこに落とすか（上・下の端は前・後ろ。分けない受け手は "in"） */
function zoneAt(el: Element, y: number, asset: DraggedAsset): AssetDropZone {
  const zones = el.getAttribute("data-asset-zones");
  if (!zones || !zones.split(",").includes(asset.from)) return "in";
  const r = el.getBoundingClientRect();
  const f = (y - r.top) / Math.max(1, r.height);
  return f < 0.25 ? "before" : f > 0.75 ? "after" : "in";
}

/** 運んでいる途中のもの（新しく押したら前のものは片付ける） */
let current: (() => void) | null = null;
// 2本目の指が触れたら（2本指でなぞって選ぶ）、1本目で始めかけたドラッグはやめる
if (typeof document !== "undefined") onMultiTouch(() => current?.());

/**
 * ドラッグの元になる要素の onPointerDown から呼ぶ。asset が null なら何もしない
 * （フォルダ・プロジェクトの外のもの）
 */
export function startAssetDrag(
  e: React.PointerEvent,
  asset: DraggedAsset | null,
) {
  if (!asset || e.button !== 0) return;
  current?.();
  const touch = e.pointerType !== "mouse";
  const id = e.pointerId;
  const sx = e.clientX;
  const sy = e.clientY;
  let armed = !touch;
  let dragging = false;
  let ghost: HTMLDivElement | null = null;
  let over: Element | null = null;
  const holdTimer = touch
    ? window.setTimeout(() => (armed = true), TOUCH_HOLD_MS)
    : undefined;

  const setOver = (el: Element | null, y = 0) => {
    if (over !== el) {
      over?.removeAttribute("data-asset-over");
      over?.removeAttribute("data-asset-zone");
      over = el;
      over?.setAttribute("data-asset-over", "");
    }
    if (over) over.setAttribute("data-asset-zone", zoneAt(over, y, asset));
  };
  const begin = () => {
    dragging = true;
    // 長押しで出たメニューを閉じる（PopupMenu は Escape で閉じる）
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    ghost = makeGhost(asset);
    document.body.style.userSelect = "none";
  };
  // 運んでいる途中でタブの上にとどまったら、そのタブに切り替える（同じ帯の後ろのパネルへ運べるように。
  // VS Code・Unity と同じ）
  let hoverTab: Element | null = null;
  let tabTimer: number | undefined;
  // 自前で描いた物を入れる欄（落とし先は Inspector の全体で、欄は目印だけ持つ）。指の下の欄を光らせる
  let overField: Element | null = null;
  const setField = (el: Element | null) => {
    if (overField === el) return;
    overField?.removeAttribute("data-asset-field-over");
    overField = el;
    overField?.setAttribute("data-asset-field-over", "");
  };
  const place = (x: number, y: number) => {
    if (ghost) ghost.style.transform = `translate(${x + 12}px, ${y + 12}px)`;
    const target = targetAt(x, y, asset);
    setOver(target, y);
    const field = document.elementFromPoint(x, y)?.closest("[data-unity-drop]") ?? null;
    setField(field && target?.contains(field) ? field : null);
    const tab = document.elementFromPoint(x, y)?.closest(".dv-tab") ?? null;
    if (tab !== hoverTab) {
      hoverTab = tab;
      window.clearTimeout(tabTimer);
      if (tab && !tab.classList.contains("dv-active-tab")) {
        // dockview はタブの押し下げで切り替える（click では切り替わらない）。マウスとして送るので、
        // タブのドラッグ（指だけ）や長押しメニュー（指だけ）は始まらない
        tabTimer = window.setTimeout(() => {
          const init = { bubbles: true, cancelable: true, pointerType: "mouse", isPrimary: true, button: 0, buttons: 1 };
          tab.dispatchEvent(new PointerEvent("pointerdown", init));
          tab.dispatchEvent(new PointerEvent("pointerup", { ...init, buttons: 0 }));
        }, TAB_HOVER_MS);
      }
    }
  };
  /** 指・マウスが動いた（x, y は画面の座標）。運び始めたら true */
  const moveTo = (x: number, y: number): boolean => {
    const dx = x - sx;
    const dy = y - sy;
    const moved = Math.hypot(dx, dy);
    if (!dragging) {
      if (!armed) {
        if (moved <= TOUCH_SLOP_PX) return false;
        // 指: 押し続ける前に横へ動いたらすぐ運ぶ。縦ならスクロールに任せて降りる
        if (Math.abs(dx) > Math.abs(dy)) armed = true;
        else {
          finish();
          return false;
        }
      } else if (moved <= (touch ? TOUCH_SLOP_PX : MOUSE_START_PX)) return false;
      begin();
    }
    place(x, y);
    return true;
  };
  const onMove = (ev: PointerEvent) => {
    if (ev.pointerId !== id) return;
    if (moveTo(ev.clientX, ev.clientY)) ev.preventDefault();
  };
  /** 指が触れている点（端末に取り上げられたあとは touch の合図で追う） */
  let touchId: number | null = null;
  let lastTouch: { x: number; y: number } | null = null;
  const pickTouch = (list: TouchList): Touch | null => {
    for (const t of Array.from(list)) {
      if (touchId === null || t.identifier === touchId) return t;
    }
    return null;
  };
  const onTouchStart = (ev: TouchEvent) => {
    if (touchId === null && ev.touches.length === 1) touchId = ev.touches[0].identifier;
  };
  // 指で運んでいる間（と、構えた後）は画面を送らせない。取り上げられたあとはここで追う
  const onTouchMove = (ev: TouchEvent) => {
    if ((armed || dragging) && ev.cancelable) ev.preventDefault();
    const t = pickTouch(ev.changedTouches);
    if (!t) return;
    lastTouch = { x: t.clientX, y: t.clientY };
    if (cancelled) moveTo(t.clientX, t.clientY);
  };
  const onTouchEnd = (ev: TouchEvent) => {
    if (!cancelled) return;
    const t = pickTouch(ev.changedTouches);
    if (!t) return;
    drop(t.clientX, t.clientY, ev.type === "touchend");
    finish();
  };
  /** 端末に指を取り上げられた（この後は pointer の合図が来ない） */
  let cancelled = false;
  const drop = (x: number, y: number, ok: boolean) => {
    if (dragging && ok) {
      const target = targetAt(x, y, asset);
      if (target) {
        target.dispatchEvent(
          new CustomEvent<AssetDropDetail>(ASSET_DROP_EVENT, {
            bubbles: true,
            detail: { asset, clientX: x, clientY: y, zone: zoneAt(target, y, asset) },
          }),
        );
      }
      // 運び終えた直後の click（元の行を開く・選ぶ）は捨てる
      const swallow = (c: MouseEvent) => {
        c.stopPropagation();
        c.preventDefault();
      };
      window.addEventListener("click", swallow, { capture: true, once: true });
      window.setTimeout(
        () => window.removeEventListener("click", swallow, { capture: true }),
        0,
      );
    }
  };
  const onUp = (ev: PointerEvent) => {
    if (ev.pointerId !== id) return;
    if (ev.type === "pointercancel" && touch && (armed || dragging)) {
      // 構えた後に端末が取り上げた: touch の合図で続ける（今の位置まで追いつく）
      cancelled = true;
      if (lastTouch) moveTo(lastTouch.x, lastTouch.y);
      return;
    }
    drop(ev.clientX, ev.clientY, ev.type === "pointerup");
    finish();
  };
  const finish = () => {
    window.clearTimeout(holdTimer);
    window.clearTimeout(tabTimer);
    window.removeEventListener("pointermove", onMove, true);
    window.removeEventListener("pointerup", onUp, true);
    window.removeEventListener("pointercancel", onUp, true);
    window.removeEventListener("touchstart", onTouchStart, true);
    window.removeEventListener("touchmove", onTouchMove, true);
    window.removeEventListener("touchend", onTouchEnd, true);
    window.removeEventListener("touchcancel", onTouchEnd, true);
    setField(null);
    setOver(null);
    ghost?.remove();
    ghost = null;
    if (dragging) document.body.style.userSelect = "";
    dragging = false;
    current = null;
  };
  window.addEventListener("pointermove", onMove, true);
  window.addEventListener("pointerup", onUp, true);
  window.addEventListener("pointercancel", onUp, true);
  window.addEventListener("touchstart", onTouchStart, true);
  window.addEventListener("touchmove", onTouchMove, {
    capture: true,
    passive: false,
  });
  window.addEventListener("touchend", onTouchEnd, true);
  window.addEventListener("touchcancel", onTouchEnd, true);
  current = finish;
}

/**
 * 受け手に付ける。落ちたら onDrop を呼ぶ。返すのは callback ref（後から出てくる要素にも付く）
 */
export function useAssetDropTarget<T extends HTMLElement>(
  onDrop: (d: AssetDropDetail, target: Element) => void,
) {
  const handler = useRef(onDrop);
  useEffect(() => {
    handler.current = onDrop;
  }, [onDrop]);
  const detach = useRef<(() => void) | null>(null);
  const listen = useRef((e: Event) => {
    handler.current(
      (e as CustomEvent<AssetDropDetail>).detail,
      e.target as Element,
    );
  });
  return useCallback((el: T | null) => {
    detach.current?.();
    detach.current = null;
    if (!el) return;
    const fn = listen.current;
    el.addEventListener(ASSET_DROP_EVENT, fn);
    detach.current = () => el.removeEventListener(ASSET_DROP_EVENT, fn);
  }, []);
}
