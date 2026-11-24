# ライブラリの試験用（別の口: 画面 3120・backend 3121・Redis 6392）。この ssh が閉じると全部消える
$root = "C:\Users\MoomA\ub-lib"
$log = "$root\logs"; New-Item -ItemType Directory -Force $log | Out-Null
$redis = Start-Process -PassThru -WindowStyle Hidden C:\Users\MoomA\ub-app\install\redis\redis-server.exe -ArgumentList "--port 6392 --save `"`" --appendonly no" -RedirectStandardOutput "$log\redis.log" -RedirectStandardError "$log\redis.err"
$env:UNIBRIDGE_CONFIG_DIR = "$root\config"
$env:PORT = "3121"; $env:REDIS_PORT = "6392"; $env:PROJECTS_ROOT = "C:\Users\MoomA\Documents\git-cloned"
$env:UNIBRIDGE_CACHE_SERVER = "127.0.0.1:10080"
$be = Start-Process -PassThru -WindowStyle Hidden node -ArgumentList "--import tsx src/index.ts" -WorkingDirectory "$root\src\packages\backend" -RedirectStandardOutput "$log\backend.log" -RedirectStandardError "$log\backend.err"
$env:UNIBRIDGE_BACKEND_ORIGIN = "http://127.0.0.1:3121"; $env:PORT = $null
$fe = Start-Process -PassThru -WindowStyle Hidden cmd -ArgumentList "/c pnpm exec next dev -p 3120" -WorkingDirectory "$root\src\packages\frontend" -RedirectStandardOutput "$log\front.log" -RedirectStandardError "$log\front.err"
"started redis=$($redis.Id) backend=$($be.Id) front=$($fe.Id)"
try { while ($true) { Start-Sleep 30; if ($be.HasExited) { "backend exited $($be.ExitCode)"; break } } }
finally {
  foreach ($p in $fe, $be, $redis) { try { & taskkill /T /F /PID $p.Id | Out-Null } catch {} }
  "stopped"
}
