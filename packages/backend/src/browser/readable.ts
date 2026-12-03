// =============================================================================
// ブラウザパネルの「読むモード」: 読み込み後のページを 1 回分に固めて、クライアントで描けるようにする
//
// サーバーの Chromium が `Page.captureSnapshot`（MHTML。いまのページの DOM と、使っている CSS・画像・
// フォントを 1 つにまとめたもの）を取り、ここで次の 1 つの HTML にする:
//   - CSS・画像・フォントは data: URL で埋め込む（クライアントは BOOTH などの外へ何も取りに行かない。
//     サーバーの Chromium が持つログインの Cookie も、クライアントへは出ない）
//   - スクリプト・iframe・フォーム以外の動く部品・`on…` 属性は除く。さらに CSP（外へ読みに行かない・
//     スクリプトなし）を付ける。画面側は sandbox（scripts なし）の iframe で描くので、ここは二重の守り
//   - リンク・フォームの行き先は絶対 URL にする（画面側が押された先を取り次ぐ）
// 動画・canvas・動きは出ない（静的なコピー）。docs/plans の「ブラウザの読むモード」
// =============================================================================

import crypto from "node:crypto";

export type MhtmlPart = { location: string; contentId: string; type: string; charset: string; body: Buffer };

/** 埋め込む画像・フォントの上限（これを超えるものは埋め込まない）と、全体の上限 */
export const MAX_IMAGE_BYTES = 1536 * 1024;
/**
 * 字体: 読むモードの文字は UI と同じ字体（Murecho。等幅は Source Code Pro）で出す。画面側が `UBMurecho`・`UBCode` の
 * 名前で @font-face を入れる。font-family の一覧の「ページが読み込めたウェブフォント（アイコンフォントを含む）」の
 * 直後に挟み、端末の字体（Meiryo・Arial・Hiragino・総称など）より前に置く。
 * ★前は総称（sans-serif）の直前に挟んでいたので、Meiryo などの端末の字体が先に当たり、Murecho は使われなかった
 *   （2026-12-02。Windows・Mac の端末ではほぼ必ずシステムの字体になっていた）
 * webFamilies: ページの @font-face のうち、中身を持てた（url が配る印か data: になった）名前（小文字）。
 *   これは一覧の先頭に残す（アイコンフォント・ページの見出しの字体を壊さない）。渡さなければ、どれもウェブフォントでないとみなす
 */
