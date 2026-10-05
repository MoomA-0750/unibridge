"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  cancelAssistant,
  fetchAssistant,
  resetAssistant,
  type AssistantMessage as Message,
  type AssistantToolCall as ToolCall,
} from "@/lib/api";
import { streamSSE } from "@/lib/sse";
import { notifyUnityContentChanged } from "@/lib/events";
import { useHistory } from "../context/HistoryContext";
import { useT } from "../context/LocaleContext";
import type { MessageKey } from "@/lib/i18n";
import { ErrorNotice } from "./ErrorNotice";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// 「Claude」パネル。開いている Unity プロジェクトについて Claude Code に聞く・頼む。
//
// 中身は backend の `assistant/claude.ts`。Claude が Unity を変える道具はどれも
// unibridge の仕事の列を通るので、操作履歴に載る（History パネルから戻せる）。
// ---------------------------------------------------------------------------

/** シーンを変える道具。使われたら Hierarchy と履歴を取り直す */
const CHANGING = new Set([
  "set_property",
  "add_prefab",
  "delete_gameobject",
  "remove_component",
  "run_menu_item",
  "save_scene",
]);

/** 道具の名前を、画面で読める言葉にする（知らないものは名前のまま） */
function toolKey(name: string): MessageKey | null {
  const short = name.replace(/^mcp__unibridge__/, "");
  switch (short) {
    case "get_status":
    case "list_scenes":
    case "list_prefabs":
    case "get_hierarchy":
    case "get_inspector":
    case "set_property":
    case "add_prefab":
    case "delete_gameobject":
    case "remove_component":
    case "list_menu_items":
    case "run_menu_item":
    case "save_scene":
    case "list_history":
    case "Read":
    case "Glob":
    case "Grep":
      return `assistant.tool.${short}` as MessageKey;
    default:
      return null;
  }
}

/** 道具を探すための内部の呼び出し。利用者に見せる意味が無い */
const HIDDEN_TOOLS = new Set(["ToolSearch"]);

function ToolLine({ tool, finished }: { tool: ToolCall; finished: boolean }) {
  const t = useT();
  const key = toolKey(tool.name);
  const detail = tool.summary.includes(": ") ? tool.summary.slice(tool.summary.indexOf(": ") + 2) : "";
  return (
    <li className={tool.ok === false ? styles.assistantToolBad : styles.assistantTool}>
      {/* 返答が終わっても結果の無い道具は、止めたので最後まで行かなかったもの */}
      <span aria-hidden>{tool.ok === undefined ? (finished ? "–" : "…") : tool.ok ? "✓" : "✕"}</span>{" "}
      {key ? t(key) : tool.name}
      {detail && <span className={styles.muted}> {detail}</span>}
    </li>
  );
}

function MessageView({ message, finished }: { message: Message; finished: boolean }) {
  const t = useT();
  if (message.role === "user") {
    return <div className={styles.assistantUser}>{message.text}</div>;
  }
  const tools = (message.tools ?? []).filter((x) => !HIDDEN_TOOLS.has(x.name));
  return (
    <div className={styles.assistantReply}>
      {tools.length > 0 && (
        <ul className={styles.assistantTools}>
          {tools.map((tool) => (
            <ToolLine key={tool.id} tool={tool} finished={finished} />
          ))}
        </ul>
      )}
      {message.text && <div className={styles.assistantText}>{message.text}</div>}
      {message.error && (
        <p className={message.error === "cancelled" ? styles.muted : styles.menuResultBad}>
          {message.error === "cancelled" ? t("assistant.cancelled") : t("assistant.failed", { detail: message.error })}
        </p>
      )}
    </div>
  );
}

