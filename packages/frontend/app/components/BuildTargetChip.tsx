"use client";

import { useEffect, useRef, useState } from "react";
import { switchBuildTarget } from "@/lib/api";
import { useUnityParked, useUnityStatusFeed } from "@/lib/unity-status-feed";
import { useT } from "../context/LocaleContext";
import { ErrorNotice } from "./ErrorNotice";
import styles from "../ui.module.css";
import { Icon } from "./Icon";

// ---------------------------------------------------------------------------
// メニューバーの、今のビルドの送り先（PC・Android・iOS）の札。押すと切り替えを選べる。
// ★Claude がアップロードで送り先を変えたままのことがあり、どこで確かめ・戻すのかが分からなかった
//   （2026-11-13、本人の頼み）。送り先は Unity が動いている間だけ分かる（止まっていれば前に見たもの）。
// 切り替えると Unity を保存して止め、その送り先で起こし直す（初めての送り先は取り込みに時間がかかる）
// ---------------------------------------------------------------------------

type Target = "Win64" | "Android" | "iOS";

/** Unity の activeBuildTarget の名前 → こちらの名前 */
function fromUnity(name: string | null | undefined): Target | null {
  if (!name) return null;
  if (/^StandaloneWindows/.test(name)) return "Win64";
  if (name === "Android") return "Android";
  if (name === "iOS") return "iOS";
  return null;
}

const LABEL: Record<Target, string> = { Win64: "PC", Android: "Android", iOS: "iOS" };

export function BuildTargetChip() {
  const t = useT();
  const [current, setCurrent] = useState<Target | null>(null);
  const [switching, setSwitching] = useState<Target | null>(null);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  // 上限で Unity を閉じている間は切り替えられない
  const parked = useUnityParked();

  useUnityStatusFeed((st) => {
    const now = st?.state === "running" ? fromUnity(st.activeBuildTarget) : null;
    if (now) {
      setCurrent(now);
      if (switching === now) setSwitching(null);
    }
  });

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);

  const pick = async (target: Target) => {
    setOpen(false);
    if (target === current) return;
    setError(null);
    try {
      await switchBuildTarget(target);
      setSwitching(target);
    } catch (e) {
      setError(e);
    }
  };

  const shown = switching ?? current;
  return (
    <div className={styles.buildTarget} ref={rootRef}>
      <button
        type="button"
        className={styles.buildTargetChip}
        aria-haspopup="menu"
        aria-expanded={open}
        title={t("buildtarget.title")}
        disabled={parked}
        onClick={() => setOpen((o) => !o)}
      >
        {shown ? LABEL[shown] : "—"}
        {switching && <span className={styles.muted}> {t("buildtarget.switching")}</span>}
        <Icon name="chevronDown" size={12} />
      </button>
      {open && (
        <ul className={styles.buildTargetMenu} role="menu">
          {(["Win64", "Android", "iOS"] as Target[]).map((x) => (
            <li key={x}>
              <button type="button" role="menuitemradio" aria-checked={shown === x} className={styles.menuBarItem} onClick={() => void pick(x)}>
                <span className={styles.menuBarCheck} aria-hidden>
                  {shown === x && <Icon name="check" size={12} />}
                </span>
                <span className={styles.menuBarLabel}>{LABEL[x]}</span>
              </button>
            </li>
          ))}
          <li className={styles.buildTargetNote}>{t("buildtarget.note")}</li>
        </ul>
      )}
      {error !== null && (
        <div className={styles.buildTargetError}>
          <ErrorNotice error={error} />
        </div>
      )}
    </div>
  );
}
