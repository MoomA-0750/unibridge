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
  // ★ごみ箱に入らないもの（固定でないドライブ・ごみ箱を切った・容量より大きい）は、Windows が
  //   何も聞かずに完全に消す。先に確かめて断る
  "$d = New-Object IO.DriveInfo ([IO.Path]::GetPathRoot($p))",
  "if ($d.DriveType -ne 'Fixed') { throw 'no recycle bin on this drive' }",
  "$vol = (Get-CimInstance Win32_Volume -Filter \"DriveLetter='$($d.Name.Substring(0,2))'\").DeviceID",
  "$k = Get-ItemProperty ('HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\BitBucket\\Volume\\' + [regex]::Match($vol, '\\{.*\\}').Value) -ErrorAction SilentlyContinue",
  "if ($k.NukeOnDelete -eq 1) { throw 'the recycle bin is turned off' }",
  "if ($k.MaxCapacity) { $size = (Get-ChildItem -LiteralPath $p -Recurse -Force -File -ErrorAction SilentlyContinue | Measure-Object -Sum Length).Sum; if ($size -ge $k.MaxCapacity * 1MB) { throw 'too large for the recycle bin' } }",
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
