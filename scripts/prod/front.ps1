# 画面を本番のビルドで（作り直して）起こす（Windows・tofu 用）。反映のたびにこれを呼ぶ。
#   1. 今動いていない方の置き場（.next-prod-a / .next-prod-b）に next build する
#      （今の画面は動いたまま。ビルドに失敗したら、ここで止めて今の画面を残す）
#   2. 今の画面（3000 番）を止め、新しい置き場で next start する
param([string]$LogDir = (Join-Path $env:LOCALAPPDATA "unibridge-logs"))
$ErrorActionPreference = "Stop"
$repo = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$front = Join-Path $repo "packages\frontend"
New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
$stateFile = Join-Path $LogDir "frontend-dist.txt"
$current = if (Test-Path $stateFile) { (Get-Content $stateFile -Raw).Trim() } else { "" }
$next = if ($current -eq ".next-prod-a") { ".next-prod-b" } else { ".next-prod-a" }

$env:UNIBRIDGE_NEXT_DIST_DIR = $next
Set-Location $front
cmd /c "pnpm exec next build --webpack > `"$LogDir\frontend-build.log`" 2>&1"
if ($LASTEXITCODE -ne 0) {
  Write-Error "画面のビルドに失敗しました（$LogDir\frontend-build.log）。今の画面はそのまま動いています"
  exit 1
}

# 今の画面を止める（3000 番を持っているもの）
Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue |
  Select-Object -ExpandProperty OwningProcess -Unique |
  ForEach-Object { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue }
Start-Sleep -Seconds 1

Start-Process -WindowStyle Minimized -WorkingDirectory $front -FilePath cmd `
  -ArgumentList "/c", "set UNIBRIDGE_NEXT_DIST_DIR=$next&& pnpm exec next start -p 3000 > `"$LogDir\frontend.log`" 2>&1"
Set-Content -Path $stateFile -Value $next
Write-Output "画面を $next で起こしました"
