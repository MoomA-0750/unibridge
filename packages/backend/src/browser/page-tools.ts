// =============================================================================
// Claude（画面の「Claude」パネル）がブラウザを使うための読み方・押し方
//
// ページは本文の文字と、押せる・打てる部品の一覧（番号付き）で読ませる。押すときは番号で指す。
// 押すのは本物の入力（マウス・キー）で送る（スクリプトで click() を呼ぶと、サイトによっては
// 押したことにならない）。動かすのは画面のブラウザと同じものなので、利用者からも見える
// =============================================================================

import { browserSession } from "./session.js";

export type PageElement = { ref: number; tag: string; type?: string; text: string; href?: string };
export type PageReading = { url: string; title: string; text: string; elements: PageElement[] };

const READ_PAGE = `(() => {
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none";
  };
  document.querySelectorAll("[data-ub-ref]").forEach((e) => e.removeAttribute("data-ub-ref"));
  const elements = [];
  let n = 0;
  const sel = "a[href], button, input, select, textarea, summary, [role=button], [role=link], [role=tab], [role=menuitem], [onclick], [data-href]";
  for (const el of document.querySelectorAll(sel)) {
    if (!visible(el) || el.closest("[data-ub-ref]")) continue;
    const ref = ++n;
    el.setAttribute("data-ub-ref", String(ref));
    const text = (el.innerText || el.value || el.getAttribute("aria-label") || el.getAttribute("placeholder") || el.title || el.name || "")
      .trim().replace(/\\s+/g, " ").slice(0, 100);
    elements.push({ ref, tag: el.tagName.toLowerCase(), type: el.type || undefined, text, href: el.href || el.getAttribute("data-href") || undefined });
    if (n >= 400) break;
  }
  const text = (document.body?.innerText || "").replace(/\\n{3,}/g, "\\n\\n").slice(0, 20000);
  return { url: location.href, title: document.title, text, elements };
})()`;

export function readPage(): Promise<PageReading> {
  return browserSession.evaluate<PageReading>(READ_PAGE);
}

/** 番号の部品を画面の真ん中あたりへ送って、その中心の点を返す */
async function pointOf(ref: number): Promise<{ x: number; y: number }> {
  const p = await browserSession.evaluate<{ x: number; y: number } | null>(`(() => {
    const el = document.querySelector('[data-ub-ref="${ref}"]');
    if (!el) return null;
    el.scrollIntoView({ block: "center", inline: "center" });
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  if (!p) throw new Error(`No element ${ref} on the page (read the page again; numbers change when the page changes)`);
  return { x: Math.round(p.x), y: Math.round(p.y) };
}

export async function clickRef(ref: number): Promise<void> {
  const at = await pointOf(ref);
  await browserSession.input([
    { type: "mouseMove", ...at },
    { type: "mouseDown", ...at, clickCount: 1 },
    { type: "mouseUp", ...at, clickCount: 1 },
  ]);
}

/** 入力欄に打つ（中身は置き換える）。submit なら最後に Enter */
export async function typeRef(ref: number, text: string, submit: boolean): Promise<void> {
  await clickRef(ref);
  await browserSession.input([
    { type: "key", key: "a", ctrl: true },
    { type: "key", key: "Backspace" },
    { type: "text", text },
    ...(submit ? [{ type: "key" as const, key: "Enter" }] : []),
  ]);
}

export async function scrollPage(deltaY: number): Promise<void> {
  await browserSession.input([{ type: "wheel", x: 200, y: 200, deltaX: 0, deltaY }]);
}