const GENERIC_FAMILY = /^(serif|sans-serif|monospace|cursive|fantasy|system-ui|ui-[a-z-]+|emoji|math|fangsong)$/i;
const MONO_FAMILY = /^(monospace|ui-monospace)$/i;
const unquote = (x: string) => x.trim().replace(/^["']|["']$/g, "").trim().toLowerCase();
/** 1 つの font-family の一覧（`"A", B, sans-serif`）に UI の字体を挟む。触らなければ null */
export function withUiFont(list: string, webFamilies: ReadonlySet<string> = new Set()): string | null {
  if (/var\(|^\s*(inherit|initial|unset|revert|revert-layer)\s*(!important)?\s*$/i.test(list) || /UBMurecho|UBCode/.test(list)) return null;
  const imp = /\s*!important\s*$/i.exec(list)?.[0] ?? "";
  const items = list.slice(0, list.length - imp.length).split(",");
  if (items.every((x) => !x.trim())) return null;
  const mono = items.some((x) => MONO_FAMILY.test(x.trim())) || items.some((x) => /mono|consolas|courier|menlo|monaco/i.test(x));
  // 先頭から続くウェブフォント（読み込めたもの）の後ろ
  let at = 0;
  while (at < items.length && webFamilies.has(unquote(items[at])) && !GENERIC_FAMILY.test(items[at].trim())) at++;
  items.splice(at, 0, mono ? ' "UBCode", "UBMurecho"' : ' "UBMurecho"');
  return `${items.join(",").trim()}${imp}`;
}
/** font の一括指定（`font: 700 13px/1.5 Arial, sans-serif`）の値の、字体の一覧の部分に UI の字体を挟む */
const FONT_SIZE_TOKEN = /(^|\s)((?:\d*\.?\d+(?:px|em|rem|%|pt|pc|vw|vh|ex|ch|cap|lh|rlh|vmin|vmax|q|mm|cm|in)|0|xx-small|x-small|small|medium|large|x-large|xx-large|xxx-large|smaller|larger|(?:calc|clamp|min|max)\([^)]*\))(?:\s*\/\s*[^\s,]+)?)\s+(?=\S)/i;
function withUiFontShorthand(value: string, webFamilies: ReadonlySet<string>): string | null {
  if (/var\(/i.test(value)) return null;
  const m = FONT_SIZE_TOKEN.exec(value);
  if (!m) return null;
  const cut = m.index + m[0].length;
  const r = withUiFont(value.slice(cut), webFamilies);
  return r == null ? null : value.slice(0, cut) + r;
}
/** CSS の文（`a: b; c: d` の並び。規則の中身でも style 属性でもよい）の font-family・font に UI の字体を挟む */
export function withUiFontDecls(css: string, webFamilies: ReadonlySet<string> = new Set()): string {
  return css.replace(/(^|[;{\s])(font-family|font)(\s*:\s*)([^;}{]+)/gi, (m, pre: string, prop: string, colon: string, value: string) => {
    const r = prop.toLowerCase() === "font" ? withUiFontShorthand(value, webFamilies) : withUiFont(value, webFamilies);
    return r == null ? m : `${pre}${prop}${colon}${r}`;
  });
}
export function withFontFallback(css: string, webFamilies: ReadonlySet<string> = new Set()): string {
  // @font-face の font-family は「1 つの名前」を宣言するもの。ここに足すと宣言が無効になりフォントが読まれない（アイコンフォントが □ になる）ので触らない
  return css
    .split(/(@font-face\s*\{[^}]*\})/gi)
    .map((part) => (/^@font-face/i.test(part) ? part : withUiFontDecls(part, webFamilies)))
    .join("");
}
/** CSS の中の @font-face のうち、中身を持てた（配る印・data: の url がある）ものの名前（小文字） */
export function loadedWebFamilies(css: string, into: Set<string> = new Set()): Set<string> {
  for (const m of css.matchAll(/@font-face\s*\{([^}]*)\}/gi)) {
    const body = m[1];
    const fam = /font-family\s*:\s*([^;]+)/i.exec(body)?.[1];
    if (fam && /url\(\s*["']?(ub-res:|data:)/i.test(body)) into.add(unquote(fam));
  }
  return into;
}

/** 埋め込みの枠（iframe）の中身を出す数と、1 つの大きさの上限（超えたら箱にする） */
export const MAX_FRAMES = 12;
export const MAX_FRAME_BYTES = 1024 * 1024;
export const MAX_FONT_BYTES = 1024 * 1024;
/** Shadow DOM へ戻す CSS の合計（持ち主ごとに複製されるので、出力が膨らまないように） */
export const MAX_SHADOW_CSS_BYTES = 3 * 1024 * 1024;
export const MAX_TOTAL_BYTES = 12 * 1024 * 1024;
/** split（配る）のときの 1 つの上限。全体の上限は無い（resource-store が合計を見て古い順に手放す） */
export const MAX_SERVED_IMAGE_BYTES = 8 * 1024 * 1024;
export const MAX_SERVED_FONT_BYTES = 2 * 1024 * 1024;

const TRANSPARENT_PIXEL = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

function decodeQuotedPrintable(s: string): Buffer {
  const t = s.replace(/=\r?\n/g, "");
  const out: number[] = [];
  for (let i = 0; i < t.length; i++) {
    const ch = t.charCodeAt(i);
    if (ch === 0x3d && /^[0-9A-Fa-f]{2}$/.test(t.slice(i + 1, i + 3))) {
      out.push(parseInt(t.slice(i + 1, i + 3), 16));
      i += 2;
    } else if (ch < 0x80) out.push(ch);
    else out.push(...Buffer.from(t[i], "utf8"));
  }
  return Buffer.from(out);
}

/** MHTML を部品に分ける（Blink の出力: multipart/related・各部品は base64 か quoted-printable） */
export function parseMhtml(raw: string): MhtmlPart[] {
  const head = raw.slice(0, 4000);
  const b = /boundary="?([^"\r\n;]+)"?/i.exec(head);
  if (!b) return [];
  const delim = `--${b[1]}`;
  const chunks = raw.split(delim).slice(1);
  const parts: MhtmlPart[] = [];
  for (const chunk of chunks) {
    if (chunk.startsWith("--")) break; // 終わりの印
    const body0 = chunk.replace(/^\r?\n/, "");
    const sep = /\r?\n\r?\n/.exec(body0);
    if (!sep) continue;
    const headerText = body0.slice(0, sep.index).replace(/\r?\n[ \t]+/g, " ");
    const bodyText = body0.slice(sep.index + sep[0].length).replace(/\r?\n$/, "");
    const h: Record<string, string> = {};
    for (const line of headerText.split(/\r?\n/)) {
      const i = line.indexOf(":");
      if (i > 0) h[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
    }
    const ct = h["content-type"] ?? "application/octet-stream";
    const enc = (h["content-transfer-encoding"] ?? "").toLowerCase();
    const body = enc === "base64" ? Buffer.from(bodyText.replace(/\s+/g, ""), "base64") : enc === "quoted-printable" ? decodeQuotedPrintable(bodyText) : Buffer.from(bodyText, "binary");
    const cs = /charset="?([^";\s]+)"?/i.exec(ct);
    parts.push({
      location: (h["content-location"] ?? "").replace(/#.*$/, ""),
      contentId: (h["content-id"] ?? "").replace(/^<|>$/g, ""),
      type: ct.split(";")[0].trim().toLowerCase(),
      charset: cs?.[1] ?? "utf-8",
      body,
    });
  }
  return parts;
}

function decodeText(p: MhtmlPart): string {
  try {
    return new TextDecoder(p.charset).decode(p.body);
  } catch {
    return p.body.toString("utf8");
  }
}

/** base（ページの URL か CSS の URL）に対する絶対 URL。解釈できなければ null */
function resolveUrl(ref: string, base: string): string | null {
  const r = ref.trim();
  if (!r) return null;
  try {
    const u = new URL(r, base);
    u.hash = "";
    return u.href;
  } catch {
    return null;
  }
}

export type ReadableResult = {
  url: string;
  title: string;
  html: string;

  /** 取れた部品の数・埋め込んだ数・大きすぎて埋め込まなかった数。types は部品の種類ごとの数、unresolved は部品に無かった URL（診断用に先頭だけ） */
  stats: { parts: number; inlined: number; skipped: number; bytes: number; types: Record<string, number>; unresolved: string[] };
};

const ATTR_RE = /([^\s=/>"']+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'>]+))?/g;

function attrsOf(s: string): { name: string; value: string | null; quote: string }[] {
  const out: { name: string; value: string | null; quote: string }[] = [];
  ATTR_RE.lastIndex = 0;
  for (let m; (m = ATTR_RE.exec(s)); ) {
    const raw = m[2];
    if (raw == null) out.push({ name: m[1], value: null, quote: "" });
    else if (raw[0] === '"' || raw[0] === "'") out.push({ name: m[1], value: raw.slice(1, -1), quote: raw[0] });
    else out.push({ name: m[1], value: raw, quote: '"' });
  }
  return out;
}

/** 入力欄・選択欄・チェックの今の値（印 data-ubn ごと。v: 値、c: チェック、s: 選んだ option の番号。-1 は選ばない） */
export type FormState = Record<string, { v?: string; c?: boolean; s?: number }>;

/** 属性の値に入れるための逃がし（生の文字列から。文字参照に見える文字列も文字のまま残す） */
const escRaw = (v: string) => v.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const optAttrs = (a: string) => attrsOf(a).filter((x) => x.name.toLowerCase() !== "selected").map((x) => (x.value == null ? x.name : `${x.name}=${x.quote || '"'}${x.value}${x.quote || '"'}`));

/**
 * 入力欄・選択欄・チェックの今の値（サーバーが撮る前に集めた form。session.ts の annotateElements）を、
 * 写しの属性（value・checked・option の selected・textarea の中身）に直す。MHTML はページの JS が入れた値を写さない
 */
export function applyFormState(html: string, form: FormState | undefined): string {
  if (!form || !Object.keys(form).length) return html;
  const get = (attrText: string) => {
    const id = /\sdata-ubn="(\d+)"/.exec(attrText)?.[1];
    return id !== undefined && Object.hasOwn(form, id) ? form[id] : undefined;
  };
  // input: value・checked
  html = html.replace(/<input\b([^>]*)>/gi, (m, attrText: string) => {
    const f = get(attrText);
    if (!f || (f.v === undefined && f.c === undefined)) return m;
    const at = attrsOf(attrText.replace(/\/\s*$/, ""));
    const keep = at.filter((x) => !(f.v !== undefined && /^value$/i.test(x.name)) && !(f.c !== undefined && /^checked$/i.test(x.name)));
    const out = keep.map((x) => (x.value == null ? x.name : `${x.name}=${x.quote || '"'}${x.value}${x.quote || '"'}`));
    if (f.v !== undefined) out.push(`value="${escRaw(f.v)}"`);
    if (f.c) out.push("checked");
    return `<input ${out.join(" ")}>`;
  });
  // textarea: 中身
  html = html.replace(/<textarea\b([^>]*)>[\s\S]*?<\/textarea\s*>/gi, (m, attrText: string) => {
    const f = get(attrText);
    if (f?.v === undefined) return m;
    return `<textarea${attrText}>${f.v.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</textarea>`;
  });
  // select: n 番目の option だけを選ぶ（option の属性の selected だけを外す。class の中の語は触らない）
  html = html.replace(/<select\b([^>]*)>([\s\S]*?)<\/select\s*>/gi, (m, attrText: string, inner: string) => {
    const f = get(attrText);
    if (f?.s === undefined) return m;
    let i = 0;
    const body = inner.replace(/<option\b([^>]*)>/gi, (_o, a: string) => {
      const rest = optAttrs(a.replace(/\/\s*$/, ""));
      if (i++ === f.s) rest.push("selected");
      return `<option${rest.length ? " " + rest.join(" ") : ""}>`;
    });
    return `<select${attrText}>${body}</select>`;
  });
  return html;
}

const escAttr = (v: string) => v.replace(/&(?!(?:#\d+|#x[0-9a-f]+|[a-z][a-z0-9]*);)/gi, "&amp;").replace(/"/g, "&quot;");
const unescAttr = (v: string) => v.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'");

/** MHTML に入らないがページが読み込んだ部品（フォントなど。CDP の Page.getResourceContent で取る） */
/**
 * `:defined` を、サーバーのページで未定義だった独自の部品の印（`data-ub-undef`。session.ts の annotateElements）で
 * 置き換える。静的なコピーにはスクリプトが無く、独自の部品が全部「未定義」になって `:not(:defined)` の仮の見た目
 * （BOOTH のアイコンの横並び・大きさ）が当たるため。詳細度は同じ（疑似クラス 1 つ＝属性 1 つ）
 */
export function staticDefinedSelectors(css: string): string {
  if (!/:defined/i.test(css)) return css;
  return css.replace(/:not\(\s*:defined\s*\)/gi, "[data-ub-undef]").replace(/:defined(?![\w-])/gi, ":not([data-ub-undef])");
}

export type ExtraResource = { url: string; type: string; body: Buffer };

export function toReadable(mhtml: string, pageUrl: string, title = "", extra: ExtraResource[] = [], opts: { split?: boolean; onResource?: (id: string, type: string, body: Buffer) => void; onUrl?: (url: string) => string | null; shots?: Map<string, string>; shadowCss?: Record<string, string>; form?: FormState } = {}): ReadableResult {
  const parts = parseMhtml(mhtml);
  const stats: ReadableResult["stats"] = { parts: parts.length, inlined: 0, skipped: 0, bytes: 0, types: {}, unresolved: [] };
  for (const p of parts) stats.types[p.type] = (stats.types[p.type] ?? 0) + 1;
  const main = parts.find((p) => p.type === "text/html") ?? null;
  if (!main) return { url: pageUrl, title, html: "", stats };
  const byUrl = new Map<string, MhtmlPart>();
  for (const p of parts) if (p.location && p !== main) byUrl.set(p.location, p);
  for (const x of extra) {
    const loc = x.url.replace(/#.*$/, "");
    if (!byUrl.has(loc)) {
      byUrl.set(loc, { location: loc, contentId: "", type: x.type.toLowerCase(), charset: "utf-8", body: x.body });
      stats.types[x.type] = (stats.types[x.type] ?? 0) + 1;
    }
  }
  let budget = MAX_TOTAL_BYTES;

  const lookup = (ref: string, from: string): MhtmlPart | null => {
    const abs = resolveUrl(ref, from);
    const hit = abs ? (byUrl.get(abs) ?? null) : null;
    if (!hit && abs && stats.unresolved.length < 8) stats.unresolved.push(abs.slice(0, 120));
    return hit;
  };
  // 同じ部品（同じ画像が何度も使われる）は、上限を 1 回だけ消費する
  const done = new Map<MhtmlPart, string | null>();
  const dataUri = (p: MhtmlPart, cap: number): string | null => {
    if (done.has(p)) return done.get(p)!;
    const r = dataUriOnce(p, cap);
    done.set(p, r);
    return r;
  };
  const dataUriOnce = (p: MhtmlPart, cap: number): string | null => {
    if (opts.split) {
      // 配る形: 埋め込まず、内容の印で参照する（クライアントが近づいた画像だけ読む）。1 つの大きさだけに上限
      const lim = /font|woff|ttf|otf/.test(p.type) ? MAX_SERVED_FONT_BYTES : MAX_SERVED_IMAGE_BYTES;
      if (p.body.length > lim) {
        stats.skipped++;
        return null;
      }
      const id = crypto.createHash("sha1").update(p.type).update(p.body).digest("hex").slice(0, 16);
      opts.onResource?.(id, p.type, p.body);
      stats.inlined++;
      return `ub-res://${id}`;
    }
    if (p.body.length > cap || p.body.length > budget) {
      stats.skipped++;
      return null;
    }
    budget -= Math.ceil(p.body.length * 1.37);
    stats.inlined++;
    return `data:${p.type};base64,${p.body.toString("base64")}`;
  };

  /**
   * MHTML に無かった（サーバーのページがまだ読んでいなかった）画像は、配る形なら URL の印にする（画面が近づいたときに
   * サーバーのブラウザが取る。resource-store の registerUrl）。取れない形なら null
   */
  const remote = (ref: string, from: string): string | null => {
    if (!opts.split || !opts.onUrl) return null;
    const abs = resolveUrl(ref, from);
    if (!abs || !/^https?:/i.test(abs) || abs.length > 4000) return null;
    const id = opts.onUrl(abs);
    return id ? `ub-res://${id}` : null;
  };

  /** CSS の中の url(...) と @import を埋め込む */
  const inlineCss = (css: string, from: string, depth = 0): string => {
    let out = staticDefinedSelectors(css);
    if (depth < 3) {
      out = out.replace(/@import\s+(?:url\(\s*)?(?:"([^"]+)"|'([^']+)'|([^\s"')]+))\s*\)?[^;]*;/gi, (_m, a, b2, c) => {
        const p = lookup(a ?? b2 ?? c ?? "", from);
        return p && /css/.test(p.type) ? inlineCss(decodeText(p), resolveUrl(a ?? b2 ?? c, from) ?? from, depth + 1) : "";
      });
    }
    return out.replace(/url\(\s*("([^"]*)"|'([^']*)'|([^)\s]*))\s*\)/gi, (m, _q, a, b2, c) => {
      const ref = (a ?? b2 ?? c ?? "").trim();
      if (!ref || ref.startsWith("data:")) return m;
      const p = lookup(ref, from);
      if (!p) {
        const r = remote(ref, from);
        return r ? `url("${r}")` : "url()";
      }
      const uri = dataUri(p, /font|woff|ttf|otf/.test(p.type) ? MAX_FONT_BYTES : MAX_IMAGE_BYTES);
      return uri ? `url("${uri}")` : "url()";
    });
  };

  const byCid = new Map<string, MhtmlPart>();
  for (const p of parts) if (p.contentId) byCid.set(p.contentId, p);
  let frameCount = 0;
  /** 1 つの文書（本体か、埋め込みの枠の中身）を静的なコピーにする */
  const render = (doc: MhtmlPart, base: string, depth: number): string => {
    let html = decodeText(doc);
    // --- 動く部品・外を読む部品を除く ---
    html = html.replace(/<!--[\s\S]*?-->/g, "");
    // Blink が MHTML に書く宣言的 Shadow DOM は古い属性名（shadowmode など）。今の名前にして、描くときにも Shadow DOM になるように
    html = html.replace(/<template\b([^>]*)>/gi, (_m, a: string) =>
      `<template${a.replace(/\bshadowmode=/gi, "shadowrootmode=").replace(/\bshadowdelegatesfocus\b/gi, "shadowrootdelegatesfocus").replace(/\bshadowclonable\b/gi, "shadowrootclonable").replace(/\bshadowserializable\b/gi, "shadowrootserializable")}>`,
    );
    html = depth === 0 ? applyFormState(html, opts.form) : html;
    // Shadow DOM の中の CSS（MHTML に入らない。サーバーが撮る前に集めた opts.shadowCss、持ち主の印 data-ub-sc）を、
    // 宣言的 Shadow DOM の先頭へ <style> として戻す（下の <style> の扱いで url の解決・字体の差し込みも通る）
    if (opts.shadowCss && Object.keys(opts.shadowCss).length) {
      // 同じ部品が多いと CSS が持ち主の数だけ増えるので、差し込む量に上限（MAX_SHADOW_CSS_BYTES）。超えた分は差し込まない
      let room = MAX_SHADOW_CSS_BYTES;
      html = html.replace(/(<[a-zA-Z][\w-]*\b[^>]*\sdata-ub-sc="([\w]+)"[^>]*>\s*<template\b[^>]*\bshadowrootmode=[^>]*>)/g, (m, open: string, key: string) => {
        const css = Object.hasOwn(opts.shadowCss!, key) ? opts.shadowCss![key] : undefined;
        if (typeof css !== "string" || css.length > room) return m;
        room -= css.length;
        return `${open}<style>${css.replace(/<\/style/gi, "<\\/style")}</style>`;
      });
    }
    html = html.replace(/<script\b[\s\S]*?<\/script\s*>/gi, "");
    html = html.replace(/<script\b[^>]*\/>/gi, "");
    html = html.replace(/<noscript\b[\s\S]*?<\/noscript\s*>/gi, "");
    // 埋め込み（iframe）: MHTML に入っている中身（`cid:frame-…`）を、同じ形の静的なコピーにして入れ子の iframe（srcdoc・
    // sandbox でスクリプトなし）で出す。見えない枠（広告の連絡用など）は除く。深さ 2・数 MAX_FRAMES・大きさ MAX_FRAME_BYTES まで。
    // 中身が無い・上限を超えた枠は「[embedded content]」の箱にする（後で戻すので、下の属性の整え・字体の差し込みに触らせない）
    const frameTags: string[] = [];
    html = html.replace(/<iframe\b([^>]*)>[\s\S]*?<\/iframe\s*>/gi, (_m, attrText: string) => {
      const at = attrsOf(attrText);
      const get = (n: string) => at.find((x) => x.name.toLowerCase() === n)?.value ?? null;
      const style = get("style") ?? "";
      const w = get("width"), h = get("height");
      if (/display\s*:\s*none|visibility\s*:\s*hidden/i.test(style) || w === "0" || h === "0" || w === "1" || h === "1" || get("aria-hidden") === "true") return "";
      const keep = at
        .filter((x) => /^(width|height|class|id|title|name|data-ubn|frameborder|allowfullscreen)$/i.test(x.name) && x.value != null)
        .map((x) => `${x.name}="${escAttr(x.value!)}"`);
      if (style) keep.push(`style="${escAttr(inlineCss(unescAttr(style), base))}"`);
      const src = unescAttr(get("src") ?? "");
      const cid = /^cid:(.+)$/i.exec(src)?.[1];
      const part = cid ? byCid.get(cid) : undefined;
      let inner: string | null = null;
      if (part && part.type === "text/html" && depth < 2 && frameCount < MAX_FRAMES) {
        frameCount++;
        const r = render(part, part.location && /^https?:/i.test(part.location) ? part.location : base, depth + 1);
        if (r.length <= MAX_FRAME_BYTES) inner = r;
      }
      frameTags.push(
        inner != null
          ? `<iframe ${keep.join(" ")} data-ub-frame="1" sandbox="allow-same-origin" srcdoc="${inner.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;")}"></iframe>`
          : `<div class="ub-embed" style="padding:8px;border:1px dashed #999;color:#666;font:12px sans-serif">[embedded content]</div>`,
      );
      return `\u0000FRAME${frameTags.length - 1}\u0000`;
    });
    // canvas・video: サーバーで撮った今の絵（opts.shots。印 data-ubn → 画像の URL）があれば、同じ大きさの画像に置き換える
  if (opts.shots?.size) {
    html = html.replace(/<(canvas|video)(?![\w-])([^>]*)>[\s\S]*?<\/\1\s*>/gi, (m, _tag: string, attrText: string) => {
      const at = attrsOf(attrText);
      const ubn = at.find((x) => x.name.toLowerCase() === "data-ubn")?.value;
      const src = ubn ? opts.shots!.get(ubn) : undefined;
      if (!src) return m;
      const keep = at.filter((x) => /^(class|id|style|width|height|data-ubn|title)$/i.test(x.name) && x.value != null).map((x) => `${x.name}="${x.value}"`);
      return `<img ${keep.join(" ")} data-ub-shot="1" src="${src}" alt="">`;
    });
  }
  html = html.replace(/<(object|embed|applet)\b[\s\S]*?(<\/\1\s*>|\/>|>)/gi, "");
    html = html.replace(/<base\b[^>]*>/gi, "");
    html = html.replace(/<meta\b[^>]*http-equiv\s*=\s*["']?(refresh|content-security-policy|set-cookie)[^>]*>/gi, "");
    html = html.replace(/<link\b[^>]*rel\s*=\s*["']?(?:[^"'>]*\s)?(preload|prefetch|modulepreload|dns-prefetch|preconnect|prerender|icon|shortcut icon|apple-touch-icon|manifest|alternate|canonical)(?:\s[^"'>]*)?["']?[^>]*>/gi, "");
    html = html.replace(/<source\b[^>]*>/gi, "");

    // --- <style> を先に取り出して埋め込み、あとで戻す（本文の正規表現に触らせない） ---
    const styles: string[] = [];
    html = html.replace(/<style\b([^>]*)>([\s\S]*?)<\/style\s*>/gi, (_m, attrs: string, css: string) => {
      const media = /media\s*=\s*("[^"]*"|'[^']*')/i.exec(attrs)?.[1];
      styles.push(`<style${media ? ` media=${media}` : ""}>${inlineCss(css.replace(/<\/style/gi, "<\\/style"), base)}</style>`);
      return `\u0000STYLE${styles.length - 1}\u0000`;
    });
    // <link rel=stylesheet> → <style>。順番の並べ直し（下）のため、MHTML が移した <style>（cid:）と元の <link> を控える
    const sheetLinks: { cid: boolean; k: number | null; i: number | null }[] = [];
    html = html.replace(/<link\b[^>]*>/gi, (tag) => {
      const at = attrsOf(tag.replace(/^<link\b/i, "").replace(/\/?>$/, ""));
      const get = (n: string) => at.find((a) => a.name.toLowerCase() === n)?.value ?? null;
      if (!/stylesheet/i.test(get("rel") ?? "")) return "";
      const href = get("href");
      const k = get("data-ub-sheet");
      const entry = { cid: /^cid:/i.test(href ?? ""), k: k != null && /^\d+$/.test(k) ? Number(k) : null, i: null as number | null };
      sheetLinks.push(entry);
      const p = href ? lookup(unescAttr(href), base) : null;
      if (!p || !/css/.test(p.type)) return "";
      const media = get("media");
      styles.push(`<style${media ? ` media="${escAttr(media)}"` : ""}>${inlineCss(decodeText(p).replace(/<\/style/gi, "<\\/style"), resolveUrl(unescAttr(href!), base) ?? base)}</style>`);
      entry.i = styles.length - 1;
      return `\u0000STYLE${styles.length - 1}\u0000`;
    });
    // CSS の順番を元に戻す: MHTML は <style> を全部 <head> の先頭へ移し、<link> はその場に残すので、後勝ちの規則が
    // 入れ替わる（BOOTH の「最近見た商品」の画像が潰れた）。サーバーが撮る前に <link> へ付けた「前にある <style> の数」
    // （data-ub-sheet）と、<html> の総数（data-ub-sheets）が cid の数と合うときだけ、元の順に並べて先頭の位置へまとめる
    {
      const total = /<html\b[^>]*\sdata-ub-sheets="(\d+)"/i.exec(html)?.[1];
      const cids = sheetLinks.filter((s) => s.cid);
      const links = sheetLinks.filter((s) => !s.cid);
      if (total != null && cids.length === Number(total) && cids.length > 0 && links.length > 0 && links.every((s) => s.k != null && s.k <= cids.length)) {
        const keyed = [...cids.map((s, j) => ({ s, key: j })), ...links.map((s) => ({ s, key: s.k! - 0.5 }))].sort((a, b) => a.key - b.key);
        const order = keyed.map((x) => x.s.i).filter((i): i is number => i != null);
        if (order.length) {
          const first = Math.min(...order.map((i) => html.indexOf(`\u0000STYLE${i}\u0000`)).filter((x) => x >= 0));
          const joined = order.map((i) => `\u0000STYLE${i}\u0000`).join("");
          for (const i of order) html = html.replace(`\u0000STYLE${i}\u0000`, "");
          if (Number.isFinite(first)) html = html.slice(0, first) + joined + html.slice(first);
        }
      }
    }

    // --- すべてのタグの属性を整える ---
    html = html.replace(/<([a-zA-Z][\w:-]*)((?:\s+[^\s=/>"']+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?)*)\s*(\/?)>/g, (_m, name: string, attrText: string, slash: string) => {
      const tag = name.toLowerCase();
      const out: string[] = [];
      let imgSrc: string | null = null;
      const at = attrsOf(attrText);
      // 遅延読み込みの本当の画像の置き場（サイトごとに名前が違う）
      const dataSrc = at.find((a) => /^data-(src|original|lazy-src|lazy)$/i.test(a.name))?.value ?? null;
      for (const a of at) {
        const n = a.name.toLowerCase();
        let v = a.value;
        if (n.startsWith("on") || n === "srcdoc" || n === "srcset" || n === "sizes" || n === "ping" || n === "integrity" || n === "nonce" || n === "crossorigin" || n === "loading" || /^data-(src|srcset|original|lazy-src|lazy)$/.test(n)) continue;
        if (v != null) {
          if (n === "style") v = escAttr(inlineCss(unescAttr(v), base));
          else if ((tag === "img" || tag === "input" || tag === "video" || tag === "image") && (n === "src" || n === "poster" || n === "href" || n === "xlink:href")) {
            const ref = unescAttr(v);
            if (ref.startsWith("data:") || ref.startsWith("ub-res://")) imgSrc = v;
            else {
              const p = lookup(ref, base);
              const uri = p ? dataUri(p, MAX_IMAGE_BYTES) : remote(ref, base);
              v = uri ?? TRANSPARENT_PIXEL;
              if (n === "src") imgSrc = v;
            }
          } else if ((tag === "a" || tag === "area") && n === "href") {
            const ref = unescAttr(v);
            if (/^\s*javascript:/i.test(ref)) v = "#";
            else if (!ref.startsWith("#") && !/^(mailto|tel|data):/i.test(ref)) v = escAttr(resolveUrl(ref, base) ?? ref);
          } else if (tag === "form" && n === "action") {
            v = escAttr(resolveUrl(unescAttr(v), base) ?? unescAttr(v));
          } else if (n === "target" && (tag === "a" || tag === "form")) {
            continue; // 押された先はこちらで取り次ぐ
          }
        }
        out.push(v == null ? a.name : `${a.name}="${v}"`);
      }
      // 画像: 遅延読み込み（src が空・ひな形のまま data-src にある）
      if (tag === "img" && dataSrc && (!imgSrc || imgSrc === TRANSPARENT_PIXEL || /^data:image\/(gif|svg)/i.test(unescAttr(imgSrc)))) {
        const p = lookup(unescAttr(dataSrc), base);
        const uri = p ? dataUri(p, MAX_IMAGE_BYTES) : remote(unescAttr(dataSrc), base);
        if (uri) {
          const i = out.findIndex((x) => /^src=/i.test(x));
          if (i >= 0) out[i] = `src="${uri}"`;
          else out.push(`src="${uri}"`);
        }
      }
      // 配る形: 近づいた画像だけ読む（ネイティブの遅延読み込み）
      if (tag === "img" && opts.split) out.push('loading="lazy"', 'decoding="async"');
      return `<${name}${out.length ? " " + out.join(" ") : ""}${slash ? " /" : ""}>`;
    });

    // 字体: ページが中身を持てたウェブフォントの名前を集め、それ以外（端末の字体）より前に UI の字体を挟む
    const webFamilies = new Set<string>();
    for (const st of styles) loadedWebFamilies(st, webFamilies);
    html = html.replace(/\u0000STYLE(\d+)\u0000/g, (_m, i: string) => withFontFallback(styles[Number(i)] ?? "", webFamilies));
    html = html.replace(/(<[a-zA-Z][^>]*?\sstyle=")([^"]*font[^"]*)(")/g, (_m, a: string, v: string, z: string) => `${a}${escAttr(withUiFontDecls(unescAttr(v), webFamilies))}${z}`);

    html = html.replace(/\u0000FRAME(\d+)\u0000/g, (_m, i: string) => frameTags[Number(i)] ?? "");

    // --- 外を読まない・スクリプトなしの CSP と、文字コード ---
    // 配る形では、画像・フォントはこちら（画面と同じ生まれ）から読む。`__UB_ORIGIN__` は画面が自分の生まれに置き換える
    const origin = opts.split ? " __UB_ORIGIN__" : "";
    const csp = `default-src 'none'; img-src data:${origin}; style-src 'unsafe-inline' data:${origin}; font-src data:${origin}; media-src data:; form-action 'none'; base-uri 'none'`;
    const metas = `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><style>html{font-family:"UBMurecho",sans-serif}code,kbd,samp,pre{font-family:"UBCode","UBMurecho",monospace}</style>`;
    if (/<head\b[^>]*>/i.test(html)) html = html.replace(/<head\b[^>]*>/i, (m) => `${m}${metas}`);
    else if (/<html\b[^>]*>/i.test(html)) html = html.replace(/<html\b[^>]*>/i, (m) => `${m}<head>${metas}</head>`);
    else html = `<!doctype html><html><head>${metas}</head><body>${html}</body></html>`;
    if (!/^\s*<!doctype/i.test(html)) html = `<!doctype html>${html}`;
    return html;
  };
  const html = render(main, pageUrl || main.location, 0);
  stats.bytes = Buffer.byteLength(html);
  return { url: pageUrl, title, html, stats };
}

// ---------------------------------------------------------------------------
// フォント: MHTML にも CDP の Page.getResourceContent にも入らないので、ページが読み込んだフォントの URL
// （Page.getResourceTree）だけを、サーバーから公開の URL として取る（Cookie は付けない）。
// 内部ネットワークへ向かわないよう、ローカル・私用アドレスのホストは取りに行かない
// ---------------------------------------------------------------------------

export function isPublicHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!h || h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal") || h.endsWith(".lan")) return false;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h)) {
    const [a, b] = h.split(".").map(Number);
    if (a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127)) return false;
  }
  if (h.includes(":")) return false; // IPv6 の直指定は取らない
  return true;
}

/**
 * 取ったフォントを URL で覚える（取り直しのたびにネットへ行かない。BOOTH で毎回 150〜250ms かかっていた）。
 * 合計 FONT_CACHE_BYTES まで・古い順に手放す。取れなかった URL も 10 分は覚えて取りに行かない
 */
const FONT_CACHE_BYTES = 48 * 1024 * 1024;
const FONT_MISS_MS = 10 * 60_000;
const fontCache = new Map<string, ExtraResource | { miss: number }>();
let fontCacheBytes = 0;
function rememberFont(url: string, v: ExtraResource | { miss: number }) {
  const old = fontCache.get(url);
  if (old && "body" in old) fontCacheBytes -= old.body.length;
  fontCache.delete(url);
  fontCache.set(url, v);
  if ("body" in v) fontCacheBytes += v.body.length;
  for (const [k, x] of fontCache) {
    if (fontCacheBytes <= FONT_CACHE_BYTES) break;
    if ("body" in x) fontCacheBytes -= x.body.length;
    fontCache.delete(k);
  }
}
/** 試験用: 覚えたフォントを捨てる */
export function clearFontCache() {
  fontCache.clear();
  fontCacheBytes = 0;
}

export async function fetchFonts(
  fonts: { url: string; mime: string }[],
  referer: string,
  fetcher: (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<{ ok: boolean; headers: { get(n: string): string | null }; arrayBuffer(): Promise<ArrayBuffer> }> = (u, i) => fetch(u, { ...i, redirect: "follow" }),
): Promise<ExtraResource[]> {
  const out: ExtraResource[] = [];
  await Promise.all(
    fonts.slice(0, 40).map(async (f) => {
      const hit = fontCache.get(f.url);
      if (hit) {
        if ("body" in hit) {
          rememberFont(f.url, hit); // 使った順を新しくする
          out.push(hit);
          return;
        }
        if (Date.now() - hit.miss < FONT_MISS_MS) return;
      }
      const got = await (async (): Promise<ExtraResource | null> => {
        try {
          const u = new URL(f.url);
          if (!/^https?:$/.test(u.protocol) || !isPublicHost(u.hostname)) return null;
          const ctl = new AbortController();
          const timer = setTimeout(() => ctl.abort(), 8000);
          try {
            const res = await fetcher(u.href, { headers: { Referer: referer, Accept: "*/*", "User-Agent": "Mozilla/5.0 (unibridge reader)" }, signal: ctl.signal });
            if (!res.ok) return null;
            const len = Number(res.headers.get("content-length") ?? 0);
            if (len > MAX_FONT_BYTES) return null;
            const buf = Buffer.from(await res.arrayBuffer());
            if (buf.length === 0 || buf.length > MAX_FONT_BYTES) return null;
            return { url: f.url, type: f.mime || "font/woff2", body: buf };
          } finally {
            clearTimeout(timer);
          }
        } catch {
          return null; // 取れないフォントは飛ばす
        }
      })();
      if (got) out.push(got);
      rememberFont(f.url, got ?? { miss: Date.now() });
    }),
  );
  return out;
}
