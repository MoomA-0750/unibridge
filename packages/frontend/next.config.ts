import type { NextConfig } from "next";
import { execSync } from "node:child_process";

/**
 * この画面の版（git の commit。取れなければ起動の時刻）。画面に焼き込み、`/ub-build` でも返す。
 * ★前から開いたままのタブは古い版のまま動き、新しい版を出したあとも古い作りでアップロードの依頼を
 *   受け持っていた（2026-11-14）。開いている画面が自分の版と配っている版を比べ、違えば読み込み直しを促す
 */
const buildId = (() => {
  try {
    return execSync("git rev-parse --short HEAD", { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
  } catch {
    return `t${Date.now().toString(36)}`;
  }
})();

/**
 * backend（Hono）のオリジン。
 * frontendのサーバープロセスからbackendへ中継するだけなので既定はlocalhostでよい。
 * backendを別ホストで動かす場合のみ UNIBRIDGE_BACKEND_ORIGIN で上書きする。
 */
const backendOrigin =
  process.env.UNIBRIDGE_BACKEND_ORIGIN ?? "http://127.0.0.1:3001";

const nextConfig: NextConfig = {
  env: {
    NEXT_PUBLIC_UB_BUILD: buildId,
  },
  /**
   * 本番のビルドの置き場。tofu では2つの置き場を交互に使い、今動いている画面とは別の所に
   * ビルドしてから入れ替える（scripts/prod/front.ps1）。ビルドの間も画面が止まらず、
   * ビルドに失敗しても前の画面が動き続ける。指定が無ければ Next の既定（.next）
   */
  distDir: process.env.UNIBRIDGE_NEXT_DIST_DIR || ".next",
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
  experimental: {
    /**
     * ★中継は既定で30秒しか待たず、Unity の起動を挟む同期の要求（窓の一覧・撮影）が
     *   "socket hang up" で切れていた（GUI モードへ切り替えた直後の一覧で起きた）。
     *   backend 側の常駐への要求の上限（11分）に起動の時間を足した長さまで待つ
     */
    proxyTimeout: 15 * 60 * 1000,
  },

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
    // Tailscale の tailnet の名前が変わった（2026-10-06 時点）
    "general-console.tailnet.example",
    "198.51.100.113",
    "192.0.2.98",
  ],
};

export default nextConfig;
