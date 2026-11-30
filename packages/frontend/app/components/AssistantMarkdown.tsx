"use client";

import { useSeen } from "@/lib/useSeen";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { assistantImageUrl, fetchAssistantShot, reframeAssistantImage, type ShotFraming } from "@/lib/api";
import { useT } from "../context/LocaleContext";
import styles from "../ui.module.css";
import { ValuesCard, parseValuesSpec } from "./ValuesCard";
import { A2uiCard, A2uiError, parseA2uiSpec } from "./A2uiCard";
import { ChoicesCard, parseChoicesSpec } from "./ChoicesCard";
import { BoothCards, parseBoothSpec } from "./BoothCards";
import { XCards, parseXSpec } from "./XCards";
import { ZoomableImage } from "./ZoomableImage";

// ---------------------------------------------------------------------------
// Claude の返答を描く。Claude のアプリと同じく簡単な Markdown を読む:
// 段落・「- 」「1. 」の箇条書き（字下げで入れ子）・表（| 区切り）・```コード```・**太字**・`コード`・
// [リンク](https://…)・画像 ![説明](unibridge-image:<id>)。
// ```unibridge-values の塊は、値をその場で直すカード（ValuesCard）として出す。
// ```unibridge-choices の塊は、押すと答えを送る選択肢（ChoicesCard）として出す。
// ```unibridge-booth の塊は、BOOTH の商品カード（BoothCards）として出す。
// ```unibridge-x の塊は、X の投稿カード（XCards）として出す。
//
// ★HTML は描かない（文字として出す）。画像は unibridge が控えた絵（道具が撮ったもの）だけを出す。
//   外の URL の画像は読み込ませない（返答から外へ通信が飛ばないように）。
// ★返答は1文字ずつ伸びてくるので、書きかけ（閉じていない ``` や表の途中）でも崩れずに出す。
// ---------------------------------------------------------------------------

const IMAGE_SCHEME = "unibridge-image:";

function imageId(src: string): string | null {
  if (!src.startsWith(IMAGE_SCHEME)) return null;
  const id = src.slice(IMAGE_SCHEME.length);
  return /^[a-z0-9]+$/.test(id) ? id : null;
}

