# 別の口（redis 6390・backend 3101・画面 3100）と別のデータの置き場で、組んだ木を起こす。止めるのは stop-p1.ps1
$b="C:\Users\MoomA\ub-app"; $st="$b\stage"; $log="$b\logs"
New-Item -ItemType Directory -Force $log, "$b\data\config", "$b\data\redis" | Out-Null
$env:PATH = "$st\node;" + $env:PATH
Start-Process -WindowStyle Hidden -FilePath "$st\redis\redis-server.exe" -ArgumentList "/cygdrive/c/Users/MoomA/ub-app/data/redis.conf" -RedirectStandardOutput "$log\redis.out" -RedirectStandardError "$log\redis.err"
Start-Sleep 2
$env:PORT="3101"; $env:REDIS_HOST="127.0.0.1"; $env:REDIS_PORT="6390"; $env:UNIBRIDGE_CONFIG_DIR="$b\data\config"
$env:UV_THREADPOOL_SIZE="16"
$env:SCREENSHOT_DIR="$b\data\shots"
if (Test-Path "$b\env.ps1") { . "$b\env.ps1" }
Start-Process -WindowStyle Hidden -WorkingDirectory "$st\packages\backend" -FilePath "$st\node\node.exe" -ArgumentList "dist/index.js" -RedirectStandardOutput "$log\backend.out" -RedirectStandardError "$log\backend.err"
$env:PORT="3100"; $env:HOSTNAME="127.0.0.1"
Start-Process -WindowStyle Hidden -WorkingDirectory "$st\frontend" -FilePath "$st\node\node.exe" -ArgumentList "server.js" -RedirectStandardOutput "$log\frontend.out" -RedirectStandardError "$log\frontend.err"
