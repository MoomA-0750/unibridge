"use client";

import { projectScope } from "@/lib/project-scope";
import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useSessionState } from "@/lib/use-session-state";
import {
  ASSISTANT_MODES,
  cancelAssistant,
  createAssistantSession,
  decideAssistantPermission,
  deleteAssistantSession,
  fetchAssistantSession,
  revertAssistantReply,
  uploadAssistantImage,
  assistantImageUrl,
  type BackgroundTasks,
  fetchAssistantSessions,
  sendAssistantMessage,
  type AssistantMode,
  type AssistantAgent,
  type AssistantMessage as Message,
  type AssistantSession,
  type AssistantSessionSummary,
  type AssistantToolCall as ToolCall,
} from "@/lib/api";
import { notifyUnityContentChanged, onAssistantDraftRequested, takeAssistantDraft } from "@/lib/events";
import { awaitJobDone } from "@/lib/jobs";
import { useHistory } from "../context/HistoryContext";
import { useLocale, useT } from "../context/LocaleContext";
import { toolKey, toolDetail } from "@/lib/assistant-tools";
import { useUploadOptional } from "../context/UploadContext";
import { UploadConsentCard } from "./UploadDialogHost";
import { ZoomableImage } from "./ZoomableImage";
import { ContextRing } from "./ContextRing";
import { ModeMenu, ModelEffortMenu, readChoice } from "./ModelEffortMenu";
import type { AssistantChoice } from "@/lib/api";
import { ErrorNotice } from "./ErrorNotice";
import { AssistantMarkdown } from "./AssistantMarkdown";
import { ChoicesHostContext, type ChoicesHost } from "./ChoicesCard";
import { RunningTaskItems, hasRunningTaskItems } from "./TaskCenter";
import styles from "../ui.module.css";
import { useBackgroundTasksFeed } from "@/lib/background-tasks-feed";
import { Icon } from "./Icon";

// ---------------------------------------------------------------------------
// 「Claude」パネル。開いている Unity プロジェクトについて Claude Code に聞く・頼む。
//
// 中身は backend の `assistant/claude.ts`。Claude が Unity を変える道具はどれも
// unibridge の仕事の列を通るので、操作履歴に載る（History パネルから戻せる）。
//
// ★会話はセッションとして複数持ち、上の欄で選ぶ。返答は backend の中で進むので、パネルを
//   閉じても・別の画面に移っても止まらない。画面は選んだセッションを読みに行くだけ
//   （返答中は短い間隔で、それ以外は時々。ほかの画面・端末から始めた返答も見える）
// ---------------------------------------------------------------------------

/** シーン・プロジェクトを変える道具。使われたら Hierarchy と履歴を取り直す */
const CHANGING = new Set([
  "import_download",
  "copy_from_project",
  "place_download",
  "set_property",
  "add_prefab",
  "delete_gameobject",
  "remove_component",
  "run_menu_item",
  "save_scene",
  // 値（ふだんの顔・表情）を変えた。抜けていて、Claude が変えても Hierarchy と履歴を取り直していなかった
  "set_values",
  // ★これらも抜けていた（2026-11-15）
  "add_component",
  "edit_gameobjects",
  "edit_animator",
  "duplicate_material",
  "install_packages",
  "remove_package",
  "update_all_packages",
  "switch_build_target",
]);

/** 最後の利用者の発言の位置（無ければ 0） */
function lastUserIndex(messages: Message[]): number {
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i].role === "user") return i;
  return 0;
}

/** 道具を探す・自分用のメモなど、利用者に見せる意味が無い内部の呼び出し */
const HIDDEN_TOOLS = new Set(["ToolSearch", "TodoWrite"]);

/**
 * 操作履歴に載る書き換えの道具（使った返答には「この返答の変更を戻す」を出す）。
 * ★backend の assistant/claude.ts の REVERSIBLE_EDIT_TOOLS と同じ並びにすること（2026-11-15、食い違っていた）。
 *   run_menu_item（menu-run）と duplicate_material（asset-op）は履歴に載らないので入れない
 */
const EDIT_TOOLS = new Set(
  ["set_property", "set_values", "add_prefab", "delete_gameobject", "remove_component", "save_scene", "add_component", "edit_gameobjects", "edit_animator"].map(
    (n) => `mcp__unibridge__${n}`,
  ),
);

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

function ToolLine({ tool, finished, oneLine }: { tool: ToolCall; finished: boolean; oneLine?: boolean }) {
  const t = useT();
  const key = toolKey(tool.name);
  const detail = toolDetail(tool.summary);
  const Tag = oneLine ? "span" : "li";
  return (
    <Tag
      className={`${tool.ok === false ? styles.assistantToolBad : styles.assistantTool} ${oneLine ? styles.assistantToolOneLine : ""}`}
    >
      {/* 返答が終わっても結果の無い道具は、止めたので最後まで行かなかったもの */}
      <Icon name={tool.ok === undefined ? (finished ? "dash" : "dots") : tool.ok ? "check" : "close"} />{" "}
      {key ? t(key) : tool.name}
      {/* 名前は名詞止め（「ファイルの編集」）なので、失敗・拒否のときは「（未実行）」と添える */}
      {tool.ok === false && ` ${t("assistant.tool.not_done")}`}
      {detail && <span className={styles.muted}> {detail}</span>}
    </Tag>
  );
}

