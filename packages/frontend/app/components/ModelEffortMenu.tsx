"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ASSISTANT_EFFORTS, ASSISTANT_MODELS, ASSISTANT_MODES, fetchAssistantDefaults, fetchAssistantModels, type AssistantAgent, type AssistantModels, type AssistantChoice, type AssistantMode } from "@/lib/api";
import type { MessageKey } from "@/lib/i18n";
import { useT } from "../context/LocaleContext";
import { Icon } from "./Icon";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// 入力欄の下の「モデル Effort」（claude.ai と同じ形。2026-11-19、本人の頼み）。
// 押すと上に一覧を開き、モデル（Opus・Fable・Sonnet・Haiku）と Effort（Low〜Max）を選ぶ。既定の項目には薄く「既定」と添える。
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

type Model = (typeof ASSISTANT_MODELS)[number];
type Effort = (typeof ASSISTANT_EFFORTS)[number];

/** 別名が今指すモデルの名前（Claude Code の別名は、その系列の最新を指す） */
const MODEL_NAMES: Record<Model, string> = { opus: "Opus 5.5", fable: "Fable 5.2", sonnet: "Sonnet 5.5", haiku: "Haiku 5.5" };

/** 別名か id（claude-opus-5-5・opus[1m] など）から系列の別名を引く */
function aliasOf(model: string | null | undefined): Model | null {
  const m = (model ?? "").toLowerCase();
  return ASSISTANT_MODELS.find((a) => m.includes(a)) ?? null;
}

/**
 * Effort を選んでいないとき、Claude Code が使う Effort。モデルで決まる（Claude Code の文書の model-config の
 * 「Default」: Fable 5.2・Opus 5.5・Sonnet 5.5・Haiku 5.5 は medium、Opus 4.7 は xhigh、ほかは high）。
 * 設定の effortLevel があればそれ。ただし Opus 5.5 には、利用者の設定の effortLevel は効かない（同じ文書）。
 * modelId は返答している Claude のモデルの id（無ければ別名。別名は今どれも 5 系を指す）
 */
function defaultEffort(modelId: string | undefined, settingsEffort: Effort | null): Effort {
  const id = (modelId ?? "").toLowerCase();
  const opus55 = /opus(-5-5)?$|opus-5-5|^opus/.test(id) && !/opus-4/.test(id);
  if (settingsEffort && !opus55) return settingsEffort;
  if (/opus-4-7/.test(id)) return "xhigh";
  if (!id || /(opus|sonnet|haiku)(-5|$)|fable/.test(id)) return "medium";
  return "high";
}