export function AssistantPanel() {
  const t = useT();
  const { bumpHistory } = useHistory();
  const [messages, setMessages] = useState<Message[] | null>(null);
  const [draft, setDraft] = useState("");
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const endRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetchAssistant();
      setMessages(res.messages);
      setRunning(res.running);
    } catch (e) {
      setError(e);
      setMessages([]);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  // 新しい行が来たら一番下を見せる
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [messages]);

  /** 返答中の最後の吹き出しを書き換える */
  const updateLast = (fn: (m: Message) => Message) =>
    setMessages((prev) => {
      if (!prev || prev.length === 0) return prev;
      const next = [...prev];
      next[next.length - 1] = fn(next[next.length - 1]);
      return next;
    });

  const send = async () => {
    const text = draft.trim();
    if (!text || running) return;
    setDraft("");
    setError(null);
    setRunning(true);
    const now = new Date().toISOString();
    setMessages((prev) => [
      ...(prev ?? []),
      { role: "user", text, at: now },
      { role: "assistant", text: "", tools: [], at: now },
    ]);
    let changed = false;
    try {
      for await (const evt of streamSSE("/api/assistant/messages", {
        method: "POST",
        body: { message: text },
      })) {
        const data = JSON.parse(evt.data) as
          | { type: "text"; text: string }
          | { type: "tool"; tool: ToolCall }
          | { type: "tool_result"; id: string; ok: boolean }
          | { type: "done"; ok: boolean; error?: string };
        if (data.type === "text") {
          updateLast((m) => ({ ...m, text: m.text + data.text }));
        } else if (data.type === "tool") {
          if (CHANGING.has(data.tool.name.replace(/^mcp__unibridge__/, ""))) changed = true;
          updateLast((m) => ({ ...m, tools: [...(m.tools ?? []), data.tool] }));
        } else if (data.type === "tool_result") {
          updateLast((m) => ({
            ...m,
            tools: (m.tools ?? []).map((x) => (x.id === data.id ? { ...x, ok: data.ok } : x)),
          }));
        } else if (data.type === "done") {
          updateLast((m) => ({ ...m, text: m.text.trim(), error: data.error }));
        }
      }
    } catch (e) {
      setError(e);
      // 送れなかった（または途中で切れた）。控えの方が正しいので取り直す
      void load();
    } finally {
      setRunning(false);
      // Claude が Unity を変えたなら、ほかのパネルの中身はもう古い
      if (changed) {
        notifyUnityContentChanged();
        bumpHistory();
      }
    }
  };

  const cancel = async () => {
    try {
      await cancelAssistant();
    } catch (e) {
      setError(e);
    }
  };

  const reset = async () => {
    try {
      await resetAssistant();
      setMessages([]);
    } catch (e) {
      setError(e);
    }
  };

  return (
    <div className={styles.assistantPanel}>
      <div className={styles.assistantLog}>
        {messages && messages.length === 0 && (
          <div className={styles.muted}>
            <p>{t("assistant.empty")}</p>
            <ul className={styles.assistantExamples}>
              {(["assistant.example1", "assistant.example2", "assistant.example3"] as const).map((k) => (
                <li key={k}>
                  <button type="button" className={styles.fileDownloadLink} onClick={() => setDraft(t(k))}>
                    {t(k)}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        {messages?.map((m, i) => (
          <MessageView key={i} message={m} finished={!running || i < messages.length - 1} />
        ))}
        {running && <p className={styles.muted}>{t("assistant.thinking")}</p>}
        <div ref={endRef} />
      </div>

      {error ? <ErrorNotice error={error} /> : null}

      <div className={styles.assistantInput}>
        <textarea
          value={draft}
          placeholder={t("assistant.placeholder")}
          rows={3}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            // Enter で送る（Shift+Enter は改行）。日本語の変換を確定する Enter では送らない
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              e.stopPropagation();
              void send();
            }
          }}
        />
        <div className={styles.assistantActions}>
          {running ? (
            <button type="button" className={styles.uploadButton} onClick={() => void cancel()}>
              {t("assistant.stop")}
            </button>
          ) : (
            <button
              type="button"
              className={styles.uploadButton}
              disabled={!draft.trim()}
              onClick={() => void send()}
            >
              {t("assistant.send")}
            </button>
          )}
          <button
            type="button"
            className={styles.fileDownloadLink}
            disabled={running || !messages?.length}
            onClick={() => void reset()}
          >
            {t("assistant.new")}
          </button>
        </div>
        <p className={styles.previewHint}>{t("assistant.note")}</p>
      </div>
    </div>
  );
}
