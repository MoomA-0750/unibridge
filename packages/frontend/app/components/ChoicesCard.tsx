"use client";

import { createContext, useContext, useState } from "react";
import { useT } from "../context/LocaleContext";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// Claude の返答に埋める「選択肢」。返答の ```unibridge-choices の塊（JSON）から出す:
//   {"question":"…","options":[{"label":"…","description":"…","recommended":true}],"multiple":false}
//
// 押すと、その選択肢を自分の発言として送る（Claude のアプリの選択肢と同じ）。複数選べる問いは、
// 選んでから「送る」。「その他」は入力欄に移って自分で書く。
// ★答えたあと（この返答の次に自分の発言がある）は押せなくし、選んだものに印を付ける。
//   古い返答の選択肢を押して、話の流れと関係の無い発言を送らないため
// ---------------------------------------------------------------------------

export type ChoiceOption = { label: string; description?: string; recommended?: boolean };
export type ChoicesSpec = { question?: string; options: ChoiceOption[]; multiple?: boolean };

/** パネルが渡す口（送る・入力欄へ移る）と、この返答が答えられる状態か */
export type ChoicesHost = {
  send: (text: string) => void;
  focusInput: (prefill?: string) => void;
  /** この返答が最後で、まだ答えていない */
  answerable: boolean;
  /** この返答の次の自分の発言（答えた選択肢に印を付ける） */
  answer: string | null;
};

export const ChoicesHostContext = createContext<ChoicesHost | null>(null);

export function parseChoicesSpec(text: string): ChoicesSpec | null {
  try {
    const raw = JSON.parse(text) as Partial<ChoicesSpec>;
    const options = (Array.isArray(raw.options) ? raw.options : [])
      .map((o) => (typeof o === "string" ? { label: o } : o))
      .filter((o): o is ChoiceOption => !!o && typeof o.label === "string" && o.label.trim() !== "")
      .slice(0, 8);
    if (options.length < 2) return null;
    return { question: typeof raw.question === "string" ? raw.question : undefined, options, multiple: raw.multiple === true };
  } catch {
    return null;
  }
}

export function ChoicesCard({ spec }: { spec: ChoicesSpec }) {
  const t = useT();
  const host = useContext(ChoicesHostContext);
  const [picked, setPicked] = useState<string[]>([]);
  const [sent, setSent] = useState(false);
  const live = !!host?.answerable && !sent;
  // 答えた文に含まれる選択肢（複数選んだときは「、」で並べて送る）
  const answered = (label: string) => !!host?.answer && host.answer.split(/[、,\n]/).map((s) => s.trim()).includes(label);

  const sendOne = (label: string) => {
    if (!live || !host) return;
    setSent(true);
    host.send(label);
  };

  return (
    <section className={styles.choicesCard} aria-label={spec.question ?? t("choices.label")}>
      {spec.question && <p className={styles.choicesQuestion}>{spec.question}</p>}
      <div className={styles.choicesList} role={spec.multiple ? "group" : undefined}>
        {spec.options.map((o) => {
          const on = spec.multiple ? picked.includes(o.label) : false;
          const chosen = answered(o.label);
          return (
            <button
              key={o.label}
              type="button"
              className={`${styles.choicesOption} ${on || chosen ? styles.choicesOptionOn : ""}`}
              disabled={!live}
              aria-pressed={spec.multiple ? on : undefined}
              onClick={() =>
                spec.multiple
                  ? setPicked((p) => (p.includes(o.label) ? p.filter((x) => x !== o.label) : [...p, o.label]))
                  : sendOne(o.label)
              }
            >
              <span className={styles.choicesLabel}>
                {o.label}
                {o.recommended && <span className={styles.choicesBadge}>{t("choices.recommended")}</span>}
              </span>
              {o.description && <span className={styles.choicesDesc}>{o.description}</span>}
            </button>
          );
        })}
      </div>
      {live && (
        <div className={styles.choicesFoot}>
          {spec.multiple && (
            <button
              type="button"
              className={styles.uploadButton}
              disabled={!picked.length}
              onClick={() => {
                setSent(true);
                host?.send(picked.join("、"));
              }}
            >
              {t("assistant.send")}
            </button>
          )}
          <button type="button" className={styles.choicesOther} onClick={() => host?.focusInput()}>
            {t("choices.other")}
          </button>
        </div>
      )}
    </section>
  );
}
