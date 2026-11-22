$exe="C:\Users\MoomA\ub-app\tray-out\unibridge-tray.exe"
# トレイの確かめ（tofu の ssh から。タスク ub-tray-test は /it の schtasks で、下の引数でトレイを起こす。T4・--restart・--quit を順に見る）
$a="--root C:\Users\MoomA\ub-app\stage --data C:\Users\MoomA\ub-app\data-tray --redis-port 6390 --backend-port 3101 --front-port 3100"
function Procs { @(Get-Process node,redis-server,unibridge-tray -ea 0 | ? { $_.Path -like "*\ub-app\*" }) }
function Ports { ($args | % { "$_=" + (Test-NetConnection 127.0.0.1 -Port $_ -WarningAction SilentlyContinue).TcpTestSucceeded }) -join " " }
function Run($x){ $p=[Diagnostics.Process]::Start($exe,$x); [void]$p.WaitForExit(120000); $p.ExitCode }
Get-Process unibridge-tray -ea 0 | Stop-Process -Force; Start-Sleep 2
schtasks /run /tn ub-tray-test | out-null; Start-Sleep 25
"A 起動: procs=$((Procs).Count) $(Ports 6390 3101 3100)"
$h=@{"X-Unibridge-Lifecycle"="1"}
"  can-stop: " + (Invoke-RestMethod http://127.0.0.1:3101/api/lifecycle/can-stop -Headers $h | ConvertTo-Json -c)
"  二重起動: " + (Run $a)
$sw=[Diagnostics.Stopwatch]::StartNew()
$ec = Run ($a + " --restart"); "C --restart exit=$ec $($sw.Elapsed.TotalSeconds)s"
Start-Sleep 15
"  後: procs=$((Procs).Count) $(Ports 6390 3101 3100)"
"D 強制終了（T4）: tray を落とす"
Get-Process unibridge-tray | Stop-Process -Force; Start-Sleep 3
"  後: procs=$((Procs).Count) $(Ports 6390 3101 3100)"
schtasks /run /tn ub-tray-test | out-null; Start-Sleep 20
"  再起動: procs=$((Procs).Count) $(Ports 6390 3101 3100)"
$sw.Restart()
$ec = Run ($a + " --quit"); "E --quit exit=$ec $($sw.Elapsed.TotalSeconds)s"
Start-Sleep 2
"  後: procs=$((Procs).Count) $(Ports 6390 3101 3100)"
Get-Content C:\Users\MoomA\ub-app\data-tray\logs\backend.log -Tail 6
