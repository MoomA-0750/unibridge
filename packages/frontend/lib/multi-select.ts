"use client";

import { useCallback, useEffect, useRef, useState } from "react";

// ---------------------------------------------------------------------------
// 一覧の複数選択（Hierarchy・Project・ファイル）。Unity・エクスプローラーと同じ押し方:
// - 押す: それだけを選ぶ（起点になる）
// - Ctrl（⌘）で押す: 足す・外す（起点になる）
// - Shift で押す: 起点からそこまでを選ぶ。起点を置いた時点で選んでいたものは残す
//   （Ctrl で足していった後に Shift で範囲を足せる。Ctrl で足した所から次の Shift の範囲が始まる）
// スマホ: 2本指で行をなぞると、なぞった範囲を選んで「選ぶ」状態に入る（iOS と同じ）。
// 「選ぶ」状態では、1本指で押すと足す・外すになる。帯（件数・すべて選択・やめる）から抜ける
// ---------------------------------------------------------------------------

/** 最後に2本以上の指が触れた時刻。長押しメニュー・ドラッグは、この直後なら始めない */
let lastMultiTouch = 0;
const multiTouchListeners = new Set<() => void>();
if (typeof document !== "undefined") {
  document.addEventListener(
    "touchstart",
    (e) => {
      if (e.touches.length < 2) return;
      lastMultiTouch = Date.now();
      for (const fn of multiTouchListeners) fn();
    },
    { capture: true, passive: true },
  );
}

/** 2本指の操作の最中か（長押しの判定が終わる頃まで含める） */
export function inMultiTouch(): boolean {
  return Date.now() - lastMultiTouch < 800;
}

/** 2本目の指が触れたら呼ぶ（1本指で始めかけたドラッグを取りやめる） */
export function onMultiTouch(fn: () => void): () => void {
  multiTouchListeners.add(fn);
  return () => multiTouchListeners.delete(fn);
}

export type ClickMods = { shift?: boolean; ctrl?: boolean };

export function modsOf(e: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }): ClickMods {
  return { shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey };
}

export type MultiSelect = {
  /** 選んでいるもの（並びは一覧の順ではなく選んだ順） */
  selected: string[];
  /** 最後に押したもの（Inspector に出す・名前を変えるなど1つだけのもの） */
  primary: string | null;
  has: (id: string) => boolean;
  /** 押した。戻り値は、選択として扱ったか（false なら呼ぶ側の普通の動き＝開くなど） */
  click: (id: string, mods: ClickMods) => boolean;
  /** それだけを選ぶ（起点も置き直す） */
  only: (id: string | null) => void;
  selectAll: () => void;
  clear: () => void;
  /** 「選ぶ」状態（スマホ。1本指で押すと足す・外す） */
  picking: boolean;
  setPicking: (v: boolean) => void;
  /** start から end までを選ぶ（2本指でなぞったとき） */
  range: (start: string, end: string) => void;
  /** これらを選ぶ（子をすべて選ぶ・選択を反転） */
  setMany: (ids: string[]) => void;
};

/**
 * @param order 見えている並び（範囲選択と「すべて選択」に使う）
 */
