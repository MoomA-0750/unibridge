# Windows のインストーラー（unibridge-setup-*.exe）を組む。tofu で動かす（WinUI 3 と Inno Setup は Windows でしか組めない）。
#   使い方: pwsh -File build-win.ps1 -Work C:\Users\MoomA\ub-app\setup-build -NodeZip <node-win-x64.zip> -RedisZip <Redis-...-msys2.zip> [-AppVer 0.1.6] [-BuildId yyyyMMddHHmm] [-Log <file>]
#   手元（Linux）からは scripts/shelf-win.sh が、HEAD を tofu へ渡してこれを呼び、出来た exe を appshelf に載せる。
# 手順: stage-win.ps1（node・redis・backend・画面・unity-editor・tool-data）→ app\ を dotnet publish（self-contained）して木に足す → ISCC
# 出来る物: <Work>\dist\unibridge-setup-<版>-<BuildId>.exe（ログの最後に SETUP=<パス>）
param(
  [Parameter(Mandatory)][string]$Work,
  [Parameter(Mandatory)][string]$NodeZip,
  [Parameter(Mandatory)][string]$RedisZip,
  [string]$AppVer = "0.1.6",
  [string]$BuildId = (Get-Date -Format "yyyyMMddHHmm"),
  [string]$Iscc = "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe"
)
$ErrorActionPreference = "Stop"
$repo = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
Set-Location $repo
$commit = (git rev-parse --short HEAD)
if (-not (Test-Path $Iscc)) { throw "Inno Setup の ISCC.exe が無い: $Iscc（winget install JRSoftware.InnoSetup で入る）" }

$stage = Join-Path $Work "stage"
$pub = Join-Path $Work "app-pub"
$dist = Join-Path $Work "dist"
New-Item -ItemType Directory -Force -Path $Work, $dist | Out-Null

# 1. サーバー・画面・同梱の Node と Redis（画面の /api/* の中継先は 3001 に焼き込まれる。アプリの既定の口）
& pwsh -NoProfile -File (Join-Path $PSScriptRoot "stage-win.ps1") -Out $stage -NodeZip $NodeZip -RedisZip $RedisZip
if ($LASTEXITCODE -ne 0) { throw "stage-win.ps1 が失敗（$LASTEXITCODE）" }

# 2. 常駐アプリ（WinUI 3・unpackaged・.NET と Windows App SDK を同梱）
if (Test-Path $pub) { Remove-Item -Recurse -Force $pub }
Set-Location (Join-Path $repo "app")
dotnet publish -c Release -p:Platform=x64 -o $pub 2>&1 | Where-Object { $_ -match "error|warn.*MSB|->" } | Select-Object -First 20
if ($LASTEXITCODE -ne 0) { throw "dotnet publish が失敗（$LASTEXITCODE）" }
Set-Location $repo
if (-not (Test-Path (Join-Path $pub "unibridge.exe"))) { throw "publish の出力に unibridge.exe が無い" }
# デバッグの記号は配らない
Get-ChildItem $pub -Recurse -Filter *.pdb | Remove-Item -Force
Copy-Item -Recurse -Force (Join-Path $pub "*") $stage

$size = (Get-ChildItem -Recurse -File $stage | Measure-Object Length -Sum)
Write-Output ("入れる木: ファイル {0} 個、{1:N0} MB" -f $size.Count, ($size.Sum / 1MB))

# 3. インストーラー
Get-ChildItem $dist -Filter "unibridge-setup-*.exe" -ErrorAction SilentlyContinue | Remove-Item -Force
& $Iscc /Q "/DStage=$stage" "/DOutDir=$dist" "/DAppVer=$AppVer" "/DBuildId=$BuildId" "/DCommit=$commit" (Join-Path $repo "installer\unibridge.iss")
if ($LASTEXITCODE -ne 0) { throw "ISCC が失敗（$LASTEXITCODE）" }
$setup = Get-ChildItem $dist -Filter "unibridge-setup-*.exe" | Select-Object -First 1
Write-Output ("インストーラー: {0:N0} MB" -f ($setup.Length / 1MB))
Write-Output "COMMIT=$commit"
Write-Output "SETUP=$($setup.FullName)"
