"use client";

import { useCallback, useEffect, useRef } from "react";
import { onMultiTouch } from "./multi-select";

// ---------------------------------------------------------------------------
// アセットを Project から Hierarchy・Inspector へドラッグする（Unity と同じ）。
//
// HTML5 のドラッグはスマホで使えない（指では始まらない）ので、指とマウスを同じ形で扱う自前の仕組みにした。
// - マウス: 押して 6px 動かしたら始まる
// - 指: 動かさずに押し続け（450ms）、そのあと動かしたら始まる。それまでに動かしたら
//   一覧のスクロールに任せる。押し続けると行の長押しメニューが出るが、動かしたら閉じる
//   （タブの長押しからのドラッグと同じ）
// 受け手は `data-asset-drop` を付けた要素で、落とすと `ASSET_DROP_EVENT` がその要素から出る。
// `data-asset-accept`（拡張子をカンマで）があれば、合うものだけを受ける（合わなければ光らない）
// ---------------------------------------------------------------------------

export type DraggedAsset = {
  /** from が asset なら開いているプロジェクトの中のパス（`Assets/...`）、download なら落としたものの中のパス、project ならそのプロジェクトの中のパス */
  path: string;
  name: string;
  /** どこから運んでいるか。受け手は `data-asset-from` で受けるものを決める */
  from: "asset" | "download" | "project";
  /** from が project のとき、どのプロジェクトか */
  project?: string;
  /** 選んでいた物をまとめて運ぶとき、ほかの物（受け手は asset と合わせて順に扱う） */
  more?: DraggedAsset[];
};

export const ASSET_DROP_EVENT = "unibridge:asset-drop";

export type AssetDropDetail = {
  asset: DraggedAsset;
  clientX: number;
  clientY: number;
};

const MOUSE_START_PX = 6;
const TOUCH_HOLD_MS = 450;
const TOUCH_SLOP_PX = 10;
const TAB_HOVER_MS = 500;

function accepts(el: Element, asset: DraggedAsset): boolean {
  // 受けるところ（既定は開いているプロジェクトのアセットだけ）
  const from = (el.getAttribute("data-asset-from") ?? "asset").split(",");
  if (!from.includes(asset.from)) return false;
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

  const setOver = (el: Element | null) => {
    if (over === el) return;
    over?.removeAttribute("data-asset-over");
    over = el;
    over?.setAttribute("data-asset-over", "");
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
  const place = (x: number, y: number) => {
    if (ghost) ghost.style.transform = `translate(${x + 12}px, ${y + 12}px)`;
    setOver(targetAt(x, y, asset));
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
  const onMove = (ev: PointerEvent) => {
    if (ev.pointerId !== id) return;
    const moved = Math.hypot(ev.clientX - sx, ev.clientY - sy);
    if (!dragging) {
      if (!armed) {
        // 指: 押し続ける前に動いたら、スクロールに任せて降りる
        if (moved > TOUCH_SLOP_PX) finish();
        return;
      }
      if (moved <= (touch ? TOUCH_SLOP_PX : MOUSE_START_PX)) return;
      begin();
    }
    ev.preventDefault();
    place(ev.clientX, ev.clientY);
  };
  // 指で運んでいる間（と、押し続けて構えた後）は画面を送らせない
  const onTouchMove = (ev: TouchEvent) => {
    if (armed || dragging) ev.preventDefault();
  };
  const onUp = (ev: PointerEvent) => {
    if (ev.pointerId !== id) return;
    if (dragging && ev.type === "pointerup") {
      const target = targetAt(ev.clientX, ev.clientY, asset);
      if (target) {
        target.dispatchEvent(
          new CustomEvent<AssetDropDetail>(ASSET_DROP_EVENT, {
            bubbles: true,
            detail: { asset, clientX: ev.clientX, clientY: ev.clientY },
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
    finish();
  };
  const finish = () => {
    window.clearTimeout(holdTimer);
    window.clearTimeout(tabTimer);
    window.removeEventListener("pointermove", onMove, true);
    window.removeEventListener("pointerup", onUp, true);
    window.removeEventListener("pointercancel", onUp, true);
    window.removeEventListener("touchmove", onTouchMove, true);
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
  window.addEventListener("touchmove", onTouchMove, {
    capture: true,
    passive: false,
  });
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
