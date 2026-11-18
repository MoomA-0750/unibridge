import type { MetadataRoute } from "next";

/**
 * ホーム画面に置くための情報（Web App Manifest）。★iPhone・iPad の Safari は、ホーム画面に追加して開いた
 * ときだけプッシュ通知を受け取れる（iOS 16.4 から）。そのために置く（2026-11-19）
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "unibridge",
    short_name: "unibridge",
    description: "Unity をブラウザから操作する",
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