/** 行の中の書式（太字・コード・リンク・画像） */
function renderInline(text: string, keyBase: string): ReactNode[] {
  const out: ReactNode[] = [];
  // 画像 / リンク / コード / 太字 のどれかに当たるところで切る
  const re = /!\[([^\]]*)\]\(([^)\s]+)\)|\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)|`([^`]+)`|\*\*([^*]+)\*\*/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const key = `${keyBase}-${i++}`;
    if (m[2] !== undefined) {
      const id = imageId(m[2]);
      out.push(id ? <InlineImage key={key} id={id} alt={m[1]} /> : <span key={key}>{m[1]}</span>);
    } else if (m[4] !== undefined) {
      out.push(
        <a key={key} href={m[4]} target="_blank" rel="noreferrer noopener">
          {m[3]}
        </a>,
      );
    } else if (m[5] !== undefined) {
      out.push(
        <code key={key} className={styles.mdCode}>
          {m[5]}
        </code>,
      );
    } else if (m[6] !== undefined) {
      out.push(<strong key={key}>{m[6]}</strong>);
    }
    last = re.lastIndex;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

const FRAMINGS: ShotFraming[] = ["eyes", "face", "upper", "body"];

/**
 * 返答の絵。Claude がシーンを撮った絵には、下に「目元・顔・上半身・全身」のボタンを出し、押すとその構図で
 * 撮り直して差し替える（Claude に頼み直さなくてよい）。撮るのは今のシーン
 */
function InlineImage({ id, alt }: { id: string; alt: string }) {
  const t = useT();
  const [shot, setShot] = useState<{ framing: ShotFraming | null } | null>(null);
  const [current, setCurrent] = useState<{ id: string; framing: ShotFraming | null }>({ id, framing: null });
  const [busy, setBusy] = useState<ShotFraming | null>(null);
  const [failed, setFailed] = useState(false);
  // 撮り方（構図のボタンに要る）は、絵が画面に入ってから聞く（隠れた Claude タブで 150 件を取りに行っていた）
  const figRef = useRef<HTMLElement>(null);
  const seen = useSeen(figRef);
  useEffect(() => {
    if (!seen) return;
    let alive = true;
    void fetchAssistantShot(id).then((s) => {
      if (!alive || !s) return;
      setShot(s);
      setCurrent((c) => (c.id === id ? { id, framing: s.framing } : c));
    });
    return () => {
      alive = false;
    };
  }, [id, seen]);
  const retake = async (framing: ShotFraming) => {
    if (busy) return;
    setBusy(framing);
    setFailed(false);
    try {
      const r = await reframeAssistantImage(id, framing);
      setCurrent({ id: r.id, framing });
    } catch {
      setFailed(true);
    } finally {
      setBusy(null);
    }
  };
  const src = assistantImageUrl(current.id);
  return (
    <figure ref={figRef} className={styles.mdFigure}>
      {/* 押すと同じ画面で大きく出す */}
      <ZoomableImage src={src} alt={alt} className={styles.mdImage} />
      {/* 撮り直した絵には Claude の説明（「目元」など）が合わないので、構図の名前を出す */}
      {current.id !== id && current.framing ? (
        <figcaption className={styles.mdCaption}>{t("assistant.framing_caption", { framing: t(`assistant.framing_${current.framing}`) })}</figcaption>
      ) : (
        alt && <figcaption className={styles.mdCaption}>{alt}</figcaption>
      )}
      {shot && (
        <div className={styles.mdFraming} role="group" aria-label={t("assistant.framing")}>
          {current.id !== id && (
            <button type="button" className={styles.mdFramingButton} onClick={() => setCurrent({ id, framing: shot.framing })}>
              {t("assistant.framing_original")}
            </button>
          )}
          {FRAMINGS.map((f) => (
            <button
              key={f}
              type="button"
              className={styles.mdFramingButton}
              aria-pressed={current.id !== id && current.framing === f}
              disabled={busy !== null}
              onClick={() => void retake(f)}
            >
              {busy === f ? t("assistant.framing_busy") : t(`assistant.framing_${f}`)}
            </button>
          ))}
          {failed && <span className={styles.mdCaption}>{t("assistant.framing_failed")}</span>}
        </div>
      )}
    </figure>
  );
}

/** 文字をクリップボードに写す。http で開いた iPhone などクリップボードの API が使えないときは、選んで写す */
async function copyText(text: string): Promise<boolean> {
  try {
    if (window.isSecureContext && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // 下の方法で写す
  }
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.style.position = "fixed";
  ta.style.top = "0";
  ta.style.left = "0";
  ta.style.opacity = "0";
  // iOS は 16px 未満の欄を選ぶと拡大するので、大きさを揃える
  ta.style.fontSize = "16px";
  document.body.appendChild(ta);
  try {
    ta.select();
    ta.setSelectionRange(0, text.length);
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    ta.remove();
  }
}

/** コードの塊。右上の「コピー」で中身を写す（言語の名前があれば左上に出す） */
function CodeBlock({ text, lang }: { text: string; lang: string }) {
  const t = useT();
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  useEffect(() => {
    if (state === "idle") return;
    const id = window.setTimeout(() => setState("idle"), 1500);
    return () => window.clearTimeout(id);
  }, [state]);
  return (
    <div className={styles.mdCodeBlock}>
      <div className={styles.mdCodeBar}>
        <span className={styles.mdCodeLang}>{lang}</span>
        <button
          type="button"
          className={styles.mdCopyButton}
          onClick={() => void copyText(text).then((ok) => setState(ok ? "copied" : "failed"))}
        >
          {state === "copied" ? t("assistant.copied") : state === "failed" ? t("assistant.copy_failed") : t("assistant.copy")}
        </button>
      </div>
      <pre className={styles.mdPre}>
        <code>{text}</code>
      </pre>
    </div>
  );
}

/** 画像だけの行（何枚か並べたもの）か */
function isImageLine(line: string): boolean {
  const rest = line.replace(/!\[[^\]]*\]\([^)\s]+\)/g, "").trim();
  return rest === "" && line.includes("![");
}

function splitRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|")) s = s.slice(0, -1);
  return s.split("|").map((c) => c.trim());
}

/** コードの開き（``` か ~~~ を3つ以上。後ろは言語の名前。` を含む行は開きにしない） */
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})([^`]*)$/;

/** 開いたのと同じ記号で、同じ数以上だけの行か（言語の名前などが付いた行では閉じない） */
function closesFence(line: string, fence: string): boolean {
  const t = line.trim();
  return t.length >= fence.length && t[0] === fence[0] && /^(`+|~+)$/.test(t);
}

const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const LIST_ITEM = /^(\s*)([-*]|\d+[.)])\s+(.*)$/;

type Block =
  | { kind: "p"; lines: string[] }
  | { kind: "list"; items: { depth: number; marker: string | null; text: string }[] }
  | { kind: "table"; head: string[]; rows: string[][] }
  | { kind: "code"; text: string; lang: string; closed: boolean }
  | { kind: "images"; line: string };

function parse(src: string): Block[] {
  const lines = src.replace(/\r\n/g, "\n").split("\n");
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    // コード（閉じていなければ最後まで）。★閉じるのは、開いたのと同じ記号で、同じ数以上だけの行
    //   （CommonMark と同じ）。Claude が ````markdown の中に ``` のブロックを入れて書いたとき、
    //   内側の最初の ``` で外側を閉じてしまい、以後の本文とコードが入れ違っていた（2026-11-14）
    const open = FENCE_OPEN.exec(line);
    if (open) {
      const fence = open[1];
      const lang = open[2].trim();
      const body: string[] = [];
      i++;
      while (i < lines.length && !closesFence(lines[i], fence)) body.push(lines[i++]);
      const closed = i < lines.length;
      i++;
      blocks.push({ kind: "code", text: body.join("\n"), lang, closed });
      continue;
    }
    // 表: 見出しの行の次が --- の行
    if (line.includes("|") && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1])) {
      const head = splitRow(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) rows.push(splitRow(lines[i++]));
      blocks.push({ kind: "table", head, rows });
      continue;
    }
    if (LIST_ITEM.test(line)) {
      const items: { depth: number; marker: string | null; text: string }[] = [];
      while (i < lines.length && lines[i].trim()) {
        const m = LIST_ITEM.exec(lines[i]);
        if (m) {
          items.push({ depth: Math.floor(m[1].replace(/\t/g, "  ").length / 2), marker: /\d/.test(m[2]) ? m[2] : null, text: m[3] });
        } else if (items.length) {
          // 折り返して続く行
          items[items.length - 1].text += `\n${lines[i].trim()}`;
        }
        i++;
      }
      blocks.push({ kind: "list", items });
      continue;
    }
    if (isImageLine(line)) {
      // 画像だけの行が続く（1行に1枚ずつ書いた）ときも、1つの並びにまとめる
      const imgs: string[] = [];
      while (i < lines.length && (isImageLine(lines[i]) || (!lines[i].trim() && i + 1 < lines.length && isImageLine(lines[i + 1])))) {
        if (lines[i].trim()) imgs.push(lines[i].trim());
        i++;
      }
      blocks.push({ kind: "images", line: imgs.join(" ") });
      continue;
    }
    const para: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !LIST_ITEM.test(lines[i]) &&
      !FENCE_OPEN.test(lines[i]) &&
      !isImageLine(lines[i]) &&
      !(lines[i].includes("|") && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]))
    ) {
      // 見出し（#）は太字の段落として出す
      para.push(lines[i].replace(/^#{1,6}\s+(.*)$/, "**$1**"));
      i++;
    }
    blocks.push({ kind: "p", lines: para });
  }
  return blocks;
}

