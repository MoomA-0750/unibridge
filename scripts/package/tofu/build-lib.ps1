$ErrorActionPreference = "Stop"
$u = "C:\Users\MoomA\ub-app"; $src = "C:\Users\MoomA\ub-lib\src"; $log = "$u\install-build-lib.log"
"start $(Get-Date)" | Out-File $log
try {
  Set-Location $src
  git fetch -q ..\lib.bundle feat/editor-tool-integration; git reset -q --hard FETCH_HEAD
  "commit $(git log --oneline -1)" | Out-File $log -Append
  & pwsh -NoProfile -File "$src\scripts\package\stage-win.ps1" -Out "$u\stage-lib" -NodeZip "$u\dl\node-v26.7.0-win-x64.zip" -RedisZip "$u\dl\Redis-7.2.16-Windows-x64-msys2.zip" *>> $log
  if ($LASTEXITCODE -ne 0) { throw "stage exit $LASTEXITCODE" }
  "BUILD-DONE $(Get-Date)" | Out-File $log -Append
} catch { "BUILD-FAILED: $_" | Out-File $log -Append }
Get-Content $log -Tail 6
