/**
 * 表示言語の選択。
 *
 * **保存先はテーマ（`theme.ts`）と同じく端末ごと。ただし置き場はcookie。**
 * localStorageではない理由は1つだけで、**サーバーが読めないと最初の1描画が
 * 日本語になる**から。テーマは `<body>` の先頭のスクリプトが描画前に
 * `data-theme` を立てれば済むが、**文字はそれでは差し替わらない**。
 * localStorageで持つと、英語にしている人がリロードするたびに
 * ヘッダだけ一瞬日本語で出てから切り替わることになる。
 *
 * cookieなら `layout.tsx`（サーバー）が読んで**最初から正しい言語で描ける**。
 * 端末ごとという性質は変わらない（スマホとPCで別々に決められる）。
 */

export type Locale = "ja" | "en";
/** 設定パネルでの選択。"system" は端末の設定に従う */
export type LocaleChoice = "system" | Locale;

export const LOCALE_COOKIE = "unibridge-locale";
/** 言語を見分けられないときの言語（日本語以外は英語にする共通の決まり） */
export const DEFAULT_LOCALE: Locale = "en";

export function isLocale(v: unknown): v is Locale {
  return v === "ja" || v === "en";
}

export function isLocaleChoice(v: unknown): v is LocaleChoice {
  return v === "system" || isLocale(v);
}

/**
 * 言語のタグの並びから表示言語を決める。
 *
 * **いちばん手前の言語が日本語なら日本語、それ以外は英語**（共通の決まり）。
 * 2 番目以降は見ない: フランス語・日本語の順の人は、フランス語の訳が無いので英語にする。
 */
export function localeFromTags(tags: readonly string[]): Locale {
  const first = tags.map((t) => t.split(";")[0]?.trim().toLowerCase() ?? "").find((t) => t && t !== "*");
  return first?.startsWith("ja") ? "ja" : DEFAULT_LOCALE;
}

/** `Accept-Language` から言語を決める（サーバー側）。品質値は付いた順に並ぶ前提で見ない */
export function localeFromAcceptLanguage(header: string | null): Locale {
  return header ? localeFromTags(header.split(",")) : DEFAULT_LOCALE;
}

/** 端末の設定（"system" のときに当たる言語。クライアント側） */
export function systemLocale(): Locale {
  if (typeof navigator === "undefined") return DEFAULT_LOCALE;
  return localeFromTags(navigator.languages?.length ? navigator.languages : [navigator.language]);
}

/** cookieの値から選択を読む（サーバー・クライアント共通の純粋関数） */
export function choiceFromCookieValue(v: string | undefined): LocaleChoice {
  return isLocale(v) ? v : "system";
}

/** ブラウザのcookieから選択を読む */
export function readLocaleChoice(): LocaleChoice {
  if (typeof document === "undefined") return "system";
  const hit = document.cookie
    .split("; ")
    .find((c) => c.startsWith(`${LOCALE_COOKIE}=`));
  return choiceFromCookieValue(hit?.slice(LOCALE_COOKIE.length + 1));
}

/**
 * 選択を保存する。
 *
 * "system" は**保存を消す**（既定値として残すと、後で既定を変えたときに
 * 古い選択に縛られる。`theme.ts` の "system" と同じ考え方）。
 *
 * `max-age` は1年。`SameSite=Lax` で足りる（他所から埋め込まれる画面ではない）。
 */
export function writeLocaleChoice(choice: LocaleChoice): void {
  if (typeof document === "undefined") return;
  if (choice === "system") {
    document.cookie = `${LOCALE_COOKIE}=; path=/; max-age=0; samesite=lax`;
  } else {
    document.cookie = `${LOCALE_COOKIE}=${choice}; path=/; max-age=31536000; samesite=lax`;
  }
}

/**
 * `Intl` に渡すロケールタグ。
 *
 * **日付と数の書式は辞書では吸収できない**ので、表示言語から引く。
 * `toLocaleString()` を引数無しで呼ぶと**ブラウザの設定**に従ってしまい、
 * 設定パネルで選んだ言語と食い違う（英語にしているのに日付だけ日本語式になる）。
 */
export function intlTag(locale: Locale): string {
  return locale === "ja" ? "ja-JP" : "en-US";
}

/** 選択を実際の言語に解決する（クライアント側） */
export function resolveLocale(choice: LocaleChoice): Locale {
  return choice === "system" ? systemLocale() : choice;
}