export function AssistantMarkdown({ text }: { text: string }) {
  const blocks = parse(text);
  return (
    <div className={styles.md}>
      {blocks.map((b, bi) => {
        const k = `b${bi}`;
        switch (b.kind) {
          case "code": {
            // 値のカード（シーンの値・表情の値をその場で直す）。書きかけの間は何も出さない
            if (b.lang === "unibridge-values") {
              const spec = parseValuesSpec(b.text);
              if (spec) return <ValuesCard key={k} spec={spec} />;
              if (!b.closed) return null;
            }
            // 選択肢（押すとその答えを送る）
            if (b.lang === "unibridge-choices") {
              const spec = parseChoicesSpec(b.text);
              if (spec) return <ChoicesCard key={k} spec={spec} />;
              if (!b.closed) return null;
            }
            // 【試作】A2UI で描く場面（許可した部品・action だけ。検証に落ちたら理由を出す）
            if (b.lang === "unibridge-a2ui") {
              const spec = parseA2uiSpec(b.text);
              if (spec && "created" in spec) return <A2uiCard key={k} spec={spec} />;
              if (spec) return <A2uiError key={k} message={spec.error} />;
              if (!b.closed) return null;
            }
            // BOOTH の商品カード（押すとブラウザパネルで開く）
            if (b.lang === "unibridge-booth") {
              const spec = parseBoothSpec(b.text);
              if (spec) return <BoothCards key={k} spec={spec} />;
              if (!b.closed) return null;
            }
            // X の投稿カード（押すと X で開く）
            if (b.lang === "unibridge-x") {
              const spec = parseXSpec(b.text);
              if (spec) return <XCards key={k} spec={spec} />;
              if (!b.closed) return null;
            }
            return <CodeBlock key={k} text={b.text} lang={b.lang} />;
          }
          case "images":
            return (
              <div key={k} className={styles.mdGallery}>
                {renderInline(b.line.trim(), k)}
              </div>
            );
          case "table":
            return (
              <div key={k} className={styles.mdTableWrap}>
                <table className={styles.mdTable}>
                  <thead>
                    <tr>
                      {b.head.map((h, i) => (
                        <th key={i}>{renderInline(h, `${k}h${i}`)}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {b.rows.map((r, ri) => (
                      <tr key={ri}>
                        {b.head.map((_, ci) => (
                          <td key={ci}>{renderInline(r[ci] ?? "", `${k}r${ri}c${ci}`)}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case "list":
            return (
              <ul key={k} className={styles.mdList}>
                {b.items.map((it, ii) => (
                  <li
                    key={ii}
                    className={it.marker ? styles.mdItemOrdered : styles.mdItem}
                    style={{ marginLeft: `${it.depth * 1.2}em` }}
                  >
                    {it.marker && <span className={styles.mdNum}>{it.marker}</span>}
                    {it.text.split("\n").map((l, li) => (
                      <Fragment key={li}>
                        {li > 0 && <br />}
                        {renderInline(l, `${k}i${ii}l${li}`)}
                      </Fragment>
                    ))}
                  </li>
                ))}
              </ul>
            );
          default:
            return (
              <p key={k} className={styles.mdP}>
                {b.lines.map((l, li) => (
                  <Fragment key={li}>
                    {li > 0 && <br />}
                    {renderInline(l, `${k}l${li}`)}
                  </Fragment>
                ))}
              </p>
            );
        }
      })}
    </div>
  );
}
