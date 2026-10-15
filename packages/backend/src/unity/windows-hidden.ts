import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

// ---------------------------------------------------------------------------
// Windows で、窓ありの Unity を見えないデスクトップで起動する（Linux の xvfb-run の代わり）。
//
// ★主窓を隠す（windowsHide）だけでは、起動画面・進捗の窓・ツールの窓（NDMF Console など）が
//   本人の画面に出ていた（2026-10-15、アップロード中に見えている窓を記録して確かめた）。
//   別のデスクトップに作った窓は、そこへ切り替えない限りどこにも映らない。Node からは
//   デスクトップを指定して起動できないので、小さな PowerShell の起動役（scripts/windows-hidden-desktop.ps1）を挟む。
//   起動役が止められると Unity も止まる。終了コードと標準入出力はそのまま。
// `UNITY_WINDOWS_HIDDEN_DESKTOP=0` で使わない（今までどおり主窓だけ隠す）。
// ---------------------------------------------------------------------------

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.resolve(__dirname, "..", "..", "scripts", "windows-hidden-desktop.ps1");

export function hiddenDesktopEnabled(): boolean {
  return process.platform === "win32" && process.env.UNITY_WINDOWS_HIDDEN_DESKTOP !== "0" && fs.existsSync(SCRIPT);
}

/** 見えないデスクトップで起動するコマンドと引数（使わないときは null） */
export function wrapForHiddenDesktop(exe: string, args: string[]): [string, string[]] | null {
  if (!hiddenDesktopEnabled()) return null;
  return ["powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", SCRIPT, exe, ...args]];
}
