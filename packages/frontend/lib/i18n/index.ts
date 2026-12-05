/**
 * 言語ファイルの引き方。
 *
 * **キーの正は `ja.ts`。** `en.ts` は `Record<MessageKey, string>` で受けるので、
 * キーが1つ足りないだけで `tsc --noEmit` が落ちる。**これが訳し漏れの検出器**で、
 * 画面を一枚ずつ見て回らなくても漏れが出る（ライブラリを入れず自前にした理由）。
 *
 * 複数形は ICU MessageFormat の plural の書き方の一部を辞書の中に書く:
 * `"{count, plural, one {# item} other {# items}}"`。枝は `Intl.PluralRules` で
 * 表示言語の規則から選ぶ（`=0` のような数の指定も使える）。`#` はその数を
 * 地域の書式で出したもの。日本語は区別が無いので普通の `{count}` で書く。
 */

import { ja } from "./ja";
import { en } from "./en";
import { intlTag, type Locale } from "./locale";

export type MessageKey = keyof typeof ja;
export type MessageParams = Record<string, string | number>;

const DICTIONARIES: Record<Locale, Record<MessageKey, string>> = { ja, en };

/** 訳が無い・言語が分からないときに戻る言語（共通の決まり: 英語に戻す） */
const FALLBACK: Record<MessageKey, string> = en;

/** `{` の対になる `}` の位置（枝の中の `{name}` を飛ばす） */
function matchingBrace(s: string, open: number): number {
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    if (s[i] === "{") depth++;
    else if (s[i] === "}" && --depth === 0) return i;
  }
  return -1;
}

/** `{count, plural, one {…} other {…}}` を表示言語の規則で 1 つの枝にする */
function selectPlurals(template: string, locale: Locale, params: MessageParams): string {
  const head = /\{(\w+),\s*plural,/g;
  let out = "";
  let last = 0;
  for (let m = head.exec(template); m; m = head.exec(template)) {
    const end = matchingBrace(template, m.index);
    if (end < 0) break;
    const name = m[1];
    const body = template.slice(m.index + m[0].length, end);
    const branches = new Map<string, string>();
    for (let i = 0; i < body.length; ) {
      const sel = /^\s*(=?\w+)\s*\{/.exec(body.slice(i));
      if (!sel) break;
      const open = i + sel[0].length - 1;
      const close = matchingBrace(body, open);
      if (close < 0) break;
      branches.set(sel[1], body.slice(open + 1, close));
      i = close + 1;
    }
    const raw = params[name];
    const n = typeof raw === "number" ? raw : Number(raw);
    let chosen = branches.get("other") ?? "";
    if (Number.isFinite(n)) {
      chosen =
        branches.get(`=${n}`) ??
        branches.get(new Intl.PluralRules(intlTag(locale)).select(n)) ??
        chosen;
      chosen = chosen.replace(/#/g, new Intl.NumberFormat(intlTag(locale)).format(n));
    }
    out += template.slice(last, m.index) + chosen;
    last = end + 1;
    head.lastIndex = last;
  }
  return out + template.slice(last);
}

/**
 * `{name}` を置き換える。
 *
 * 値が渡されなかったプレースホルダは**そのまま残す**。空文字に潰すと
 * 「◯◯に失敗しました」だけが出て、何に失敗したのか分からない文が画面に出る。
 * 残っていれば `{path}` と見えるので、渡し忘れに気づける。
 */
function interpolate(template: string, locale: Locale, params?: MessageParams): string {
  if (!params) return template;
  return selectPlurals(template, locale, params).replace(/\{(\w+)\}/g, (whole, name: string) =>
    name in params ? String(params[name]) : whole,
  );
}

/** そのキーが辞書にあるか（backendから来る文字列で引く時に使う） */
export function hasKey(key: string): key is MessageKey {
  return key in ja;
}

export function translate(
  locale: Locale,
  key: MessageKey,
  params?: MessageParams,
): string {
  const dict = DICTIONARIES[locale] ?? FALLBACK;
  return interpolate(dict[key] ?? FALLBACK[key] ?? key, DICTIONARIES[locale] ? locale : "en", params);
}

/**
 * backendが返したコードを訳す。
 *
 * **辞書に無ければ `null`。** backendは `{ error }` に英語の文章も載せてくるので、
 * 呼び側はそれを出せる（`context.md` 5章）。frontendだけ古い・
 * backendだけ新しい、という組み合わせでも画面が空にならない。
 */
export function translateCode(
  locale: Locale,
  code: string,
  params?: MessageParams,
): string | null {
  const key = `error.${code}` as MessageKey;
  if (!(key in ja)) return null;
  return translate(locale, key, params);
}

/**
 * 文字列で運ばれてきた失敗の理由の取り決め `ub:<code>{<差し込みの JSON>} <英語の本文>`。
 * backend の `api-errors.ts`（CODED_TEXT・errorText）と Unity 側の `UnibridgeError.cs` と同じ形。
 * ジョブの失敗の理由（failedReason）・履歴の失敗の理由・Unity 側が結果に書いた理由がこの形で来る
 */
const CODED_TEXT = /ub:([a-z0-9_]+(?:\.[a-z0-9_]+)*)(\{(?:[^"{}]|"(?:[^"\\]|\\.)*")*\}) ?([^\r\n]*)/;

export function parseCodedText(
  text: string,
): { code: string; params: MessageParams; message: string; index: number; length: number } | null {
  const m = CODED_TEXT.exec(text);
  if (!m) return null;
  try {
    const raw = JSON.parse(m[2]) as Record<string, unknown>;
    const params: MessageParams = {};
    for (const [k, v] of Object.entries(raw)) params[k] = typeof v === "number" ? v : String(v ?? "");
    return { code: m[1], params, message: m[3].trim(), index: m.index, length: m[0].length };
  } catch {
    return null;
  }
}

/**
 * 文字列の失敗の理由（とジョブの名前）を表示言語にする。取り決めの形の所だけを訳し（辞書に無ければ英語の本文。印は外す）、
 * 前後の文はそのまま。形が無ければ元のまま返す
 */
export function localizeReason(locale: Locale, text: string): string {
  const p = parseCodedText(text);
  if (!p) return text;
  // 失敗は `error.<code>`、それ以外（ジョブの名前 `job_label.*` など）はキーそのもの
  const translated =
    translateCode(locale, p.code, p.params) ??
    (hasKey(p.code) ? translate(locale, p.code, p.params) : null) ??
    (p.message || p.code);
  return text.slice(0, p.index) + translated + text.slice(p.index + p.length);
}

/**
 * 画面に出すことが決まっている失敗。**訳す前のキーのまま運ぶ。**
 *
 * 投げる場所（contextやコールバックの中）と出す場所（`ErrorNotice`）が
 * 離れていて、投げる側では言語が分からない。文字列にしてしまうと
 * そこで言語が固定され、切り替えても直らない。
 */
export class UiError extends Error {
  constructor(
    readonly key: MessageKey,
    readonly params?: MessageParams,
  ) {
    super(key);
    this.name = "UiError";
  }
}

export type { Locale };
