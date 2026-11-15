# unibridge を本番の形で起こす（Windows・tofu 用）。
#   backend: tsx watch のまま（src/index.ts の時刻を更新すると読み直す。反映の手順は今までどおり）
#   画面:    next build してから next start（3000 番）。front.ps1 を呼ぶ
# 予定の仕事（ub-test-dev）からこれを呼ぶ。ログは -LogDir（既定は %LOCALAPPDATA%\unibridge-logs）
param([string]$LogDir = (Join-Path $env:LOCALAPPDATA "unibridge-logs"))
$ErrorActionPreference = "Stop"
$repo = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
Set-Location $repo

# backend（3001 番）。もう動いていれば起こさない
$backend = Get-NetTCPConnection -LocalPort 3001 -State Listen -ErrorAction SilentlyContinue
if (-not $backend) {
  # libuv のスレッドプールを広げる（backend の platform/threadpool.ts の注記。Node が起きる前に決める必要がある）
  if (-not $env:UV_THREADPOOL_SIZE) { $env:UV_THREADPOOL_SIZE = "16" }
  Start-Process -WindowStyle Minimized -WorkingDirectory $repo -FilePath cmd `
    -ArgumentList "/c", "pnpm --filter backend dev > `"$LogDir\backend.log`" 2>&1"
}

& (Join-Path $PSScriptRoot "front.ps1") -LogDir $LogDir
