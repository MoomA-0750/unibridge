# インストーラーの確かめ（tofu で、見える側のタスク schtasks /it から動かす。WinUI の窓が要るため）。
#   pwsh -File installer-check.ps1 -Setup <unibridge-setup-*.exe> -Stage <組んだ木（別の場所の unibridge として使う）> [-Log <file>]
# 本番（ub-app\install・口 3000/3001）は止めない・入れ替えない。試験は別の場所（ub-setup-test）・別の口（6393/3131/3130）・別の置き場（--data）。
# 自動起動の値 HKCU\...\Run\unibridge は本番が使っているので、前の値を控えて最後に戻す。
# 確かめること:
#   1. 黙って入る（管理者なし）・配る木が揃う・自動起動の値がここを指す・「アプリと機能」に載る
#   2. 入れたアプリが起きて、サーバー（/api/projects）と画面が 200
#   3. --quit --only-this-root: 別の場所の unibridge からは止まらない（3）、同じ場所からなら止まる（0）・子が残らない
#   4. 上書き更新が通る（設定の置き場は残る）
#   5. アンインストールで場所が消え、自動起動の値（ここを指すもの）が消える
param(
  [Parameter(Mandatory)][string]$Setup,
  [Parameter(Mandatory)][string]$Stage,
  [string]$Log = "C:\Users\MoomA\ub-app\installer-check.log"
)
$ErrorActionPreference = "Stop"
$dir = "C:\Users\MoomA\ub-setup-test"; $data = "C:\Users\MoomA\ub-setup-test-data"
$ports = @("--data", $data, "--redis-port", "6393", "--backend-port", "3131", "--front-port", "3130")
$runKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"
$fails = 0
function Say($m) { "$(Get-Date -Format HH:mm:ss) $m" | Out-File $Log -Append }
function Check($ok, $m) { if ($ok) { Say "OK   $m" } else { Say "FAIL $m"; $script:fails++ } }
function RunExe($exe, [string[]]$a, [int]$timeoutMs = 120000) {
  $p = [Diagnostics.Process]::Start((New-Object Diagnostics.ProcessStartInfo -Property @{ FileName = $exe; Arguments = ($a -join " "); UseShellExecute = $false }))
  if (-not $p.WaitForExit($timeoutMs)) { $p.Kill(); return -999 }
  return $p.ExitCode
}
function Http($url) { try { (Invoke-WebRequest $url -UseBasicParsing -TimeoutSec 10).StatusCode } catch { $_.Exception.Response.StatusCode.value__ } }
function TestProcs { @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like "$dir\*" }) }

