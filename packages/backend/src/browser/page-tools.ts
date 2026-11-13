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

// ---------------------------------------------------------------------------
// 本人だけが押すもの。★同意・規約・著作権・購入・支払いのボタンやチェックは、Claude から頼まれても
// 押さない（指示に書くだけでは守られないことがある。道具の側で断る）。パスワードの欄にも打たない。
// 押す前に、部品の文字・aria・title・value・属するラベルと、近くの文（チェックボックスの横の文など）を
// 読んで判定する（2026-11-13。TunaSync の Unity MCP が同意のダイアログを AI に押させないのと同じ考え）
// ---------------------------------------------------------------------------

const HUMAN_ONLY = [
  /同意|承諾|規約|利用条件|著作権|ライセンス|宣誓|個人情報の取り扱い/,
  /購入|支払|決済|注文を確定|お支払い|カートに入れ|今すぐ買う|ギフトを贈る|寄付|投げ銭|サブスク|定期購入/,
  /\b(agree|accept|consent|terms|copyright|license|eula|privacy policy)\b/i,
  /\b(buy|buy now|purchase|checkout|check out|pay now|pay with|payment|place order|subscribe|donate|add to cart)\b/i,
];

/** 本人だけが押す部品か（文字から判定する。押す直前にも同じものを読む） */
export function isHumanOnlyLabel(label: string): boolean {
  const t = label.replace(/\s+/g, " ").trim();
  return t !== "" && HUMAN_ONLY.some((re) => re.test(t));
}

export class HumanOnlyError extends Error {
  constructor(readonly label: string) {
    super(
      `This control looks like an agreement, terms, copyright, purchase or payment ("${label.slice(0, 80)}"). ` +
        "unibridge does not let Claude press it. Ask the user to press it themselves in the Browser panel. " +
        "(To only read a terms page, open its URL with browser_open instead.)",
    );
  }
}

/** 押す・打つ前に読む部品の様子（文字と、属するラベル・近くの文） */
async function describeRef(ref: number): Promise<{ label: string; password: boolean } | null> {
  return browserSession.evaluate<{ label: string; password: boolean } | null>(`(() => {
    const el = document.querySelector('[data-ub-ref="${ref}"]');
    if (!el) return null;
    const parts = [el.innerText, el.value, el.getAttribute("aria-label"), el.title, el.name];
    if (el.labels) for (const l of el.labels) parts.push(l.innerText);
    // チェックボックス・ラジオは、横の文で何に同意するかが分かる
    if (el.type === "checkbox" || el.type === "radio") parts.push((el.closest("label, li, div, p") || {}).innerText);
    const label = parts.filter((x) => typeof x === "string" && x.trim()).join(" / ").replace(/\s+/g, " ").slice(0, 300);
    return { label, password: el.type === "password" };
  })()`);
}

async function guardRef(ref: number): Promise<{ password: boolean }> {
  const d = await describeRef(ref);
  if (!d) throw new Error(`No element ${ref} on the page (read the page again; numbers change when the page changes)`);
  if (isHumanOnlyLabel(d.label)) throw new HumanOnlyError(d.label);
  return { password: d.password };
}

export async function clickRef(ref: number): Promise<void> {
  await guardRef(ref);
  await clickAt(ref);
}

async function clickAt(ref: number): Promise<void> {
  const at = await pointOf(ref);
  await browserSession.input([
    { type: "mouseMove", ...at },
    { type: "mouseDown", ...at, clickCount: 1 },
    { type: "mouseUp", ...at, clickCount: 1 },
  ]);
}

/** 入力欄に打つ（中身は置き換える）。submit なら最後に Enter */
export async function typeRef(ref: number, text: string, submit: boolean): Promise<void> {
  const { password } = await guardRef(ref);
  if (password) throw new Error("This is a password field. Ask the user to type it themselves in the Browser panel.");
  await clickAt(ref);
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
