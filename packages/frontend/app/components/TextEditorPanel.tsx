"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { fetchTextFile, saveTextFile } from "@/lib/api";
import { onOpenText } from "@/lib/textEditor";
import { useT } from "../context/LocaleContext";
import { ErrorNotice } from "./ErrorNotice";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// テキストのパネル（スクリプト・シェーダー・JSON などを書く）。Unity の「スクリプトを開く」の代わり。
//
// - Project の「テキストで開く」・ダブルクリックで開く。開いたものはタブのように並べて切り替える
// - Ctrl+S（⌘S）か「保存」で書く。スクリプトは Unity を起こし直してコンパイルし、ほかは読み込み直す
//   （コンパイルのエラーは Console に出る）
// - 開いたあとでほかから書き換わっていたら上書きせず、読み直すよう出す
// - 改行（CRLF）と行頭の字下げ（Tab）はファイルのまま保つ
// ---------------------------------------------------------------------------

type Doc = {
  path: string;
  /** 読んだときの中身（変更の有無を見る） */
  original: string;
  text: string;
  hash: string;
  crlf: boolean;
};

const KEY = "unibridge.text.open";

export function TextEditorPanel() {
  const t = useT();
  const [docs, setDocs] = useState<Doc[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const gutterRef = useRef<HTMLDivElement>(null);

  const open = async (path: string) => {
    setError(null);
    setActive(path);
    if (docs.some((d) => d.path === path)) return;
    try {
      const r = await fetchTextFile(path);
      const crlf = r.content.includes("\r\n");
      const text = crlf ? r.content.replace(/\r\n/g, "\n") : r.content;
      setDocs((ds) => (ds.some((d) => d.path === path) ? ds : [...ds, { path, original: text, text, hash: r.hash, crlf }]));
    } catch (e) {
      setError(e);
    }
  };

  // 開いていたファイルは、ページを更新しても開き直す（同じタブの中だけ）
  useEffect(() => {
    try {
      const saved = JSON.parse(window.sessionStorage.getItem(KEY) ?? "[]") as string[];
      for (const p of saved) void open(p);
    } catch {
      // 覚えていなくても使える
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    try {
      window.sessionStorage.setItem(KEY, JSON.stringify(docs.map((d) => d.path)));
    } catch {
      // 覚えられなくても使える
    }
  }, [docs]);
  useEffect(() => onOpenText((p) => void open(p)));

  // 保存していないまま閉じようとしたら止める
  const dirty = docs.some((d) => d.text !== d.original);
  useEffect(() => {
    if (!dirty) return;
    const fn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener("beforeunload", fn);
    return () => window.removeEventListener("beforeunload", fn);
  }, [dirty]);

  const doc = docs.find((d) => d.path === active) ?? null;
  const lines = useMemo(() => (doc ? doc.text.split("\n").length : 0), [doc]);

  const save = async () => {
    if (!doc || busy || doc.text === doc.original) return;
    setBusy(true);
    setError(null);
    try {
      const body = doc.crlf ? doc.text.replace(/\n/g, "\r\n") : doc.text;
      const r = await saveTextFile(doc.path, body, doc.hash);
      setDocs((ds) => ds.map((d) => (d.path === doc.path ? { ...d, original: d.text, hash: r.hash } : d)));
      setSaved(doc.path);
      window.setTimeout(() => setSaved((s) => (s === doc.path ? null : s)), 2500);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const reload = async () => {
    if (!doc) return;
    if (doc.text !== doc.original && !window.confirm(t("text.discard_confirm"))) return;
    setError(null);
    try {
      const r = await fetchTextFile(doc.path);
      const crlf = r.content.includes("\r\n");
      const text = crlf ? r.content.replace(/\r\n/g, "\n") : r.content;
      setDocs((ds) => ds.map((d) => (d.path === doc.path ? { path: d.path, original: text, text, hash: r.hash, crlf } : d)));
    } catch (e) {
      setError(e);
    }
  };

  const close = (path: string) => {
    const d = docs.find((x) => x.path === path);
    if (d && d.text !== d.original && !window.confirm(t("text.discard_confirm"))) return;
    const rest = docs.filter((x) => x.path !== path);
    setDocs(rest);
    if (active === path) setActive(rest[rest.length - 1]?.path ?? null);
  };

  const setText = (text: string) => {
    if (!doc) return;
    setDocs((ds) => ds.map((d) => (d.path === doc.path ? { ...d, text } : d)));
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // ほかのパネルのショートカット（Delete・Ctrl+D など）に渡さない
    e.stopPropagation();
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      void save();
      return;
    }
    if (e.key === "Tab" && !e.ctrlKey && !e.metaKey && !e.altKey) {
      // Tab で字下げ（フォーカスを移さない）。選んだ行があれば行ごと、Shift で戻す
      e.preventDefault();
      const el = e.currentTarget;
      const { selectionStart: a, selectionEnd: b, value } = el;
      const indent = doc?.text.includes("\n\t") ? "\t" : "    ";
      const lineStart = value.lastIndexOf("\n", a - 1) + 1;
      if (a === b && !e.shiftKey) {
        const next = value.slice(0, a) + indent + value.slice(b);
        setText(next);
        requestAnimationFrame(() => el.setSelectionRange(a + indent.length, a + indent.length));
        return;
      }
      const block = value.slice(lineStart, b);
      const changed = e.shiftKey
        ? block.replace(/^(\t| {1,4})/gm, "")
        : block.replace(/^/gm, indent);
      const next = value.slice(0, lineStart) + changed + value.slice(b);
      setText(next);
      requestAnimationFrame(() => el.setSelectionRange(lineStart, lineStart + changed.length));
      return;
    }
    if (e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
      // 改行したら前の行の字下げをそろえる
      const el = e.currentTarget;
      const { selectionStart: a, selectionEnd: b, value } = el;
      const lineStart = value.lastIndexOf("\n", a - 1) + 1;
      const lead = /^[\t ]*/.exec(value.slice(lineStart, a))?.[0] ?? "";
      if (!lead) return;
      e.preventDefault();
      const next = value.slice(0, a) + "\n" + lead + value.slice(b);
      setText(next);
      requestAnimationFrame(() => el.setSelectionRange(a + 1 + lead.length, a + 1 + lead.length));
    }
  };

  return (
    <div className={styles.textPanel}>
      <div className={styles.textTabs} role="tablist">
        {docs.map((d) => (
          <span key={d.path} className={d.path === active ? styles.textTabActive : styles.textTab}>
            <button type="button" role="tab" aria-selected={d.path === active} title={d.path} onClick={() => setActive(d.path)}>
              {d.path.split("/").pop()}
              {d.text !== d.original ? " ●" : ""}
            </button>
            <button type="button" className={styles.textTabClose} aria-label={t("common.close")} onClick={() => close(d.path)}>
              ×
            </button>
          </span>
        ))}
        <span className={styles.animSpacer} />
        {doc && (
          <>
            {saved === doc.path && <span className={styles.muted}>{t("text.saved")}</span>}
            <button type="button" className={styles.inspectorMinorButton} onClick={() => void reload()}>
              {t("text.reload")}
            </button>
            <button
              type="button"
              className={styles.inspectorMinorButton}
              disabled={busy || doc.text === doc.original}
              onClick={() => void save()}
            >
              {busy ? t("text.saving") : t("text.save")}
            </button>
          </>
        )}
      </div>
      {error ? <ErrorNotice error={error} /> : null}
      {!doc ? (
        <p className={styles.animEmpty}>{t("text.empty")}</p>
      ) : (
        <div className={styles.textBody}>
          <div className={styles.textGutter} ref={gutterRef} aria-hidden>
            {Array.from({ length: lines }, (_, i) => (
              <div key={i}>{i + 1}</div>
            ))}
          </div>
          <textarea
            ref={areaRef}
            className={styles.textArea}
            value={doc.text}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            wrap="off"
            aria-label={doc.path}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={onKeyDown}
            onScroll={(e) => {
              if (gutterRef.current) gutterRef.current.scrollTop = e.currentTarget.scrollTop;
            }}
          />
        </div>
      )}
      {doc && <p className={styles.animEmptySmall}>{/\.(cs|asmdef|asmref)$/i.test(doc.path) ? t("text.hint_script") : t("text.hint")}</p>}
    </div>
  );
}
