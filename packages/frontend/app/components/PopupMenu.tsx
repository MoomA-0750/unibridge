"use client";

import { createPortal } from "react-dom";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import styles from "../ui.module.css";
import { Icon } from "./Icon";
import { inMultiTouch } from "@/lib/multi-select";

// ---------------------------------------------------------------------------
// 右クリック（タッチでは長押し）や「＋」「⋮」で出す小さなメニュー。
//
// ★タッチだけで使えるようにする。下の階層はその場で下に開く（横に出すと画面の外に出る）。
//   外を押す・Esc で閉じる。
// ---------------------------------------------------------------------------

export type PopupItem = {
  key: string;
  label: string;
  onSelect?: () => void;
  children?: PopupItem[];
  disabled?: boolean;
  /** 前の項目との間に区切り線を引く */
  separator?: boolean;
  /** 選ばれている印 */
  checked?: boolean;
  /** 名前の前に出す絵（パネルの種類など） */
  icon?: React.ReactNode;
  /** 押してもメニューを閉じない（「本当に消す」の確認など） */
  keepOpen?: boolean;
  /** 右に出すキー（Unity と同じショートカット） */
  shortcut?: string;
  /**
   * 名前の右に並べる小さなボタン（文字の大きさの「−」「今の値」「＋」など）。
   * これがある項目は行そのものは押せず、ボタンだけが押せる。押してもメニューは閉じない
   */
  inline?: PopupInlineButton[];
};

export type PopupInlineButton = {
  key: string;
  /** 読み上げ・指を置いたときの名前 */
  label: string;
  /** 見える中身（アイコンや「100%」） */
  content: React.ReactNode;
  onSelect: () => void;
  disabled?: boolean;
  /** 今の値を出すボタン（押せないときも薄くしない） */
  value?: boolean;
};

function Items({ items, onDone }: { items: PopupItem[]; onDone: () => void }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <ul className={styles.menuBarList} role="menu">
      {items.map((it) => {
        const hasChildren = (it.children?.length ?? 0) > 0;
        const lead = it.icon ?? (
          <span className={styles.menuBarCheck} aria-hidden>
            {it.checked && <Icon name="check" size={12} />}
          </span>
        );
        if (it.inline) {
          // ★行は押せない。名前と、右に並べたボタン（それぞれが menuitem）
          return (
            <li key={it.key} role="none" className={it.separator ? styles.menuBarSeparated : undefined}>
              <div role="group" aria-label={it.label} className={styles.menuInlineRow}>
                {lead}
                <span className={styles.menuBarLabel}>{it.label}</span>
                {it.inline.map((b) => (
                  <button
                    key={b.key}
                    type="button"
                    role="menuitem"
                    aria-label={b.label}
                    title={b.label}
                    className={b.value ? styles.menuInlineValue : styles.menuInlineButton}
                    disabled={b.disabled}
                    onClick={b.onSelect}
                  >
                    {b.content}
                  </button>
                ))}
              </div>
            </li>
          );
        }
        return (
          <li key={it.key} role="none" className={it.separator ? styles.menuBarSeparated : undefined}>
            <button
              type="button"
              role="menuitem"
              className={styles.menuBarItem}
              disabled={it.disabled}
              onClick={() => {
                if (hasChildren) {
                  setOpen((o) => (o === it.key ? null : it.key));
                  return;
                }
                it.onSelect?.();
                if (!it.keepOpen) onDone();
              }}
            >
              {/* 絵のある項目は、印の欄の代わりに絵を出す（左の空きを二重にしない） */}
              {lead}
              <span className={styles.menuBarLabel}>{it.label}</span>
              {it.shortcut && <kbd className={styles.menuBarShortcut}>{it.shortcut}</kbd>}
              {hasChildren && <Icon name={open === it.key ? "chevronDown" : "chevronRight"} size={12} />}
            </button>
            {hasChildren && open === it.key && (
              <div className={styles.menuBarSubInline}>
                <Items items={it.children!} onDone={onDone} />
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function PopupMenu({
  items,
  x,
  y,
  onClose,
  alignRight = false,
}: {
  items: PopupItem[];
  /** 出す位置（画面の座標）。画面からはみ出す分は内側へ寄せる */
  x: number;
  y: number;
  onClose: () => void;
  /** x をメニューの右端にする（帯の右端の「⋮」から左下へ開く） */
  alignRight?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const left = Math.max(8, Math.min(alignRight ? x - r.width : x, window.innerWidth - r.width - 8));
    const top = Math.max(8, Math.min(y, window.innerHeight - r.height - 8));
    if (left !== pos.left || top !== pos.top) setPos({ left, top });
    // 開いた位置が変わったときだけ寄せ直す（下の階層を開いて伸びた分は、中で送る）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [x, y]);

  // ★下の階層を開いて横に広がったら、右へはみ出さないよう左へ寄せ直す（縦は中で送るので動かさない）。
  //   開いたときに1回測るだけだったので、スマホでは広がった分が画面の外へ出た
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const width = el.offsetWidth;
      setPos((prev) => {
        const left = Math.max(8, Math.min(alignRight ? x - width : x, window.innerWidth - width - 8));
        return left === prev.left ? prev : { ...prev, left };
      });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [x, alignRight]);

  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    // 開いた押下そのもので閉じないよう、次の押下から見る
    const timer = window.setTimeout(() => document.addEventListener("pointerdown", onDown), 0);
    document.addEventListener("keydown", onKey);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  // ★body の直下に出す。パネルの帯の中（dockview の見出し）に置くと、帯が基準になって位置がずれ、
  //   長い一覧（パネルを足す「＋」）の上の方が画面の見出しの下に隠れて押せなかった
  return createPortal(
    <div ref={ref} className={styles.popupMenu} style={{ left: pos.left, top: pos.top }}>
      <Items items={items} onDone={onClose} />
    </div>,
    document.body,
  );
}

/**
 * 右クリックと長押しを「メニューを開く」にまとめる。
 * 長押しは 500ms、指が 10px 以上動いたら（スクロール）取りやめる
 */
export function useContextMenuTrigger(open: (x: number, y: number) => void) {
  const timer = useRef<number | undefined>(undefined);
  const start = useRef<{ x: number; y: number } | null>(null);
  const fired = useRef(false);

  const cancel = () => {
    window.clearTimeout(timer.current);
    start.current = null;
  };

  return {
    onContextMenu: (e: React.MouseEvent) => {
      e.preventDefault();
      open(e.clientX, e.clientY);
    },
    onPointerDown: (e: React.PointerEvent) => {
      fired.current = false;
      if (e.pointerType !== "touch") return;
      start.current = { x: e.clientX, y: e.clientY };
      const { clientX, clientY } = e;
      timer.current = window.setTimeout(() => {
        // 2本指でなぞって選んでいる最中は開かない
        if (inMultiTouch()) return;
        fired.current = true;
        open(clientX, clientY);
      }, 500);
    },
    onPointerMove: (e: React.PointerEvent) => {
      const s = start.current;
      if (s && Math.hypot(e.clientX - s.x, e.clientY - s.y) > 10) cancel();
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
    /** 長押しでメニューを開いたあとの「指を離した押下」は、選択として扱わない */
    consumedLongPress: () => {
      const f = fired.current;
      fired.current = false;
      return f;
    },
  };
}
