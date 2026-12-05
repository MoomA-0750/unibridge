"use client";

import dynamic from "next/dynamic";
import { useContext, useEffect, useRef, useState } from "react";
import { MessageProcessor, STRICT_VALIDATION } from "@a2ui/web_core";
import { basicCatalog, injectBasicCatalogStyles, setMarkdownRenderer } from "@a2ui/web_core/catalogs/basic/v1";
import { A2uiSurface } from "@a2ui/react";
import { renderMarkdown } from "@a2ui/markdown-it";
import { ChoicesHostContext } from "./ChoicesCard";
import styles from "../ui.module.css";
import { useLocale } from "../context/LocaleContext";
import type { MessageKey, MessageParams } from "@/lib/i18n";

// ---------------------------------------------------------------------------
// 【試作・併用】A2UI 1.0 で描く場面。返答の ```unibridge-a2ui の塊（createSurface 1 件の JSON）から出す。
// 既存の unibridge-values / unibridge-choices は置き換えない（併用の 1 場面だけ。a2ui-lab の docs/decisions.md）。
//
// ★ここが信頼境界: Claude の出力は、許可した部品・許可した action だけ通す。
//   - 部品は ALLOWED_COMPONENTS（Image・Video・Modal などは外す）
//   - action は event "send" だけ。押すと context を「自分の発言」として送る（ChoicesCard と同じ。
//     Unity への書き込みは起きない。書き込みは今までどおりの確認つきの道具が行う）
//   - @call は書式整形・検証用の関数だけ（openUrl は不可）
//   - 構造・参照・型の検証は公式の MessageProcessor（STRICT）に任せる
// ★書きかけの間は null（親が閉じ待ちにする）。検証に落ちたら理由つきで文字として出す
// ---------------------------------------------------------------------------

const CATALOG_ID = "https://unibridge.local/catalogs/a2ui-trial-v1.json";
const ALLOWED_COMPONENTS = ["Text", "Column", "Row", "Card", "Divider", "List", "Button", "CheckBox", "ChoicePicker", "Slider", "TextField"];
const ALLOWED_CALLS = ["formatString", "formatNumber", "required", "length", "numeric"];
const MAX_COMPONENTS = 60;

type Json = unknown;
type Created = { version: "1.0"; createSurface: { surfaceId: string; catalogId: string; components: Array<Record<string, unknown>>; dataModel?: unknown; sendDataModel?: boolean } };

let initialized = false;
function initOnce() {
  if (initialized) return;
  initialized = true;
  injectBasicCatalogStyles();
  setMarkdownRenderer(renderMarkdown);
}

function makeCatalog() {
  return basicCatalog.derive({ catalogId: CATALOG_ID, components: ALLOWED_COMPONENTS });
}

function walk(v: Json, fn: (v: Json) => void) {
  fn(v);
  if (Array.isArray(v)) v.forEach((x) => walk(x, fn));
  else if (v && typeof v === "object") Object.values(v as object).forEach((x) => walk(x, fn));
}

export type A2uiSpec = { created: Created };

/** 塊を読んで検査する。形が違えば { error }。書きかけ（JSON として読めない）は null */
export type A2uiSpecError = { error: { key: MessageKey; params?: MessageParams } };
const err = (key: MessageKey, params?: MessageParams): A2uiSpecError => ({ error: { key, params } });