export function ModelEffortMenu({
  choice,
  onChange,
  runningModel,
  agent,
  agentModel,
  onAgentModel,
}: {
  choice: AssistantChoice;
  onChange: (c: AssistantChoice) => void;
  /** 今返答している Claude のモデルの id（claude-opus-5-5 など。名前と Effort の既定を決めるため） */
  runningModel?: string;
  agent: AssistantAgent;
  agentModel: string;
  onAgentModel: (agent: AssistantAgent, model: string) => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [catalog, setCatalog] = useState<AssistantModels | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    if (!open) return;
    let alive = true;
    setLoading(true);
    fetchAssistantModels().then((models) => {
      if (alive) setCatalog(models);
    }).catch(() => {
      if (alive) setCatalog((previous) => ({
        codex: previous?.codex ?? [], agy: previous?.agy ?? [],
        status: { codex: "unavailable", agy: "unavailable" },
        cached: { codex: !!previous?.codex.length, agy: !!previous?.agy.length },
      }));
    }).finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [open, refresh]);
  // ★上に開くメニューが、狭いパネルでは画面上のメニューバーの下に隠れて、上の項目を選べなかった（2026-11-19 の点検）。
  //   開くときに、ボタンの上からメニューバーの下までの高さに収め、はみ出す分は中でスクロールする
  const [maxH, setMaxH] = useState<number | undefined>(undefined);
  useLayoutEffect(() => {
    if (!open || !rootRef.current) return;
    const top = rootRef.current.getBoundingClientRect().top;
    const bar = document.querySelector('[class*="ui_header__"]')?.getBoundingClientRect().bottom ?? 0;
    setMaxH(Math.max(160, top - Math.max(bar, 0) - 16));
  }, [open]);
  const [defaults, setDefaults] = useState<{ model: string | null; effort: Effort | null } | null>(null);
  const rootRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let alive = true;
    fetchAssistantDefaults()
      .then((d) => alive && setDefaults({ model: d.model, effort: d.effort ?? null }))
      .catch(() => alive && setDefaults({ model: null, effort: null }));
    return () => {
      alive = false;
    };
  }, []);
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
  // ★「既定」を1つの選択肢にせず、既定に当たる項目の後ろに薄い字で「既定」と添える。下の表示には「既定」と出さず、
  //   今使うモデルと Effort の名前を出す（「Default model」「Default」ではどれか分からなかった。2026-11-19、本人の指摘）
  const defaultModel: Model = aliasOf(defaults?.model) ?? "opus";
  const model: Model = choice.model ?? defaultModel;
  const runningAlias = aliasOf(runningModel);
  const nameOf = (m: Model) => MODEL_NAMES[m];
  const modelId = runningAlias === model ? runningModel : model;
  const effortDefault = defaultEffort(modelId, defaults?.effort ?? null);
  const effort: Effort = choice.effort ?? effortDefault;
  const tag = <span className={styles.modelMenuDefaultTag}>{t("assistant.default_tag")}</span>;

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
        <span>{agent === "claude" ? `Claude · ${nameOf(model)}` : `${agent === "codex" ? "Codex" : "Antigravity"} · ${catalog?.[agent].find((x) => x.id === agentModel)?.name ?? (agentModel || t("assistant.model_default"))}`}</span>
        {agent === "claude" && <span className={styles.modelMenuEffort}>{t(`assistant.effort_${effort}`)}</span>}
        <Icon name="chevronDown" size={12} />
      </button>
      {open && (
        <div className={styles.modelMenu} role="menu" aria-label={t("assistant.model_menu")} style={maxH ? { maxHeight: maxH } : undefined}>
          <div className={styles.modelMenuEffortRow}>Claude Code</div>
          {ASSISTANT_MODELS.map((m) => (
            <button
              key={m}
              type="button"
              role="menuitemradio"
              aria-checked={agent === "claude" && model === m}
              className={styles.modelMenuItem}
              onClick={() => {
                // 既定と同じものを選んだら「選んでいない」に戻す（既定が変われば付いていく）
                set({ ...choice, model: m === defaultModel ? undefined : m });
                onAgentModel("claude", "");
                setOpen(false);
              }}
            >
              <span>
                {nameOf(m)}
                {m === defaultModel && tag}
              </span>
              {agent === "claude" && model === m && <Icon name="check" />}
            </button>
          ))}
          {(["codex", "agy"] as const).map((provider) => (
            <div key={provider}>
              <div className={styles.modelMenuSeparator} role="separator" />
              <div className={styles.modelMenuEffortRow}>{provider === "codex" ? "Codex" : "Antigravity"}</div>
              {[{ id: "", name: t("assistant.model_default") }, ...(catalog?.[provider] ?? [])].map((entry) => (
                <button key={entry.id} type="button" role="menuitemradio" aria-checked={agent === provider && agentModel === entry.id} className={styles.modelMenuItem} onClick={() => { onAgentModel(provider, entry.id); setOpen(false); }}>
                  <span>{entry.name}</span>{agent === provider && agentModel === entry.id && <Icon name="check" />}
                </button>
              ))}
              {catalog && (catalog.status?.[provider] === "auth_required" || catalog.status?.[provider] === "unavailable" || catalog[provider].length === 0) && (
                <div className={styles.usageNote} role="status">
                  {t(catalog.status?.[provider] === "auth_required" ? "assistant.models_auth_required" : "assistant.models_unavailable")}
                  {provider === "agy" && catalog.status?.agy === "auth_required" && <div>{t("assistant.agy_login_hint")}</div>}
                  {catalog.cached?.[provider] && <div>{t("assistant.models_cached")}</div>}
                </div>
              )}
            </div>
          ))}
          <button type="button" role="menuitem" className={styles.modelMenuItem} disabled={loading} onClick={() => setRefresh((v) => v + 1)}>
            {t(loading ? "assistant.models_loading" : "assistant.models_refresh")}
          </button>
          {agent === "claude" && <>
          <div className={styles.modelMenuSeparator} role="separator" />
          {/* ★Effort を縦に開くと、パネルの上で一覧が切れた（2026-11-19）。横に並べて選ぶ */}
          <div className={styles.modelMenuEffortRow}>
            <span>Effort</span>
          </div>
          <div className={styles.modelMenuChips} role="group" aria-label="Effort">
            {ASSISTANT_EFFORTS.map((e) => (
              <button
                key={e}
                type="button"
                aria-pressed={effort === e}
                className={styles.modelMenuChip}
                onClick={() => set({ ...choice, effort: e === effortDefault ? undefined : e })}
              >
                {t(`assistant.effort_${e}`)}
                {e === effortDefault && tag}
              </button>
            ))}
          </div>
          <div className={styles.usageNote}>{t("assistant.model_note")}</div>
          </>}
        </div>
      )}
    </span>
  );
}

/**
 * 入力欄の下の許可のモード。★ここだけ選択欄（システムのメニュー）を使っていて、隣のモデルのメニューと見た目が
 * 違った（2026-11-19、本人の指摘）。同じ形のメニューにする
 */
export function ModeMenu({ mode, onChange }: { mode: AssistantMode; onChange: (m: AssistantMode) => void }) {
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
  return (
    <span className={styles.modelMenuRoot} ref={rootRef}>
      <button
        type="button"
        className={styles.modelMenuButton}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label={`${t("assistant.mode.label")}: ${t(`assistant.mode.${mode}` as MessageKey)}`}
        onClick={() => setOpen((v) => !v)}
      >
        <span>{t(`assistant.mode.${mode}` as MessageKey)}</span>
        <Icon name="chevronDown" size={12} />
      </button>
      {open && (
        <div className={`${styles.modelMenu} ${styles.modeMenu}`} role="menu" aria-label={t("assistant.mode.label")}>
          {ASSISTANT_MODES.map((m) => (
            <button
              key={m}
              type="button"
              role="menuitemradio"
              aria-checked={mode === m}
              className={styles.modelMenuItem}
              onClick={() => {
                onChange(m);
                setOpen(false);
              }}
            >
              <span>{t(`assistant.mode.${m}` as MessageKey)}</span>
              {mode === m && <Icon name="check" />}
            </button>
          ))}
        </div>
      )}
    </span>
  );
}
