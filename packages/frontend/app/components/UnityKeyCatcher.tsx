"use client";

// Unity の絵の上の欄に打つ口。
// ★UI Toolkit の中の IMGUI（VRC の Expression Parameters の一覧など）は部品の情報が返らず絵だけなので、
//   欄を押して Unity が打てる状態になっても、打った字がどこにも入らなかった（Ctrl+A はページ全体を選んだ）。
//   絵を押したら、その点に見えない入力欄を置いて焦点を移し、打った字を Unity の窓へ送る。

import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import type { EditorWindowInputEvent } from "@unibridge/shared";
import { useT } from "../context/LocaleContext";
import { registerPendingInput } from "@/lib/pending-input";
import styles from "../ui.module.css";

/** 打った字をまとめて送るまでの間（打つたびに1件の仕事にしない） */
const FLUSH_MS = 350;
/** 1回の仕事に積めるイベントの数（backend の上限より少なく） */
const BATCH = 60;

const KEY_CODES: Record<string, string> = {
  Backspace: "Backspace",
  Delete: "Delete",
  ArrowLeft: "LeftArrow",
  ArrowRight: "RightArrow",
  ArrowUp: "UpArrow",
  ArrowDown: "DownArrow",
  Home: "Home",
  End: "End",
  Escape: "Escape",
};

export interface UnityKeyCatcherHandle {
  /** 打つのをやめる（押せない間に別の所を押した） */
  blur: () => void;
  /**
   * 絵を押した。まだ送っていない字を先に、続けて押したことを送り、焦点を移す。
   * `point` は窓の座標、`left`/`top` は入力欄を置く位置（変換の候補が出る場所。px）
   */
  press: (events: EditorWindowInputEvent[], point: { x: number; y: number }, left: number, top: number) => void;
}

export const UnityKeyCatcher = forwardRef<
  UnityKeyCatcherHandle,
  { canPress: boolean; onPress: (events: EditorWindowInputEvent[]) => unknown }
>(function UnityKeyCatcher({ canPress, onPress }, ref) {
  const t = useT();
  const input = useRef<HTMLInputElement>(null);
  const point = useRef({ x: 0, y: 0 });
  const queue = useRef<EditorWindowInputEvent[]>([]);
  /** 直前に頼んだ分。順番が入れ替わらないように、終わるまで次を送らない */
  const sending = useRef<Promise<unknown>>(Promise.resolve());
  const [queued, setQueued] = useState(0);
  const [composing, setComposing] = useState(false);
  const [at, setAt] = useState({ left: 0, top: 0 });

  const send = (events: EditorWindowInputEvent[]) => {
    sending.current = sending.current.then(() => onPress(events)).catch(() => {});
  };

  const push = (...events: EditorWindowInputEvent[]) => {
    queue.current.push(...events);
    setQueued((n) => n + 1);
  };
  // ★Unity の1文字は UTF-16 の1単位（backend も1単位で受ける）。絵文字や「𠮷」を1つの字のまま送ると、
  //   その回の分が丸ごと断られた。2単位に分けて続けて送る
  const type = (text: string) => push(...text.split("").map((c) => ({ type: "KeyDown" as const, ...point.current, character: c })));

  useEffect(() => {
    if (!canPress || queue.current.length === 0) return;
    const id = window.setTimeout(() => {
      send(queue.current.splice(0, BATCH));
      if (queue.current.length > 0) setQueued((n) => n + 1);
    }, FLUSH_MS);
    return () => window.clearTimeout(id);
    // send は描くたびに変わるので見ない
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queued, canPress]);

  // 保存・元に戻すの前に、残っている字を全部送って終わりを待つ
  const flush = useRef<() => Promise<unknown>>(() => Promise.resolve());
  useEffect(() => {
    flush.current = () => {
      while (queue.current.length > 0) send(queue.current.splice(0, BATCH));
      return sending.current;
    };
  });
  useEffect(() => registerPendingInput(() => flush.current()), []);

  useImperativeHandle(ref, () => ({
    blur() {
      input.current?.blur();
    },
    press(events, p, left, top) {
      const rest = queue.current.splice(0);
      point.current = p;
      setAt({ left, top });
      // 残りは捨てずに全部送る。押す分と合わせて1回の上限を超えないように分ける
      while (rest.length + events.length > BATCH && rest.length > 0) send(rest.splice(0, BATCH));
      send([...rest, ...events]);
      input.current?.focus({ preventScroll: true });
    },
  }));

  return (
    <input
      ref={input}
      type="text"
      // ショートカットの側は「文字を打っている欄」と数えない（Ctrl+Z・Ctrl+S はそのまま効く）
      data-unity-keys=""
      className={composing ? styles.unityKeyCatcherComposing : styles.unityKeyCatcher}
      style={at}
      aria-label={t("editor_windows.type_placeholder")}
      autoComplete="off"
      spellCheck={false}
      onCompositionStart={() => setComposing(true)}
      onCompositionEnd={(ev) => {
        setComposing(false);
        type(ev.currentTarget.value);
        ev.currentTarget.value = "";
      }}
      onInput={(ev) => {
        // 打った字・貼り付けた字。変換中の分は確定（compositionend）で送る
        if ((ev.nativeEvent as InputEvent).isComposing) return;
        if (ev.currentTarget.value) type(ev.currentTarget.value);
        ev.currentTarget.value = "";
      }}
      onKeyDown={(ev) => {
        if (ev.nativeEvent.isComposing || ev.keyCode === 229) {
          ev.stopPropagation();
          return;
        }
        if ((ev.ctrlKey || ev.metaKey) && !ev.altKey && ev.key.toLowerCase() === "a") {
          ev.preventDefault();
          ev.stopPropagation();
          push({ type: "SelectAll", ...point.current });
          return;
        }
        // ほかの Ctrl/⌘ の組み合わせは画面のショートカットとブラウザ（貼り付け）に任せる
        if (ev.ctrlKey || ev.metaKey) return;
        const p = point.current;
        if (ev.key === "Enter") {
          ev.preventDefault();
          ev.stopPropagation();
          // 本物の Enter と同じく、キーと文字 '\n' の両方を送る
          push({ type: "KeyDown", ...p, key: "Return" }, { type: "KeyDown", ...p, character: "\n" }, { type: "KeyUp", ...p, key: "Return" });
          return;
        }
        const key = KEY_CODES[ev.key];
        if (key) {
          ev.preventDefault();
          // Escape は小窓を閉じる側にも届かせる
          if (ev.key !== "Escape") ev.stopPropagation();
          else ev.currentTarget.blur();
          push({ type: "KeyDown", ...p, key });
          return;
        }
        // 字を打つキーで、下のパネルやショートカット（`/` など）が動かないようにする
        if (ev.key.length === 1) ev.stopPropagation();
      }}
    />
  );
});
