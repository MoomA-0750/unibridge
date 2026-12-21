import type { NextConfig } from "next";
import { execSync } from "node:child_process";
import path from "node:path";

/**
 * この画面の版（git の commit。取れなければ起動の時刻）。画面に焼き込み、`/ub-build` でも返す。
 * ★前から開いたままのタブは古い版のまま動き、新しい版を出したあとも古い作りでアップロードの依頼を
 *   受け持っていた（2026-11-14）。開いている画面が自分の版と配っている版を比べ、違えば読み込み直しを促す
 */
const buildId = (() => {
  if (process.env.UNIBRIDGE_BUILD_ID) return process.env.UNIBRIDGE_BUILD_ID; // git の無い所（配る物の組み立て）で組むとき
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

/**
 * 配る物（Windows アプリ）を組むときだけ standalone にする（2026-11-22）。指定が無い今までの立て方（next start）は変えない。
 * 追う範囲は、依存の node_modules を含む根（ワークスペースの根。配る物の組み立てでは deploy した置き場を UNIBRIDGE_TRACE_ROOT で渡す）
 */
const standalone = process.env.UNIBRIDGE_NEXT_STANDALONE === "1";

const nextConfig: NextConfig = {
  ...(standalone ? { output: "standalone" as const, outputFileTracingRoot: process.env.UNIBRIDGE_TRACE_ROOT || path.join(__dirname, "..", "..") } : {}),
  env: {
    NEXT_PUBLIC_UB_BUILD: buildId,
  },
  /**
   * 本番のビルドの置き場。検証機 では2つの置き場を交互に使い、今動いている画面とは別の所に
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
   * が成り立つ。とくに2が重要で、スマホから `http://unity-host.tailnet.example:3000`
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

  /**
   * 静的でない応答のキャッシュ（2026-11-20、リロードの転送量を測って直した）。
   * hash 付きの /_next/static は Next が public, max-age=31536000, immutable を付けるので触らない。
   *   - favicon: Next の app/favicon.ico は max-age=0・ETag 無しで、リロードのたびに 26KB を取り直していた。
   *     画面は ?<hash> 付きで読むので、変わると URL も変わる。hash の無い /favicon.ico も同じ扱い（古くても 1 週間）
   *   - 画面（HTML）: 言語・テーマ・端末をクッキーと要求の頭から決めるので、要求ごとに作る（Next が no-store を付ける）
   */
  async headers() {
    return [
      {
        source: "/favicon.ico",
        headers: [{ key: "Cache-Control", value: "public, max-age=604800" }],
      },
    ];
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
  // 実機の接続元（各端末の LAN・Tailscale のアドレスや名前）はリポジトリに書かず、
  // packages/frontend/.env.local（git に入らない）の UNIBRIDGE_DEV_ORIGINS にカンマ区切りで書く。
  // 例: UNIBRIDGE_DEV_ORIGINS=192.0.2.5,unity-host.tailnet.example
  allowedDevOrigins: (process.env.UNIBRIDGE_DEV_ORIGINS ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean),
};

export default nextConfig;
