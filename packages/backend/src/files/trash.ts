import { execFile } from "child_process";
import { promisify } from "util";
import { CodedError } from "../api-errors.js";

// ---------------------------------------------------------------------------
// OS のゴミ箱へ移す（戻せる）。★移せないときは消さずに失敗にする。
//   前は `gio` を呼んで失敗したら完全に消していて、gio の無い Windows では、画面が
//   「ゴミ箱から戻せます」と言いながら全部消していた
// ---------------------------------------------------------------------------

const run = promisify(execFile);

// パスは環境変数で渡す（命令の文に混ぜない）。
// ★ログオンしていないセッション（0。サービスや ssh）にはゴミ箱が無く、同じ呼び方でも完全に消える
const WINDOWS_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "if ((Get-Process -Id $PID).SessionId -eq 0) { throw 'no recycle bin in session 0' }",
  "Add-Type -AssemblyName Microsoft.VisualBasic",
  "$p = $env:UNIBRIDGE_TRASH_PATH",
  "if ([IO.Directory]::Exists($p)) { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($p, 'OnlyErrorDialogs', 'SendToRecycleBin') } else { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($p, 'OnlyErrorDialogs', 'SendToRecycleBin') }",
].join("; ");

export async function moveToTrash(abs: string): Promise<void> {
  try {
    if (process.platform === "win32") {
      await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_SCRIPT], {
        env: { ...process.env, UNIBRIDGE_TRASH_PATH: abs },
        timeout: 120_000,
        windowsHide: true,
      });
    } else {
      await run("gio", ["trash", abs]);
    }
  } catch (e) {
    console.error(`[trash] ${abs}: ${e instanceof Error ? e.message : String(e)}`);
    throw new CodedError("trash_failed", { path: abs });
  }
}
