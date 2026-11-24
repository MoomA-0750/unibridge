# ライブラリの版へ入れ替える（見える側のタスクで走らせる）。前の版は install-prev-20261123-lib へ退避
$u = "C:\Users\MoomA\ub-app"; $log = "$u\swap-lib.log"; "start $(Get-Date)" | Out-File $log
& "$u\install\unibridge.exe" --quit; "quit exit=$LASTEXITCODE" | Out-File $log -Append
if ($LASTEXITCODE -eq 2) { "BLOCKED: busy" | Out-File $log -Append; exit 2 }
Start-Sleep 8
$left = @(Get-Process unibridge,redis-server,node -ea 0 | Where-Object { $_.Path -like "*ub-app\install*" })
"left: $($left.Count)" | Out-File $log -Append
if ($left.Count -gt 0) { "ABORT: still running" | Out-File $log -Append; exit 1 }
$prev = "$u\install-prev-20261123-lib"
New-Item -ItemType Directory -Force $prev | Out-Null
foreach ($d in "packages","frontend","unity-editor","tool-data") {
  if (Test-Path "$u\install\$d") { Move-Item "$u\install\$d" "$prev\$d" }
  Move-Item "$u\stage-lib\$d" "$u\install\$d"
}
"swapped" | Out-File $log -Append
& "$u\start-app.ps1"
Start-Sleep 30
try { "health: " + (Invoke-WebRequest -UseBasicParsing http://127.0.0.1:3001/health -TimeoutSec 10).Content | Out-File $log -Append } catch { "health failed: $_" | Out-File $log -Append }
"SWAP-DONE" | Out-File $log -Append
