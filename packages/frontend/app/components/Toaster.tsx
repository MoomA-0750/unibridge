"use client";

import { useEffect, useState } from "react";
import { TOAST_EVENT, type ToastDetail } from "@/lib/toast";
import { Icon } from "./Icon";
import styles from "../ui.module.css";

const SHOW_MS = 4500;

/** lib/toast.ts の知らせを画面の下に重ねて出す（数秒で消える。押しても消える） */
export function Toaster() {
  const [items, setItems] = useState<(ToastDetail & { id: number })[]>([]);
  useEffect(() => {
    let seq = 0;
    const on = (e: Event) => {
      const d = (e as CustomEvent<ToastDetail>).detail;
      const id = ++seq;
      setItems((prev) => [...prev.slice(-2), { ...d, id }]);
      window.setTimeout(() => setItems((prev) => prev.filter((x) => x.id !== id)), SHOW_MS);
    };
    window.addEventListener(TOAST_EVENT, on);
    return () => window.removeEventListener(TOAST_EVENT, on);
  }, []);
  if (items.length === 0) return null;
  return (
    <div className={styles.toaster} role="status" aria-live="polite">
      {items.map((x) => (
        <button
          type="button"
          key={x.id}
          className={x.kind === "error" ? styles.toastError : styles.toast}
          onClick={() => setItems((prev) => prev.filter((y) => y.id !== x.id))}
        >
          <Icon name={x.kind === "error" ? "alert" : x.kind === "ok" ? "check" : "info"} />
          <span>{x.text}</span>
        </button>
      ))}
    </div>
  );
}