export function parseA2uiSpec(text: string): A2uiSpec | A2uiSpecError | null {
  let raw: Json;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  const messages = Array.isArray(raw) ? raw : [raw];
  if (messages.length !== 1) return err("a2ui.error.one_surface");
  const m = messages[0] as Partial<Created> | undefined;
  const cs = m?.createSurface;
  if (!cs || m?.version !== "1.0") return err("a2ui.error.version");
  if (!Array.isArray(cs.components) || cs.components.length === 0) return err("a2ui.error.no_components");
  if (cs.components.length > MAX_COMPONENTS) return err("a2ui.error.too_many", { max: MAX_COMPONENTS });
  for (const c of cs.components) {
    const name = String(c?.component);
    if (!ALLOWED_COMPONENTS.includes(name)) return err("a2ui.error.component", { name });
    if (name === "Button" && c.action) {
      const ev = (c.action as { event?: { name?: string } }).event;
      if (!ev) return err("a2ui.error.event_only");
      if (ev.name !== "send") return err("a2ui.error.action", { name: String(ev.name) });
    }
  }
  let bad: string | null = null;
  walk(cs.components, (v) => {
    if (v && typeof v === "object" && "@call" in v && !ALLOWED_CALLS.includes(String((v as Record<string, unknown>)["@call"]))) {
      bad = String((v as Record<string, unknown>)["@call"]);
    }
  });
  if (bad) return err("a2ui.error.function", { name: bad });
  const created: Created = {
    version: "1.0",
    createSurface: { surfaceId: `a2ui-${Math.random().toString(36).slice(2, 8)}`, catalogId: CATALOG_ID, sendDataModel: false, components: cs.components, dataModel: cs.dataModel },
  };
  // 構造・参照・型の検証（公式の実装）。描画に使う processor とは別に 1 回通す
  const proc = new MessageProcessor([makeCatalog()], undefined, { validationConfig: STRICT_VALIDATION, version: "1.0" });
  const errs = proc.processMessagesWithErrors([created]);
  if (errs.length) return err("a2ui.error.invalid", { detail: errs.map((e) => `${e.error.code}: ${e.error.message}`).join(" / ").slice(0, 400) });
  return { created };
}

/** event の context を自分の発言にする: text があればそれ、無ければ「名前: 値」の行 */
function utterance(context: Record<string, unknown> | undefined): string {
  if (!context) return "";
  if (typeof context.text === "string") return context.text;
  return Object.entries(context)
    .map(([k, v]) => `${k}: ${typeof v === "object" ? JSON.stringify(v) : String(v)}`)
    .join("\n");
}

function A2uiCardInner({ spec }: { spec: A2uiSpec }) {
  const host = useContext(ChoicesHostContext);
  const hostRef = useRef(host);
  useEffect(() => {
    hostRef.current = host;
  }, [host]);
  const [sent, setSent] = useState(false);
  // 押したときだけ hostRef を読む（描画中には読まない）。lint は引数に ref を渡す形を一律に疑うため外す
  // eslint-disable-next-line react-hooks/refs
  const [surface] = useState(() => {
    initOnce();
    const proc = new MessageProcessor([makeCatalog()], async (action: { name?: string; context?: Record<string, unknown> }) => {
      if (action?.name !== "send") return;
      const text = utterance(action.context).trim();
      const h = hostRef.current;
      if (!text || !h || !h.answerable) return;
      setSent(true);
      h.send(text);
    });
    proc.processMessagesWithErrors([spec.created]);
    return proc.getSurfaces().get(spec.created.createSurface.surfaceId) ?? null;
  });
  if (!surface) return null;
  const locked = sent || (host !== null && !host.answerable);
  return (
    <div className={styles.a2uiCard} style={locked ? { opacity: 0.6, pointerEvents: "none" } : undefined} aria-disabled={locked}>
      {/* web_core と react の型が zod の版違いで合わない（実体は同じ）。試作のため any で渡す */}
      {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
      <A2uiSurface surface={surface as any} />
    </div>
  );
}

// ★@a2ui/react の A2uiSurface は useSyncExternalStore に getServerSnapshot が無く、SSR で 500 になる
//   （Next では実測。a2ui-lab/docs/decisions.md）。サーバーでは描かず、ブラウザだけで描く
export const A2uiCard = dynamic(() => Promise.resolve(A2uiCardInner), { ssr: false });

export function A2uiError({ error }: { error: A2uiSpecError["error"] }) {
  const { t } = useLocale();
  return <p className={styles.mdP}>{t("a2ui.error.cannot_show", { message: t(error.key, error.params) })}</p>;
}
