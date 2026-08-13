import type { Metadata, Viewport } from "next";
import { cookies, headers } from "next/headers";
import { Geist, Geist_Mono } from "next/font/google";
import { ThemeWatcher } from "./components/ThemeWatcher";
import { LocaleProvider } from "./context/LocaleContext";
import { THEME_INIT_SCRIPT } from "@/lib/theme";
import {
  LOCALE_COOKIE,
  choiceFromCookieValue,
  localeFromAcceptLanguage,
} from "@/lib/i18n/locale";
import { translate } from "@/lib/i18n";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

/** タブの説明も表示言語に合わせる（`layout.tsx` は言語を知っている） */
export async function generateMetadata(): Promise<Metadata> {
  const { locale } = await resolveLocale();
  return { title: "unibridge", description: translate(locale, "app.description") };
}

/** スマホ実機で使うため、ビューポートを実幅に合わせる */
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
};

/**
 * 表示言語をここで決める。
 *
 * **クライアントで決めるとリロードのたびに一瞬日本語が出る。**
 * cookieに選択が入っていればそれ、無ければ `Accept-Language` を見る
 * （理由は `lib/i18n/locale.ts` の頭）。
 */
async function resolveLocale() {
  const [cookieStore, headerList] = await Promise.all([cookies(), headers()]);
  const choice = choiceFromCookieValue(cookieStore.get(LOCALE_COOKIE)?.value);
  const locale =
    choice === "system"
      ? localeFromAcceptLanguage(headerList.get("accept-language"))
      : choice;
  return { choice, locale };
}

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const { choice, locale } = await resolveLocale();

  return (
    // suppressHydrationWarning: 下のスクリプトが描画前に `data-theme` を立てるため、
    // サーバーが返したHTMLとクライアントの`<html>`の属性は必ず食い違う
    <html
      lang={locale}
      className={`${geistSans.variable} ${geistMono.variable}`}
      suppressHydrationWarning
    >
      <body>
        {/*
          テーマを描画前に当てる。**`<body>`の先頭でなければ意味が無い**
          （後ろに置くと、その手前までが既定のダークで一度描かれてから切り替わる）。
          `next/script` の `beforeInteractive` はルートレイアウトの`<body>`末尾に
          置く前提なので、この用途には使わない
        */}
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
        <ThemeWatcher />
        <LocaleProvider initialLocale={locale} initialChoice={choice}>
          {children}
        </LocaleProvider>
      </body>
    </html>
  );
}
