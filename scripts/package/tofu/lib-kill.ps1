$ps = Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'ub-lib|--port 6392|next dev -p 3120' -and $_.ProcessId -ne $PID -and $_.CommandLine -notmatch 'kill.ps1' }
foreach ($p in $ps) { & taskkill /T /F /PID $p.ProcessId 2>$null | Out-Null }
Start-Sleep 2
"left: " + @(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'ub-lib|--port 6392|next dev -p 3120' -and $_.CommandLine -notmatch 'kill.ps1' }).Count
Get-CimInstance Win32_Process -Filter "Name='Unity.exe'" | ForEach-Object { "unity {0} {1}" -f $_.ProcessId, ($_.CommandLine -replace '.*-projectPath\s+(\S+).*','$1') }
