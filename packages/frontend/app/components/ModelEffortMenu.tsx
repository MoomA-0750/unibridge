"use client";

import { useEffect, useRef, useState } from "react";
import { ASSISTANT_EFFORTS, ASSISTANT_MODELS, type AssistantChoice } from "@/lib/api";
import { useT } from "../context/LocaleContext";
import { Icon } from "./Icon";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// 入力欄の下の「モデル Effort」（claude.ai と同じ形。2026-11-19、本人の頼み）。
// 押すと上に一覧を開き、モデル（既定・Opus・Fable・Sonnet・Haiku）と Effort（既定・Low〜Max）を選ぶ。
// 選んだものは端末ごとに覚え、次の発言から使う（返答中に変えたら、今の返答の区切りで Claude を起動し直す）
// ---------------------------------------------------------------------------

const KEY = "unibridge.assistant.choice";

export function readChoice(): AssistantChoice {
  try {
    const v = JSON.parse(window.localStorage.getItem(KEY) ?? "{}") as AssistantChoice;
    return {
      ...(ASSISTANT_MODELS.includes(v.model as never) ? { model: v.model } : {}),
      ...(ASSISTANT_EFFORTS.includes(v.effort as never) ? { effort: v.effort } : {}),
    };
  } catch {
    return {};
  }
}

function writeChoice(c: AssistantChoice) {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(c));
  } catch {
    // 覚えられなくても、この画面の間は効く
  }
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function ModelEffortMenu({
  choice,
  onChange,
  runningModel,
}: {
  choice: AssistantChoice;
  onChange: (c: AssistantChoice) => void;
  /** 今返答している Claude のモデル名（「Opus 5.5」など。既定を選んでいるときに見せる） */
  runningModel: string | null;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const set = (c: AssistantChoice) => {
    writeChoice(c);
    onChange(c);
  };
  const modelLabel = choice.model ? cap(choice.model) : (runningModel ?? t("assistant.model_default"));
  const effortLabel = choice.effort ? t(`assistant.effort_${choice.effort}`) : t("assistant.effort_default");

  return (
    <span className={styles.modelMenuRoot} ref={rootRef}>
      <button
        type="button"
        className={styles.modelMenuButton}
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={() => {
          setOpen((v) => !v);
        }}
      >
        <span>{modelLabel}</span>
        <span className={styles.modelMenuEffort}>{effortLabel}</span>
      </button>
      {open && (
        <div className={styles.modelMenu} role="menu" aria-label={t("assistant.model_menu")}>
          {[undefined, ...ASSISTANT_MODELS].map((m) => (
            <button
              key={m ?? "default"}
              type="button"
              role="menuitemradio"
              aria-checked={choice.model === m}
              className={styles.modelMenuItem}
              onClick={() => {
                set({ ...choice, model: m });
                setOpen(false);
              }}
            >
              <span>{m ? cap(m) : t("assistant.model_default")}</span>
              {choice.model === m && <Icon name="check" />}
            </button>
          ))}
          <div className={styles.modelMenuSeparator} role="separator" />
          {/* ★Effort を縦に開くと、パネルの上で一覧が切れた（2026-11-19）。横に並べて選ぶ */}
          <div className={styles.modelMenuEffortRow}>
            <span>Effort</span>
            <span className={styles.modelMenuEffort}>{effortLabel}</span>
          </div>
          <div className={styles.modelMenuChips} role="group" aria-label="Effort">
            {[undefined, ...ASSISTANT_EFFORTS].map((e) => (
              <button
                key={e ?? "default"}
                type="button"
                aria-pressed={choice.effort === e}
                className={styles.modelMenuChip}
                onClick={() => set({ ...choice, effort: e })}
              >
                {e ? t(`assistant.effort_${e}`) : t("assistant.effort_default")}
              </button>
            ))}
          </div>
          <div className={styles.usageNote}>{t("assistant.model_note")}</div>
        </div>
      )}
    </span>
  );
}