export function useMultiSelect(order: string[]): MultiSelect {
  const [selected, setSelected] = useState<string[]>([]);
  const [primary, setPrimary] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  /** 範囲の起点と、起点を置いた時点の選択（Shift の範囲はこれに足す） */
  const anchorRef = useRef<{ id: string; base: string[] } | null>(null);
  const orderRef = useRef(order);
  useEffect(() => {
    orderRef.current = order;
  }, [order]);

  const between = (a: string, b: string): string[] => {
    const o = orderRef.current;
    const i = o.indexOf(a);
    const j = o.indexOf(b);
    if (i < 0 || j < 0) return [b];
    return i <= j ? o.slice(i, j + 1) : o.slice(j, i + 1);
  };

  const only = useCallback((id: string | null) => {
    setSelected(id ? [id] : []);
    setPrimary(id);
    anchorRef.current = id ? { id, base: [] } : null;
  }, []);

  const click = (id: string, mods: ClickMods): boolean => {
    if (mods.shift && anchorRef.current) {
      const { base } = anchorRef.current;
      const range = between(anchorRef.current.id, id);
      setSelected([...base.filter((x) => !range.includes(x)), ...range]);
      setPrimary(id);
      return true;
    }
    if (mods.ctrl || picking) {
      const next = selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id];
      setSelected(next);
      setPrimary(next.includes(id) ? id : (next[next.length - 1] ?? null));
      anchorRef.current = { id, base: next.filter((x) => x !== id) };
      if (picking && next.length === 0) setPicking(false);
      return true;
    }
    only(id);
    return false;
  };

  const range = (start: string, end: string) => {
    const r = between(start, end);
    const base = anchorRef.current?.id === start ? anchorRef.current.base : selected.filter((x) => !r.includes(x));
    anchorRef.current = { id: start, base };
    setSelected([...base.filter((x) => !r.includes(x)), ...r]);
    setPrimary(end);
    setPicking(true);
  };

  return {
    selected,
    primary,
    has: (id) => selected.includes(id),
    click,
    only,
    selectAll: () => {
      setSelected([...orderRef.current]);
      setPicking(true);
    },
    clear: () => {
      setSelected([]);
      setPrimary(null);
      setPicking(false);
      anchorRef.current = null;
    },
    picking,
    setPicking,
    range,
    setMany: (ids) => {
      setSelected(ids);
      setPrimary(ids[ids.length - 1] ?? null);
      anchorRef.current = ids.length ? { id: ids[ids.length - 1], base: ids.slice(0, -1) } : null;
    },
  };
}

/**
 * 2本指で行をなぞって範囲を選ぶ（iOS の一覧と同じ）。行には `attr` で id を持たせる。
 * なぞっている間は画面を送らない（1本指のスクロールはそのまま）
 */
export function useTwoFingerSelect(
  attr: string,
  onRange: (start: string, end: string) => void,
): (el: HTMLElement | null) => void {
  const handler = useRef(onRange);
  useEffect(() => {
    handler.current = onRange;
  }, [onRange]);
  const attached = useRef<{ el: HTMLElement; detach: () => void } | null>(null);
  // ★なぞっている途中の状態は、付け直しても消えないようにここに持つ（呼ぶ側の ref が毎回作り直されると、
  //   選ぶたびに付け直されて、なぞり始めの行を忘れていた）
  const gesture = useRef<{ start: string | null; last: string | null }>({ start: null, last: null });
  return useCallback(
    (el: HTMLElement | null) => {
      if (attached.current?.el === el) return;
      attached.current?.detach();
      attached.current = null;
      if (!el) return;
      const g = gesture.current;
      const rowAt = (t: TouchList): string | null => {
        // 2本の指の真ん中の行（行の間・余白なら null）
        const x = (t[0].clientX + t[1].clientX) / 2;
        const y = (t[0].clientY + t[1].clientY) / 2;
        const row = document.elementFromPoint(x, y)?.closest(`[${attr}]`);
        return row && el.contains(row) ? row.getAttribute(attr) : null;
      };
      const onStart = (e: TouchEvent) => {
        if (e.touches.length !== 2) {
          g.start = null;
          return;
        }
        g.start = rowAt(e.touches);
        g.last = null;
      };
      const onMove = (e: TouchEvent) => {
        if (e.touches.length !== 2 || !g.start) return;
        // 画面の拡大・スクロールにさせない
        e.preventDefault();
        const id = rowAt(e.touches);
        if (!id || id === g.last) return;
        g.last = id;
        handler.current(g.start, id);
      };
      const onEnd = (e: TouchEvent) => {
        if (e.touches.length < 2) g.start = null;
      };
      el.addEventListener("touchstart", onStart, { passive: true });
      el.addEventListener("touchmove", onMove, { passive: false });
      el.addEventListener("touchend", onEnd, { passive: true });
      el.addEventListener("touchcancel", onEnd, { passive: true });
      attached.current = {
        el,
        detach: () => {
          el.removeEventListener("touchstart", onStart);
          el.removeEventListener("touchmove", onMove);
          el.removeEventListener("touchend", onEnd);
          el.removeEventListener("touchcancel", onEnd);
        },
      };
    },
    [attr],
  );
}
