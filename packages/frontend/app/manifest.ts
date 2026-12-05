import type { MetadataRoute } from "next";
import { cookies, headers } from "next/headers";
import { translate } from "@/lib/i18n";
import { LOCALE_COOKIE, choiceFromCookieValue, localeFromAcceptLanguage } from "@/lib/i18n/locale";

/**
 * ホーム画面に置くための情報（Web App Manifest）。★iPhone・iPad の Safari は、ホーム画面に追加して開いた
 * ときだけプッシュ通知を受け取れる（iOS 16.4 から）。そのために置く（2026-11-19）
 */
export default async function manifest(): Promise<MetadataRoute.Manifest> {
  // 説明も表示言語に合わせる（layout.tsx と同じ決め方: cookie の選択、無ければ Accept-Language）
  const [cookieStore, headerList] = await Promise.all([cookies(), headers()]);
  const choice = choiceFromCookieValue(cookieStore.get(LOCALE_COOKIE)?.value);
  const locale = choice === "system" ? localeFromAcceptLanguage(headerList.get("accept-language")) : choice;
  return {
    name: "unibridge",
    short_name: "unibridge",
    description: translate(locale, "app.description"),
    start_url: "/",
    display: "standalone",
    background_color: "#1e1e1e",
    theme_color: "#1e1e1e",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
  };
}
