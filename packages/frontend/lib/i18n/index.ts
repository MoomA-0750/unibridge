/**
 * 言語ファイルの引き方。
 *
 * **キーの正は `ja.ts`。** `en.ts` は `Record<MessageKey, string>` で受けるので、
 * キーが1つ足りないだけで `tsc --noEmit` が落ちる。**これが訳し漏れの検出器**で、
 * 画面を一枚ずつ見て回らなくても漏れが出る（ライブラリを入れず自前にした理由）。
 *
 * 複数形は持たない。英語側だけの都合なので、必要な箇所は**キーを分ける**
 * （`n_files_one` / `n_files_other` のように辞書側で解決させると、
 * 日本語側に意味の無い区別が生まれる）。
 */

import { ja } from "./ja";
import { en } from "./en";
import type { Locale } from "./locale";

export type MessageKey = keyof typeof ja;
export type MessageParams = Record<string, string | number>;

const DICTIONARIES: Record<Locale, Record<MessageKey, string>> = { ja, en };

/**
 * `{name}` を置き換える。
 *
 * 値が渡されなかったプレースホルダは**そのまま残す**。空文字に潰すと
 * 「◯◯に失敗しました」だけが出て、何に失敗したのか分からない文が画面に出る。
 * 残っていれば `{path}` と見えるので、渡し忘れに気づける。
 */
function interpolate(template: string, params?: MessageParams): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (whole, name: string) =>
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
  const dict = DICTIONARIES[locale] ?? ja;
  return interpolate(dict[key] ?? ja[key] ?? key, params);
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