"start $(Get-Date)" | Out-File $Log
$prevRun = (Get-ItemProperty $runKey -Name unibridge -ErrorAction SilentlyContinue).unibridge
Say "本番の自動起動の値（控え）: $prevRun"
try {
  foreach ($d in $dir, $data) { if (Test-Path $d) { Remove-Item -Recurse -Force $d } }

  # 1. 入れる
  $t = [Diagnostics.Stopwatch]::StartNew()
  $c = RunExe $Setup @("/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART", "/DIR=`"$dir`"", "/TASKS=autostart", "/LOG=`"$dir-install1.log`"") 900000
  Check ($c -eq 0) "1. 黙って入った（終了コード $c・$([int]$t.Elapsed.TotalSeconds) 秒）"
  foreach ($f in "unibridge.exe", "node\node.exe", "redis\redis-server.exe", "packages\backend\dist\index.js", "frontend\server.js", "unity-editor", "tool-data", "unins000.exe") {
    Check (Test-Path (Join-Path $dir $f)) "1. ある: $f"
  }
  $run = (Get-ItemProperty $runKey -Name unibridge -ErrorAction SilentlyContinue).unibridge
  Check ($run -eq "`"$dir\unibridge.exe`"") "1. 自動起動の値: $run"
  $un = Get-ChildItem HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall | Where-Object { (Get-ItemProperty $_.PSPath).DisplayName -eq "unibridge" }
  Check ($null -ne $un) "1. アプリと機能に載った: $((Get-ItemProperty $un.PSPath -ErrorAction SilentlyContinue).DisplayVersion)"

  # 2. 起きる
  Start-Process (Join-Path $dir "unibridge.exe") -ArgumentList $ports -WorkingDirectory $dir
  $api = 0; $front = 0
  for ($i = 0; $i -lt 60; $i++) { Start-Sleep 3; $api = Http "http://127.0.0.1:3131/api/projects"; $front = Http "http://127.0.0.1:3130/"; if ($api -eq 200 -and $front -eq 200) { break } }
  Check ($api -eq 200) "2. サーバー 3131 /api/projects: $api"
  Check ($front -eq 200) "2. 画面 3130 /: $front"
  Say ("2. 動いているもの: " + ((TestProcs | ForEach-Object { $_.Name }) -join ", "))

  # 3. 別の場所の unibridge からの --only-this-root は止めない
  $c = RunExe (Join-Path $Stage "unibridge.exe") (@("--quit", "--only-this-root") + $ports) 60000
  Start-Sleep 2
  Check ($c -eq 3 -and (Http "http://127.0.0.1:3131/api/projects") -eq 200) "3. 別の場所からは止まらない（終了コード $c）"
  $c = RunExe (Join-Path $dir "unibridge.exe") (@("--quit", "--only-this-root") + $ports) 120000
  Start-Sleep 4
  $left = TestProcs
  Check ($c -eq 0 -and $left.Count -eq 0) "3. 同じ場所からは止まる（終了コード $c・残り $($left.Count) 個 $(($left | % Name) -join ',')）"

  # 4. 上書き更新（設定の窓の設定を置いておき、残るか）
  $marker = Join-Path $data "keep-me.txt"; "x" | Out-File $marker
  $c = RunExe $Setup @("/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART", "/DIR=`"$dir`"", "/TASKS=autostart", "/LOG=`"$dir-install2.log`"") 900000
  Check ($c -eq 0 -and (Test-Path (Join-Path $dir "unibridge.exe"))) "4. 上書き更新が通った（終了コード $c）"
  Check (Test-Path $marker) "4. 置き場（--data）は残った"

  # 5. アンインストール
  $c = RunExe (Join-Path $dir "unins000.exe") @("/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART") 600000
  for ($i = 0; $i -lt 20 -and (Test-Path $dir); $i++) { Start-Sleep 2 }
  Check ($c -eq 0 -and -not (Test-Path $dir)) "5. アンインストールで場所が消えた（終了コード $c）"
  $run = (Get-ItemProperty $runKey -Name unibridge -ErrorAction SilentlyContinue).unibridge
  Check ($null -eq $run) "5. 自動起動の値が消えた（今: $run）"
  $un = Get-ChildItem HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall | Where-Object { (Get-ItemProperty $_.PSPath).DisplayName -eq "unibridge" }
  Check ($null -eq $un) "5. アプリと機能から消えた"
} catch { Say "FAIL 例外: $_"; $fails++ }
finally {
  TestProcs | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  if ($prevRun) { Set-ItemProperty $runKey -Name unibridge -Value $prevRun } else { Remove-ItemProperty $runKey -Name unibridge -ErrorAction SilentlyContinue }
  Say "本番の自動起動の値を戻した: $((Get-ItemProperty $runKey -Name unibridge -ErrorAction SilentlyContinue).unibridge)"
  if (Test-Path $dir) { & (Join-Path $dir "unins000.exe") /VERYSILENT /SUPPRESSMSGBOXES 2>$null; Start-Sleep 5; Remove-Item -Recurse -Force $dir -ErrorAction SilentlyContinue }
  Remove-Item -Recurse -Force $data -ErrorAction SilentlyContinue
  Say ($(if ($fails -eq 0) { "INSTALLER-CHECK-PASS" } else { "INSTALLER-CHECK-FAIL $fails" }))
}
