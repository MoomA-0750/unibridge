"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  ASSISTANT_MODES,
  cancelAssistant,
  decideAssistantPermission,
  fetchAssistant,
  type AssistantMode,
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
import { Icon } from "./Icon";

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
    case "Bash":
    case "Edit":
    case "Write":
    case "NotebookEdit":
    case "WebFetch":
    case "WebSearch":
    case "ExitPlanMode":
      return `assistant.tool.${short}` as MessageKey;
    default:
      return null;
  }
}

/** 道具を探す・自分用のメモなど、利用者に見せる意味が無い内部の呼び出し */
const HIDDEN_TOOLS = new Set(["ToolSearch", "TodoWrite"]);

/** モードは見ている人ごとの好み（端末に覚えておく） */
const MODE_KEY = "unibridge.assistant.mode";
function readMode(): AssistantMode {
  try {
    const v = window.localStorage.getItem(MODE_KEY);
    if (v && (ASSISTANT_MODES as readonly string[]).includes(v)) return v as AssistantMode;
  } catch {
    // 読めなくても既定で動く
  }
  return "auto";
}

/** 許可を聞かれている道具。押されるまで Claude は待っている */
function PermissionLine({ tool, live }: { tool: ToolCall; live: boolean }) {
  const t = useT();
  const [sending, setSending] = useState(false);
  const decide = async (allow: boolean) => {
    setSending(true);
    try {
      await decideAssistantPermission(tool.id, allow);
    } finally {
      setSending(false);
    }
  };
  if (tool.ok !== undefined || !live) {
    return (
      <li className={tool.ok ? styles.assistantTool : styles.assistantToolBad}>
        {tool.ok ? t("assistant.permission.allowed") : t("assistant.permission.denied")}{" "}
        <span className={styles.muted}>{tool.summary}</span>
      </li>
    );
  }
  return (
    <li className={styles.assistantPermission}>
      <span>{t("assistant.permission.ask")}</span>
      <code>{tool.summary}</code>
      <span className={styles.assistantActions}>
        <button type="button" className={styles.uploadButton} disabled={sending} onClick={() => void decide(true)}>
          {t("assistant.permission.allow")}
        </button>
        <button type="button" className={styles.uploadButton} disabled={sending} onClick={() => void decide(false)}>
          {t("assistant.permission.deny")}
        </button>
      </span>
    </li>
  );
}

function ToolLine({ tool, finished }: { tool: ToolCall; finished: boolean }) {
  const t = useT();
  const key = toolKey(tool.name);
  const detail = tool.summary.includes(": ") ? tool.summary.slice(tool.summary.indexOf(": ") + 2) : "";
  return (
    <li className={tool.ok === false ? styles.assistantToolBad : styles.assistantTool}>
      {/* 返答が終わっても結果の無い道具は、止めたので最後まで行かなかったもの */}
      <Icon name={tool.ok === undefined ? (finished ? "dash" : "dots") : tool.ok ? "check" : "close"} />{" "}
      {key ? t(key) : tool.name}
      {/* 名前は「〜した」なので、失敗・拒否のときは行っていないと添える */}
      {tool.ok === false && ` ${t("assistant.tool.not_done")}`}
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
          {tools.map((tool) =>
            tool.name === "permission" ? (
              <PermissionLine key={tool.id} tool={tool} live={!finished} />
            ) : (
              <ToolLine key={tool.id} tool={tool} finished={finished} />
            ),
          )}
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
  const [mode, setModeState] = useState<AssistantMode>("auto");
  useEffect(() => {
    // 端末に覚えたモードを戻す（サーバーの描画では読めないので、描いたあとに読む）
    const timer = window.setTimeout(() => setModeState(readMode()), 0);
    return () => window.clearTimeout(timer);
  }, []);
  const setMode = (m: AssistantMode) => {
    setModeState(m);
    try {
      window.localStorage.setItem(MODE_KEY, m);
    } catch {
      // 覚えられなくても、この画面の間は効く
    }
  };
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
        body: { message: text, mode },
      })) {
        const data = JSON.parse(evt.data) as
          | { type: "permission"; permission: { id: string; summary: string; toolName: string } }
          | { type: "permission_decided"; id: string; allow: boolean }
          | { type: "text"; text: string }
          | { type: "tool"; tool: ToolCall }
          | { type: "tool_result"; id: string; ok: boolean }
          | { type: "done"; ok: boolean; error?: string };
        if (data.type === "permission") {
          const p = data.permission;
          updateLast((m) => ({ ...m, tools: [...(m.tools ?? []), { id: p.id, name: "permission", summary: p.summary }] }));
        } else if (data.type === "permission_decided") {
          updateLast((m) => ({
            ...m,
            tools: (m.tools ?? []).map((x) => (x.id === data.id ? { ...x, ok: data.allow } : x)),
          }));
        } else if (data.type === "text") {
          updateLast((m) => ({ ...m, text: m.text + data.text }));
        } else if (data.type === "tool") {
          if (CHANGING.has(data.tool.name.replace(/^mcp__unibridge__/, "")) || /^(Bash|Edit|Write)$/.test(data.tool.name)) changed = true;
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
        <textarea className={styles.field}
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
          {/* 許可の扱い（Claude Code と同じ並び）。既定は Auto */}
          <select
            className={styles.assistantMode}
            value={mode}
            aria-label={t("assistant.mode.label")}
            onChange={(e) => setMode(e.target.value as AssistantMode)}
          >
            {ASSISTANT_MODES.map((m) => (
              <option key={m} value={m}>
                {t(`assistant.mode.${m}` as MessageKey)}
              </option>
            ))}
          </select>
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
