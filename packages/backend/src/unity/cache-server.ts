import net from "net";
import { reportLog } from "../logs/bus.js";

// ---------------------------------------------------------------------------
// Unity Accelerator（取り込み結果を写しどうし・送り先どうしで分け合う、Unity 公式のキャッシュの置き場）。
//
// UNIBRIDGE_CACHE_SERVER（例: 127.0.0.1:10080）があり、そこへ繋がるときだけ、Unity の起動引数に足す。
// ★Accelerator は繋がりが切れると Unity の取り込みが止まったままになる報告がある。無い・繋がらない PC では
//   何も足さず、今まで通り動く。繋がるかは裏で 30 秒おきに確かめ、起動のときは最後の結果だけを見る
//   （起動を待たせない）
// ---------------------------------------------------------------------------

const endpoint = (process.env.UNIBRIDGE_CACHE_SERVER ?? "").trim();
let reachable = false;

function check(): void {
  if (!endpoint) return;
  const [host, portText] = endpoint.split(":");
  const port = Number(portText || 10080);
  const sock = net.connect({ host, port, timeout: 1500 });
  const done = (ok: boolean) => {
    if (ok !== reachable) reportLog("system", `[Unity] Accelerator ${endpoint}: ${ok ? "使います" : "繋がらないので使いません"}`, ok ? "info" : "warn");
    reachable = ok;
    sock.destroy();
  };
  sock.once("connect", () => done(true));
  sock.once("timeout", () => done(false));
  sock.once("error", () => done(false));
}

if (endpoint) {
  check();
  setInterval(check, 30_000).unref();
}

/** Unity の起動引数に足す（使えないときは空） */
export function cacheServerArgs(): string[] {
  if (!endpoint || !reachable) return [];
  return [
    "-EnableCacheServer",
    "-cacheServerEndpoint", endpoint,
    "-cacheServerEnableDownload", "true",
    "-cacheServerEnableUpload", "true",
  ];
}

export function cacheServerStatus(): { configured: boolean; reachable: boolean; endpoint: string | null } {
  return { configured: !!endpoint, reachable, endpoint: endpoint || null };
}
