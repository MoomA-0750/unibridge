import type { Metadata, Viewport } from "next";
import { cookies, headers } from "next/headers";
import { Murecho, Source_Code_Pro } from "next/font/google";
import { ThemeWatcher } from "./components/ThemeWatcher";
import { SegmentGlide } from "./components/SegmentGlide";
import { Toaster } from "./components/Toaster";
import { StaleBuildBanner } from "./components/StaleBuildBanner";
import { ViewingBeacon } from "./components/ViewingBeacon";
import { LocaleProvider } from "./context/LocaleContext";
import { THEME_INIT_SCRIPT } from "@/lib/theme";

import {
  LOCALE_COOKIE,
  choiceFromCookieValue,
  localeFromAcceptLanguage,
} from "@/lib/i18n/locale";
import { translate } from "@/lib/i18n";
import "./globals.css";

// 画面の文字。日本語も同じ書体で揃う可変フォント（Google Fonts の Murecho）。
// 日本語の字形は Google が文字の範囲ごとに分けて配っているので、使う文字の分だけ読み込まれる
const sans = Murecho({
  variable: "--font-sans",
  weight: "variable",
  subsets: ["latin"],
});

// 等幅の字（コンソール・コード）。本人が Murecho と見比べて Source Code Pro に決めた（2026-11-19）
const codeMono = Source_Code_Pro({
  variable: "--font-code",
  subsets: ["latin"],
});

/** タブの説明も表示言語に合わせる（`layout.tsx` は言語を知っている） */
export async function generateMetadata(): Promise<Metadata> {
  const { locale } = await resolveLocale();
  return {
    title: "unibridge",
    description: translate(locale, "app.description"),
    // iPhone・iPad でホーム画面に追加したとき、アプリとして開く（プッシュ通知はこの形でしか受け取れない）
    // 状態バーは不透明（default）。透かすと画面が帯の下に入り、iOS が上の道具の並びをぼかした（ThemeWatcher が色を合わせる）
    appleWebApp: { capable: true, title: "unibridge", statusBarStyle: "default" },
    icons: { apple: "/apple-touch-icon.png" },
  };
}

/**
 * スマホ実機で使うため、ビューポートを実幅に合わせる。
 *
 * iPhone・iPad の Safari は、字が 16px より小さい入力欄を押すと画面を拡大する（Claude の入力欄などで
 * 押すたびに拡大された。2026-11-18、本人の要望）。拡大の上限を 1 にすると、押したときの自動拡大だけが
 * 止まり、指で広げる拡大は iOS では今までどおりできる。Android ではこの指定で指の拡大まで止まるので、
 * iOS のときだけ付ける（字を 16px にすると、そろえた字の大きさ 13px と入力欄だけ合わなくなる）。
 * ★描画前のスクリプトで viewport の meta に足していたが、Next が読み込み後に head を作り直して元に戻り、
 *   拡大は止まらなかった。サーバーで端末を見分けて、最初から付けて返す
 */
export async function generateViewport(): Promise<Viewport> {
  const ua = (await headers()).get("user-agent") ?? "";
  // iPadOS の「デスクトップ用サイト」は Mac の名乗りになるので、Safari の Mac も含める（Mac には入力欄の自動拡大が無いので害は無い）
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && /Safari/.test(ua) && !/Chrome|Firefox/.test(ua));
  return { width: "device-width", initialScale: 1, ...(ios ? { maximumScale: 1 } : {}) };
}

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
      className={`${sans.variable} ${codeMono.variable}`}
      // ★iPhone の Safari が長い段落の字だけを勝手に大きくする（文字の自動拡大）のを止める。Safari が読むのは
      //   -webkit- の付いた方だけだが、globals.css に書いた分は CSS の圧縮で消され（標準の text-size-adjust だけが
      //   残った）、Claude の返答で長い段落・吹き出しだけ大きく、表・短い行は小さく出ていた（2026-11-18、本人の報告）。
      //   圧縮を通らないよう、ここに直に書く
      style={{ WebkitTextSizeAdjust: "100%" }}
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
        <SegmentGlide />
        <Toaster />
        <ViewingBeacon />
        <LocaleProvider initialLocale={locale} initialChoice={choice}>
          <StaleBuildBanner />
          {children}
        </LocaleProvider>
      </body>
    </html>
  );
}
