import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { ThemeWatcher } from "./components/ThemeWatcher";
import { THEME_INIT_SCRIPT } from "@/lib/theme";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "unibridge",
  description: "Unityアバター編集Web UIリモートクライアント",
};

/** スマホ実機で使うため、ビューポートを実幅に合わせる */
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    // suppressHydrationWarning: 下のスクリプトが描画前に `data-theme` を立てるため、
    // サーバーが返したHTMLとクライアントの`<html>`の属性は必ず食い違う
    <html
      lang="ja"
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
        {children}
      </body>
    </html>
  );
}
