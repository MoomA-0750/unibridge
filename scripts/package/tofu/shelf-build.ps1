# tofu の ub-app\ に置いて、見える側のタスク（schtasks /it）から動かす。scripts/shelf-win.sh が置いて呼ぶ。
# ub-lib\src を lib.bundle の HEAD にし、build-win.ps1 でインストーラーを組む。ログの最後に SHELF-BUILD-DONE か SHELF-BUILD-FAILED
$ErrorActionPreference = "Stop"
$u = "C:\Users\MoomA\ub-app"; $src = "C:\Users\MoomA\ub-lib\src"; $log = "$u\shelf-build.log"
"start $(Get-Date)" | Out-File $log
try {
  Set-Location $src
  git fetch -q ..\lib.bundle HEAD; git reset -q --hard FETCH_HEAD
  "commit $(git log --oneline -1)" | Out-File $log -Append
  & pwsh -NoProfile -File "$src\scripts\package\build-win.ps1" -Work "$u\setup-build" -NodeZip "$u\dl\node-v26.7.0-win-x64.zip" -RedisZip "$u\dl\Redis-7.2.16-Windows-x64-msys2.zip" *>> $log
  if ($LASTEXITCODE -ne 0) { throw "build-win exit $LASTEXITCODE" }
  "SHELF-BUILD-DONE $(Get-Date)" | Out-File $log -Append
} catch { "SHELF-BUILD-FAILED: $_" | Out-File $log -Append }
