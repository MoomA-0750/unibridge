import type { NextConfig } from "next";

/**
 * backend（Hono）のオリジン。
 * frontendのサーバープロセスからbackendへ中継するだけなので既定はlocalhostでよい。
 * backendを別ホストで動かす場合のみ UNIBRIDGE_BACKEND_ORIGIN で上書きする。
 */
const backendOrigin =
  process.env.UNIBRIDGE_BACKEND_ORIGIN ?? "http://127.0.0.1:3001";

const nextConfig: NextConfig = {
  /**
   * `/api/*` をbackendへリライトして中継する。
   *
   * こうする理由:
   * ブラウザから見た通信先がNext.jsのオリジン1つだけになるので、
   *   1. CORSの設定が一切不要になる
   *   2. クライアント側にbackendのURLを持たせなくて済む
   * が成り立つ。とくに2が重要で、スマホから `http://to-fu.tailnet.example:3000`
   * を開いた場合にクライアントJSが `localhost:3001` を叩くと
   * 「スマホ自身の3001番」を指してしまい繋がらない。リライトなら
   * localhost / LAN / Tailscale のどこから開いても同じ設定で動く。
   */
  async rewrites() {
    return [
      {
        source: "/api/:path*",
        destination: `${backendOrigin}/api/:path*`,
      },
    ];
  },

  /**
   * Next.jsは開発時、dev用アセットへのクロスオリジンリクエストを既定でブロックする。
   * Tailscale経由でスマホ実機から開発サーバーに接続するため、その経路を明示的に許可する。
   * （本番ビルドには影響しない設定）
   */
  allowedDevOrigins: [
    // MacBook（macOS。現在の開発ホスト）
    "198.51.100.104",
    "192.0.2.15",
    // to-fu（Windows）
    "to-fu.tailnet.example",
    "198.51.100.11",
    "192.0.2.5",
    // gco（Fedora Linux 44）
    "general-console.tailnet.example",
    "198.51.100.113",
    "192.0.2.98",
  ],
};

export default nextConfig;