/**
 * 1つの返答で使った道具。ふだんは1行に畳む（Claude のアプリと同じ）。返答中は最後の操作を1行で見せ、
 * 押すと全部を開く（長い行は折り返す）
 */
function ToolGroup({ tools, finished }: { tools: ToolCall[]; finished: boolean }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const failed = tools.filter((x) => x.ok === false).length;
  const last = tools[tools.length - 1];
  // 返答中に畳んでいる間は、いちばん新しい一言（何をしているか）を出す
  const note = finished ? undefined : [...tools].reverse().find((x) => x.note)?.note;
  return (
    <div className={styles.assistantToolGroup}>
      {!open && note && <p className={styles.assistantToolNote}>{note}</p>}
      <button
        type="button"
        className={styles.assistantToolToggle}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <Icon name={open ? "chevronDown" : "chevronRight"} />
        {/* 畳んでいる間: 返答中は今の操作、終わったら件数（1つだけならその操作） */}
        {!open && last && (!finished || tools.length === 1) && last.name !== "permission" ? (
          <ToolLine tool={last} finished={finished} oneLine />
        ) : (
          <span className={styles.assistantToolSummary}>
            {t("assistant.tools_summary", { count: tools.length })}
            {failed > 0 && <span className={styles.assistantToolBad}> {t("assistant.tools_failed", { count: failed })}</span>}
          </span>
        )}
      </button>
      {open && (
        <ul className={styles.assistantTools}>
          {tools.map((tool) => (
            <Fragment key={tool.id}>
              {tool.note && <li className={styles.assistantToolNote}>{tool.note}</li>}
              {tool.name === "permission" ? (
                <PermissionLine tool={tool} live={false} />
              ) : (
                <ToolLine tool={tool} finished={finished} />
              )}
            </Fragment>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * この返答の変更をまとめて戻す。★Claude が1回の返答で何件も書き換えたとき、History パネルで1件ずつ
 * 戻すしかなかった（2026-11-13。ほかの AI 改変ツールはセッションぶんをまとめて戻せる）。戻した仕事も
 * 操作履歴に載るので、戻したこと自体も History から戻せる
 */
function ReplyUndo({ replyId }: { replyId: string }) {
  const t = useT();
  const { bumpHistory } = useHistory();
  const [state, setState] = useState<"idle" | "busy" | "done">("idle");
  const [error, setError] = useState<unknown>(null);
  const [count, setCount] = useState(0);
  const run = async () => {
    setState("busy");
    setError(null);
    try {
      const r = await revertAssistantReply(replyId);
      for (const j of r.jobs) await awaitJobDone(j.id, "history.revert_job_failed");
      setCount(r.jobs.reduce((n, j) => n + j.count, 0));
      setState("done");
      notifyUnityContentChanged();
      bumpHistory();
    } catch (e) {
      setError(e);
      setState("idle");
    }
  };
  return (
    <div className={styles.assistantUndo}>
      {state === "done" ? (
        <span className={styles.muted}>{t("assistant.reply_undone", { count })}</span>
      ) : (
        <button type="button" className={`${styles.button} ${styles.buttonSm}`} disabled={state === "busy"} onClick={() => void run()}>
          {t(state === "busy" ? "assistant.reply_undoing" : "assistant.reply_undo")}
        </button>
      )}
      {error !== null && <ErrorNotice error={error} />}
    </div>
  );
}

/** 発言に付けた画像の印（backend が Claude に画像として渡す） */
const IMAGE_MARK = /\[\[unibridge-image:([a-z0-9]+)\]\]/g;

/** 利用者の発言。添付した画像は印から絵にして出す */
function UserBubble({ text, queued }: { text: string; queued?: ReactNode }) {
  const ids = [...text.matchAll(IMAGE_MARK)].map((m) => m[1]);
  const body = text.replace(IMAGE_MARK, "").trim();
  return (
    <div className={`${styles.assistantUser}${queued ? ` ${styles.assistantQueued}` : ""}`}>
      {body}
      {ids.length > 0 && (
        <span className={styles.assistantAttachments}>
          {ids.map((id) => (
            <ZoomableImage key={id} src={assistantImageUrl(id)} alt="" className={styles.assistantAttachmentImage} />
          ))}
        </span>
      )}
      {queued}
    </div>
  );
}

function MessageView({ message, finished }: { message: Message; finished: boolean }) {
  const t = useT();
  if (message.role === "user") {
    return <UserBubble text={message.kind === "resume" ? t("assistant.resume_message") : message.text} />;
  }
  const all = (message.tools ?? []).filter((x) => !HIDDEN_TOOLS.has(x.name));
  // ★答えを待っている許可は畳まずに出す（押すまで Claude が止まっている）
  const asking = finished ? [] : all.filter((x) => x.name === "permission" && x.ok === undefined);
  const tools = all.filter((x) => !asking.includes(x));
  return (
    <div className={styles.assistantReply}>
      {tools.length > 0 && <ToolGroup tools={tools} finished={finished} />}
      {asking.length > 0 && (
        <ul className={styles.assistantTools}>
          {asking.map((tool) => (
            <PermissionLine key={tool.id} tool={tool} live />
          ))}
        </ul>
      )}
      {message.text && (
        <div className={styles.assistantText}>
          <AssistantMarkdown text={message.text} />
        </div>
      )}
      {finished && message.id && tools.some((x) => EDIT_TOOLS.has(x.name) && x.ok !== false) && <ReplyUndo replyId={message.id} />}
      {message.error && (
        <p className={message.error === "cancelled" || message.error === "interrupted" ? styles.muted : styles.menuResultBad}>
          {message.error === "cancelled"
            ? t("assistant.cancelled")
            : message.error === "interrupted"
              ? t("assistant.interrupted")
              : t("assistant.failed", { detail: message.error })}
        </p>
      )}
    </div>
  );
}

const SESSION_KEY = "unibridge.assistant.session";

/** 一覧に出す日時（今日なら時刻だけ） */
function formatWhen(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const hm = d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  if (d.toDateString() === now.toDateString()) return hm;
  return `${d.toLocaleDateString(undefined, { month: "numeric", day: "numeric" })} ${hm}`;
}

/**
 * 前に開いていた会話は、プロジェクトごとに覚える。
 * ★1つしか覚えていなかったので、検証用アバタープロジェクト で開いた会話が 検証用ワールドプロジェクト を開いても出て、
 *   その会話の値のカードが 検証用ワールドプロジェクト のシーンを読みに行って失敗した（2026-11-18 の点検）
 */
function sessionKey(): string {
  return `${SESSION_KEY}.${projectScope() ?? ""}`;
}

function rememberSession(id: string | null) {
  try {
    if (id) window.localStorage.setItem(sessionKey(), id);
    else window.localStorage.removeItem(sessionKey());
  } catch {
    // 覚えられなくても、この画面の間は効く
  }
}

/**
 * Claude からのアップロードの依頼の確認（著作権の同意・上書き先）を、チャットの中にカードで出す。
 * ここで同意すると、この画面が受け持って下調べのあとそのまま上げる（UploadContext の agreeConsent）。
 * プロジェクト一覧の画面（UploadProvider の外）では何も出さない
 */
function ChatUploadConsent() {
  const upload = useUploadOptional();
  const register = upload?.registerConsentHost;
  useEffect(() => (register ? register() : undefined), [register]);
  if (!upload) return <ElsewhereUploadConsent />;
  if (!upload.consent || upload.consent.source !== "claude") return null;
  return <UploadConsentCard consent={upload.consent} onAgree={upload.agreeConsent} onCancel={upload.declineConsent} />;
}

/**
 * プロジェクト一覧の画面（アップロードを受け持てない）の Claude パネルで、確認を待っているアップロードがあれば、
 * そのプロジェクトのページを開く案内を出す。★一覧の画面で頼むと、確認のカードがどこにも出ず、本人には
 * 何が止まっているのか分からなかった（2026-11-19）。見るだけで、依頼は受け持たない
 */
function ElsewhereUploadConsent() {
  const t = useT();
  const [pending, setPending] = useState<{ projectId: string; targetName?: string } | null>(null);
  useEffect(() => {
    let alive = true;
    let timer: number | undefined;
    const tick = async () => {
      try {
        const res = await fetch("/api/upload/requests/active", { cache: "no-store" });
        const body = (await res.json()) as { request: { status: string; projectId: string; targetName?: string } | null };
        if (!alive) return;
        const r = body.request;
        setPending(r && r.status === "pending" ? { projectId: r.projectId, targetName: r.targetName } : null);
      } catch {
        // 読めなくても次で
      }
      if (alive) timer = window.setTimeout(() => void tick(), 4000);
    };
    void tick();
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, []);
  if (!pending) return null;
  return (
    <div className={styles.assistantPermission} role="status">
      <span>{t("assistant.upload_elsewhere", { name: pending.targetName ?? pending.projectId })}</span>
      <span className={styles.assistantActions}>
        <a className={styles.uploadButton} href={`/project/${encodeURIComponent(pending.projectId)}`}>
          {t("assistant.upload_open_project")}
        </a>
      </span>
    </div>
  );
}

/** 会話の欄の一番下から2画面ぶんの中の写真が、まだ読み込み中か（開いた直後に落ち着くまで待つ） */
function bottomImagesLoading(el: HTMLElement | null): boolean {
  if (!el) return false;
  const limit = el.scrollHeight - el.clientHeight * 2;
  const top = el.getBoundingClientRect().top - el.scrollTop;
  return [...el.querySelectorAll("img")].some((img) => !img.complete && img.getBoundingClientRect().top - top >= limit);
}

export function AssistantPanel() {
  const { t, tReason } = useLocale();
  const { bumpHistory } = useHistory();
  const [sessions, setSessions] = useState<AssistantSessionSummary[] | null>(null);
  /** このタブのプロジェクトで返答中の会話（ほかのプロジェクトの返答は、このタブの発言を止めない） */
  const [busyId, setBusyId] = useState<string | null>(null);
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [session, setSession] = useState<AssistantSession | null>(null);
  const [newAgent, setNewAgent] = useState<AssistantAgent>("claude");
  const [agentModel, setAgentModel] = useState("");
  const modelSessionRef = useRef<string | null>(null);
  const activeAgent = currentId ? (session?.agent ?? "claude") : newAgent;
  // 送る前の文は、ページを更新しても残す
  const [draft, setDraft] = useSessionState("unibridge.assistant.draft");
  const [sending, setSending] = useState(false);
  /** 消すを1回押した（もう一度押すと消す） */
  const [deleteArmed, setDeleteArmed] = useState(false);
  /** 会話の一覧を出している（会話の代わりに出す） */
  const [listOpen, setListOpen] = useState(false);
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
  /** 会話の欄。一番下にいる間は、中身が伸びたら下へ付いていく（Claude のアプリと同じ） */
  const logRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  // ほかのパネルから頼まれた下書き（コンソールの「AI で直す」）を入力欄に入れる。送るのは本人
  useEffect(() => {
    const take = () => {
      const text = takeAssistantDraft();
      if (!text) return;
      setDraft(text);
      window.setTimeout(() => inputRef.current?.focus(), 50);
    };
    take();
    return onAssistantDraftRequested(take);
  }, [setDraft]);
  const stickRef = useRef(true);
  const [showJump, setShowJump] = useState(false);
  /**
   * 開いた直後に、一番下に落ち着くまで会話を見せない。★開くと少し上の所が出て、写真が読み込まれて伸びるたびに
   * 下へ追いかけ、ガガガッと勝手に流れて見えた（2026-11-19、本人の指摘）。伸びが 250ms 止まったら
   * （長くても 2.5 秒で）一番下へ送ってから見せる
   */
  const [settled, setSettled] = useState(false);
  const settleRef = useRef<{ quiet: number | undefined; cap: number | undefined; done: boolean }>({ quiet: undefined, cap: undefined, done: true });
  /** 選んでいる会話の中身が届いたか（届く前に「落ち着いた」と見なさない） */
  const loadedRef = useRef(false);
  /** 自分で動かしたスクロール（下へ付いていく）を、本人が上へ送ったのと取り違えない */
  const autoScrollRef = useRef(false);
  const toBottom = useCallback(() => {
    const el = logRef.current;
    if (!el) return;
    stickRef.current = true;
    setShowJump(false);
    // ★指で弾いた慣性が残っていると、下へ飛んだあとも上へ流れ続ける（iPhone）。
    //   一瞬スクロールを止めて慣性を消してから下へ送る
    el.style.overflowY = "hidden";
    autoScrollRef.current = true;
    el.scrollTop = el.scrollHeight;
    window.requestAnimationFrame(() => {
      el.style.overflowY = "";
      autoScrollRef.current = true;
      el.scrollTop = el.scrollHeight;
    });
  }, []);
  /** 落ち着くのを待つ（伸びるたびに呼ぶ）。止まったら一番下へ送って見せる */
  const settle = useCallback(() => {
    const st = settleRef.current;
    if (st.done) return;
    const finish = (force = false) => {
      if (st.done) return;
      // 中身がまだ届いていない・下の方の写真がまだ読み込み中なら待つ（長くても cap で見せる）
      if (!force && (!loadedRef.current || bottomImagesLoading(logRef.current))) {
        st.quiet = window.setTimeout(() => finish(), 150);
        return;
      }
      st.done = true;
      window.clearTimeout(st.quiet);
      window.clearTimeout(st.cap);
      toBottom();
      setSettled(true);
    };
    window.clearTimeout(st.quiet);
    // ★値のカード・写真は少しずつ届いて伸びる（間が 650ms 空くことがあった）。600ms 伸びなければ落ち着いたと見る
    st.quiet = window.setTimeout(() => finish(), 600);
    if (st.cap === undefined) st.cap = window.setTimeout(() => finish(true), 4000);
  }, [toBottom]);
  const running = !!session?.running;
  const messages = session?.messages ?? (currentId ? null : []);
  useEffect(() => {
    // 会話を選んでいれば、その中身が届いたら。選んでいなければ、一覧が届いて「会話が無い」と分かったら
    loadedRef.current = currentId ? session?.id === currentId : sessions !== null;
  });
  // ★会話を選び直したら（初めに選んだときも）、落ち着くまで見せない。選ぶ前の空の欄で「落ち着いた」と見なし、
  //   中身が届いて伸びるのが見えていた
  const [settledFor, setSettledFor] = useState(currentId);
  if (settledFor !== currentId) {
    setSettledFor(currentId);
    setSettled(false);
  }

  // --- 一覧（時々読み直す。ほかの画面で始めた会話も出る） ----------------------------
  const loadSessions = useCallback(async () => {
    try {
      const res = await fetchAssistantSessions();
      setSessions(res.sessions);
      setBusyId(res.running);
      return res.sessions;
    } catch (e) {
      setError(e);
      return null;
    }
  }, []);

  useEffect(() => {
    let alive = true;
    const first = window.setTimeout(async () => {
      const list = await loadSessions();
      if (!alive || !list) return;
      // 前に開いていた会話（無ければ一番新しいもの）
      let remembered: string | null = null;
      try {
        remembered = window.localStorage.getItem(sessionKey());
      } catch {
        // 読めなくてもよい
      }
      // 前に開いていた会話。無ければこのプロジェクトの一番新しい会話（ほかのプロジェクトの会話は選ばない）
      const here = projectScope();
      const pick =
        list.find((x) => x.id === remembered) ?? list.find((x) => (x.projectId ?? null) === here) ?? null;
      setCurrentId(pick?.id ?? null);
    }, 0);
    // 一覧は見えている間だけ、ゆっくり（ほかの画面で始めた会話を拾うため）
    const id = window.setInterval(() => {
      if (document.visibilityState === "visible") void loadSessions();
    }, 15000);
    return () => {
      alive = false;
      window.clearTimeout(first);
      window.clearInterval(id);
    };
  }, [loadSessions]);

  // --- 選んだ会話を読みに行く（返答中は短い間隔で） -----------------------------------
  const wasRunning = useRef(false);
  /** 返答が始まったときの発言の数（終わったら、そこから後の返答の道具を全部見る） */
  const runFrom = useRef<number | null>(null);
  useEffect(() => {
    if (!currentId) return;
    runFrom.current = null;
    let alive = true;
    let timer: number | undefined;
    let etag: string | undefined;
    let isRunning = false;
    const tick = async () => {
      // ★タブが見えていない間は取りに行かない（返答は backend で進むので、戻ったときに追いつく）
      if (document.visibilityState !== "visible") {
        timer = window.setTimeout(() => void tick(), 1000);
        return;
      }
      try {
        const got = await fetchAssistantSession(currentId, etag);
        if (!alive) return;
        // 変わっていなければ中身は来ない（前のままでよい）
        if ("unchanged" in got) {
          timer = window.setTimeout(() => void tick(), isRunning ? 800 : 4000);
          return;
        }
        const s = got;
        if (modelSessionRef.current !== currentId) { setAgentModel(s.agentModel ?? ""); modelSessionRef.current = currentId; }
        etag = s.etag;
        isRunning = s.running;
        setSession(s);
        if (s.running && runFrom.current === null) runFrom.current = lastUserIndex(s.messages);
        // 返答が終わった: Claude が Unity を変えたなら、ほかのパネルの中身はもう古い
        if (wasRunning.current && !s.running) {
          // ★最後の返答だけを見ていて、返答中に送った発言で返答が分かれると、前の返答の変更を見落とした（2026-11-15）
          const from = runFrom.current ?? lastUserIndex(s.messages);
          runFrom.current = null;
          const changed = (s.agent !== undefined && s.agent !== "claude") || s.messages.slice(Math.max(0, from)).some((m) =>
            (m.tools ?? []).some((x) => CHANGING.has(x.name.replace(/^mcp__unibridge__/, "")) || /^(Bash|Edit|Write)$/.test(x.name)),
          );
          if (changed) {
            notifyUnityContentChanged();
            bumpHistory();
          }
          void loadSessions();
        }
        wasRunning.current = s.running;
        timer = window.setTimeout(() => void tick(), s.running || s.compacting ? 800 : 4000);
      } catch (e) {
        if (!alive) return;
        setError(e);
        timer = window.setTimeout(() => void tick(), 4000);
      }
    };
    void tick();
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [currentId, bumpHistory, loadSessions]);

  // 中身・欄の大きさが変わったら、一番下にいたなら下へ（文字が1文字ずつ伸びる・道具を開く・パネルを縮める）
  useEffect(() => {
    const el = logRef.current;
    const content = contentRef.current;
    if (!el || !content) return;
    const follow = () => {
      if (stickRef.current) {
        autoScrollRef.current = true;
        el.scrollTop = el.scrollHeight;
      }
      settle();
    };
    const ro = new ResizeObserver(follow);
    ro.observe(content);
    ro.observe(el);
    return () => ro.disconnect();
  }, [settle]);
  // 会話を選び直したら一番下から（落ち着くまで見せない）
  useEffect(() => {
    const st = settleRef.current;
    window.clearTimeout(st.quiet);
    window.clearTimeout(st.cap);
    settleRef.current = { quiet: undefined, cap: undefined, done: false };
    const timer = window.setTimeout(() => {
      toBottom();
      settle();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [currentId, toBottom, settle]);
  const onLogScroll = () => {
    const el = logRef.current;
    if (!el) return;
    // 下へ付いていくために自分で動かした分は、本人の操作として扱わない
    if (autoScrollRef.current) {
      autoScrollRef.current = false;
      return;
    }
    // 自分で上へ送ったら付いていくのをやめ、下へ戻したらまた付いていく
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
    stickRef.current = atBottom;
    setShowJump(!atBottom);
  };

  const select = (id: string | null) => {
    modelSessionRef.current = null;
    setCurrentId(id);
    setSession(null);
    setDeleteArmed(false);
    setListOpen(false);
    rememberSession(id);
  };

  const newSession = async () => {
    setNewAgent(activeAgent);
    select(null);
    setAttachments([]);
  };

  // ★一覧の running は、どのプロジェクトの返答でも立つ。別のプロジェクトのタブの返答で、このタブから
  //   送れなくなっていた（2026-11-15）。このタブのプロジェクトで返答中のもの（busyId）だけを見る
  const otherRunning = busyId && busyId !== currentId ? sessions?.find((x) => x.id === busyId) : undefined;

  const send = async (override?: string) => {
    const text = (override ?? draft).trim();
    const images = override === undefined ? attachments.map((a) => a.id) : [];
    // ★返答中も送れる（Claude Code のキューと同じ。backend が今の返答に流し込む）
    if ((!text && images.length === 0) || sending || otherRunning || attaching) return;
    setSending(true);
    setError(null);
    try {
      let id = currentId;
      if (!id) {
        const s = await createAssistantSession(newAgent);
        id = s.id;
        select(id);
      }
      await sendAssistantMessage(id, text, mode, images, choice, activeAgent === "claude" ? undefined : agentModel);
      if (override === undefined) {
        setDraft("");
        setAttachments([]);
      }
      toBottom();
      // すぐ読み直す（返答中の印を出す）
      const s = (await fetchAssistantSession(id)) as AssistantSession;
      if (s.running && !wasRunning.current) runFrom.current = lastUserIndex(s.messages);
      wasRunning.current = s.running;
      setSession(s);
      void loadSessions();
    } catch (e) {
      setError(e);
    } finally {
      setSending(false);
    }
  };

  // --- 添付する画像（添付のボタン・貼り付け）。送るまでは入力欄の下に小さく並べる -------------------
  const [attachments, setAttachments] = useState<{ id: string; url: string }[]>([]);
  const [attaching, setAttaching] = useState(false);
  /** 入力欄の下で選んだモデル・Effort（端末ごとに覚える） */
  const [choice, setChoice] = useState<AssistantChoice>(readChoice);
  const fileRef = useRef<HTMLInputElement>(null);
  const attach = async (files: Iterable<File>) => {
    const list = [...files].filter((f) => f.type.startsWith("image/")).slice(0, 8 - attachments.length);
    if (!list.length) return;
    setAttaching(true);
    setError(null);
    try {
      for (const f of list) {
        const a = await uploadAssistantImage(f);
        setAttachments((old) => [...old, a].slice(0, 8));
      }
    } catch (e) {
      setError(e);
    } finally {
      setAttaching(false);
    }
  };

  // ★絵をパネルに引いてきて放すと添付にする（2026-11-18、本人の頼み）。机の上のファイルのほか、
  //   会話の中の写真（unibridge が控えた絵）を引いてきてもよい（同じ場所の絵なので読み直して添付する）
  const [dragOver, setDragOver] = useState(false);
  const dragDepth = useRef(0);
  const carriesImage = (dt: DataTransfer) =>
    [...dt.items].some((i) => i.kind === "file" && i.type.startsWith("image/")) || dt.types.includes("text/uri-list");
  const dropped = async (dt: DataTransfer) => {
    const files = [...dt.files].filter((f) => f.type.startsWith("image/"));
    if (files.length) return attach(files);
    // 会話の中の写真: 同じ場所（/api/assistant/images/…）の絵だけを読み直す（外の URL は読みに行かない）
    const uri = (dt.getData("text/uri-list") || "").split(/\r?\n/).find((l) => l && !l.startsWith("#")) ?? "";
    let url: URL | null = null;
    try {
      url = new URL(uri, window.location.href);
    } catch {
      url = null;
    }
    if (!url || url.origin !== window.location.origin || !url.pathname.startsWith("/api/assistant/images/")) return;
    try {
      const res = await fetch(url.pathname, { cache: "force-cache" });
      if (!res.ok) throw new Error(`${res.status}`);
      const blob = await res.blob();
      const ext = blob.type.split("/")[1] || "jpg";
      await attach([new File([blob], `image.${ext}`, { type: blob.type || "image/jpeg" })]);
    } catch (e) {
      setError(e);
    }
  };
  const dropHandlers = {
    onDragEnter: (e: React.DragEvent) => {
      if (!carriesImage(e.dataTransfer)) return;
      e.preventDefault();
      dragDepth.current += 1;
      setDragOver(true);
    },
    onDragOver: (e: React.DragEvent) => {
      if (!carriesImage(e.dataTransfer)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
    },
    onDragLeave: () => {
      dragDepth.current = Math.max(0, dragDepth.current - 1);
      if (dragDepth.current === 0) setDragOver(false);
    },
    onDrop: (e: React.DragEvent) => {
      dragDepth.current = 0;
      setDragOver(false);
      if (!carriesImage(e.dataTransfer)) return;
      e.preventDefault();
      void dropped(e.dataTransfer);
    },
  };

  const cancel = async () => {
    try {
      await cancelAssistant(currentId ?? undefined);
    } catch (e) {
      setError(e);
    }
  };

  const remove = async () => {
    if (!currentId) return;
    if (!deleteArmed) {
      setDeleteArmed(true);
      return;
    }
    try {
      await deleteAssistantSession(currentId);
      const list = await loadSessions();
      select(list?.[0]?.id ?? null);
    } catch (e) {
      setError(e);
    }
  };

  const currentSummary = sessions?.find((x) => x.id === currentId) ?? null;

  /** 選択肢が使う口。答えられるのは最後の返答だけ（返答中でもなく、待機中の発言も無いとき） */
  const choicesHost = (i: number): ChoicesHost => {
    const list = messages ?? [];
    const next = list.slice(i + 1).find((m) => m.role === "user");
    return {
      send: (text) => void send(text),
      focusInput: () => {
        inputRef.current?.focus();
      },
      answerable: i === list.length - 1 && !running && !session?.queued?.length,
      answer: next?.text ?? null,
    };
  };

  return (
    <div className={styles.assistantPanel} {...dropHandlers}>
      {dragOver && (
        <div className={styles.assistantDropHint} aria-hidden="true">
          {t("assistant.drop_hint")}
        </div>
      )}
      <div className={styles.assistantSessions}>
        <button
          type="button"
          className={`${styles.button} ${styles.buttonSm} ${styles.assistantSessionSelect}`}
          aria-expanded={listOpen}
          onClick={() => setListOpen((v) => !v)}
          title={t("assistant.sessions")}
        >
          <Icon name={listOpen ? "chevronDown" : "chevronRight"} />
          <span className={styles.assistantSessionTitle}>
            {currentSummary ? (currentSummary.title ? tReason(currentSummary.title) : t("assistant.session_untitled")) : t("assistant.session_new")}
          </span>
        </button>
        <button type="button" className={`${styles.button} ${styles.buttonSm}`} onClick={() => void newSession()}>
          <Icon name="plus" /> {t("assistant.new")}
        </button>
        <button
          type="button"
          className={`${styles.button} ${styles.buttonSm} ${deleteArmed ? styles.buttonDanger : ""}`}
          disabled={!currentId || running}
          onClick={() => void remove()}
        >
          {deleteArmed ? t("downloads.delete_confirm") : t("browser.delete")}
        </button>
      </div>
      {otherRunning && (
        <p className={styles.muted}>
          {t("assistant.other_running", { title: otherRunning.title ? tReason(otherRunning.title) : t("assistant.session_untitled") })}{" "}
          <button type="button" className={styles.fileDownloadLink} onClick={() => select(otherRunning.id)}>
            {t("assistant.show")}
          </button>
        </p>
      )}
      {listOpen && (
        <ul className={styles.assistantSessionList} aria-label={t("assistant.sessions")}>
          {(sessions ?? []).length === 0 && <li className={styles.muted}>{t("assistant.sessions_empty")}</li>}
          {(sessions ?? []).map((x) => (
            <li key={x.id}>
              <button
                type="button"
                className={styles.assistantSessionRow}
                aria-current={x.id === currentId ? "true" : undefined}
                onClick={() => select(x.id)}
              >
                <span className={styles.assistantSessionRowTitle}>
                  {x.running && <span className={styles.assistantRunningDot} aria-label={t("assistant.running")} />}
                  {/* ★行の箱が flex だと字に「…」が付かず、字の途中で切れた（2026-11-19 の点検）。字を中の箱で縮める */}
                  <span className={styles.assistantSessionRowText}>{x.title ? tReason(x.title) : t("assistant.session_untitled")}</span>
                </span>
                <span className={styles.muted}>
                  {[x.projectId, formatWhen(x.updatedAt), t("assistant.message_count", { count: x.messageCount })]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className={styles.assistantLogWrap} hidden={listOpen}>
      {/* 一番下に落ち着くまで（会話は見せていない間）。読み込み中と分かるようにする */}
      {!settled && (
        <p className={styles.assistantLogLoading} role="status">
          {t("common.loading")}
        </p>
      )}
      <div className={styles.assistantLog} ref={logRef} onScroll={onLogScroll} data-settling={settled ? undefined : ""}>
      <div className={styles.assistantLogContent} ref={contentRef}>
        {messages && messages.length === 0 && (
          <div className={styles.muted}>
            <p>{t("assistant.empty")}</p>
            <ul className={styles.assistantExamples}>
              {(["assistant.example1", "assistant.example2", "assistant.example3", "assistant.example4"] as const).map((k) => (
                <li key={k}>
                  <button type="button" className={styles.assistantExample} onClick={() => setDraft(t(k))}>
                    {t(k)}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        {messages?.map((m, i) => (
          <ChoicesHostContext.Provider key={i} value={choicesHost(i)}>
            <MessageView message={m} finished={!running || i < messages.length - 1} />
          </ChoicesHostContext.Provider>
        ))}
        {session?.queued?.map((q, i) => (
          <UserBubble key={`q-${i}`} text={q.text} queued={<span className={styles.assistantQueuedNote}>{t("assistant.queued")}</span>} />
        ))}
        {running && <ChatTaskProgress />}
        <ChatUploadConsent />
        {running && <p className={styles.muted}>{t("assistant.thinking")}</p>}
      </div>
      </div>
      {showJump && (
        <button type="button" className={styles.assistantJump} onClick={toBottom} aria-label={t("assistant.jump_latest")}>
          <Icon name="arrowDown" /> <span className={styles.assistantJumpLabel}>{t("assistant.jump_latest")}</span>
        </button>
      )}
      </div>

      {error ? <ErrorNotice error={error} /> : null}

      {/* ★入力欄の周りは claude.ai と同じ並び（2026-11-18、本人の頼み）: 角の丸い箱に「＋」（添付）・入力欄・送る（返答中は
          止める）。箱の下の右に、モデル・許可のモード・会話の大きさの輪 */}
      <div className={styles.assistantInput}>
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={(e) => {
            if (e.target.files) void attach(e.target.files);
            e.target.value = "";
          }}
        />
        <div className={styles.composer}>
          {attachments.length > 0 && (
            <div className={styles.assistantAttachments}>
              {attachments.map((a) => (
                <span key={a.id} className={styles.assistantAttachment}>
                  {/* eslint-disable-next-line @next/next/no-img-element -- 控えた添付の絵 */}
                  <img src={a.url} alt="" className={styles.assistantAttachmentImage} />
                  <button
                    type="button"
                    className={styles.assistantAttachmentRemove}
                    aria-label={t("assistant.attach_remove")}
                    onClick={() => setAttachments((old) => old.filter((x) => x.id !== a.id))}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}
          <div className={styles.composerRow}>
            <button
              type="button"
              className={styles.composerIconButton}
              disabled={attaching || attachments.length >= 8}
              onClick={() => fileRef.current?.click()}
              aria-label={t("assistant.attach")}
              title={t(attaching ? "assistant.attaching" : "assistant.attach")}
            >
              <Icon name="plus" size={16} />
            </button>
            <textarea className={styles.composerInput}
              ref={inputRef}
              value={draft}
              // ★説明の長い案内はスマホで3行に折れて箱が高くなった。短い案内にして、送り方は送るボタンの添え書きに
          placeholder={t(running ? "assistant.placeholder_running_short" : "assistant.placeholder_short")}
              rows={1}
              aria-label={t("assistant.placeholder_short")}
              onChange={(e) => setDraft(e.target.value)}
              onPaste={(e) => {
                // 画像を貼り付けたら添付にする（文字の貼り付けはそのまま）
                const files = [...e.clipboardData.files].filter((f) => f.type.startsWith("image/"));
                if (files.length) {
                  e.preventDefault();
                  void attach(files);
                }
              }}
              onKeyDown={(e) => {
                // ★Enter は改行、Ctrl+Enter（Mac は ⌘+Enter）で送る（2026-11-13、本人の頼み。長い頼みを書いている
                //   途中で Enter を押して送ってしまっていた）。日本語の変換を確定する Enter では何もしない
                if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  e.stopPropagation();
                  void send();
                  return;
                }
                // 返答中の Esc は止める（Claude Code と同じ）
                if (e.key === "Escape" && running && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  e.stopPropagation();
                  void cancel();
                }
              }}
            />
            {running && !draft.trim() && attachments.length === 0 ? (
              <button
                type="button"
                className={styles.composerIconButton}
                onClick={() => void cancel()}
                aria-label={t("assistant.stop")}
                title={t("assistant.stop")}
              >
                <Icon name="stop" size={16} />
              </button>
            ) : (
              // 返答中も送れる（区切りで今の返答に取り込まれる）
              <button
                type="button"
                className={`${styles.composerIconButton} ${styles.composerSend}`}
                disabled={(!draft.trim() && attachments.length === 0) || sending || attaching || !!otherRunning}
                onClick={() => void send()}
                aria-label={t("assistant.send")}
                title={t("assistant.send_hint")}
              >
                <Icon name="enter" size={16} />
              </button>
            )}
          </div>
        </div>
        <div className={styles.composerMeta}>
          <ModelEffortMenu choice={choice} onChange={setChoice} runningModel={session?.model} agent={activeAgent} agentModel={agentModel} onAgentModel={(agent, model) => { if (agent !== activeAgent) { select(null); setNewAgent(agent); } setAgentModel(model); }} />
          {/* 許可の扱い（Claude Code と同じ並び）。既定は Auto */}
          {activeAgent !== "codex" && <ModeMenu mode={mode} onChange={setMode} />}
          {/* ★`(整理中 || 大きさ) && …` と書いていて、大きさが 0 の会話では式が数の 0 になり、輪の代わりに「0」の字だけが
              出て押せなかった（2026-11-19、本人の指摘）。会話があれば、0 でも輪を出す */}
          {/* 新しい会話でも最初から空の輪を出す（2026-11-19、本人の頼み） */}
            {activeAgent === "claude" && <ContextRing
              tokens={session?.context?.tokens ?? 0}
              compactAt={session?.compactAt ?? 150_000}
              // 引き継いだ回数も整理の回数に数える（どちらも会話を小さくした回数）
              compactions={(session?.context?.compactions ?? 0) + (session?.context?.handoffs ?? 0)}
              compacting={!!session?.compacting}
              handingOff={!!session?.handingOff}
            />}
        </div>
        {/* 初めての人向けの説明。会話が始まったら出さない（スマホでは会話の場所が狭くなる） */}
        {messages?.length === 0 && <p className={styles.previewHint}>{t(activeAgent === "claude" ? "assistant.note" : activeAgent === "codex" ? "assistant.codex_note" : "assistant.agy_note")}</p>}
      </div>
    </div>
  );
}

/**
 * 返答中に動いている仕事（アップロードの段階と全体の割合・取り込みの件数・ダウンロード・展開・パッケージなど）。
 * ★アップロードや取り込みの間、チャットには「アップロード中」の道具の行しか出ず、どこまで進んだかは
 *   右上の「Unity と裏の仕事」を開かないと見えなかった（2026-11-13、本人の頼み）。同じ行をここにも出す
 */
function ChatTaskProgress() {
  const t = useT();
  const [data, setData] = useState<BackgroundTasks | null>(null);
  const [now, setNow] = useState(() => Date.now());
  // 裏の仕事の一覧は画面全体で1本の問い合わせを共有する（lib/background-tasks-feed.ts）
  useBackgroundTasksFeed(
    (d) => {
      const at = Date.now();
      // すぐ終わる仕事（値の書き換え 0.2 秒など）は出さない（出たり消えたりする）
      setData({ ...d, jobs: d.jobs.filter((j) => at - (j.startedAt ?? j.queuedAt) >= 1500) });
      setNow(at);
    },
    { intervalMs: 1500 },
  );
  if (!hasRunningTaskItems(data)) return null;
  return (
    <div className={styles.assistantTasks} aria-live="polite">
      <span className={styles.assistantTasksHeading}>{t("assistant.tasks_running")}</span>
      <ul className={styles.taskList}>
        <RunningTaskItems data={data} now={now} />
      </ul>
    </div>
  );
}
