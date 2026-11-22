# 配る物（Windows アプリ）の木を組む（フェーズ1の手組みの再現。docs/plans/windows-app.md）。
#   使い方: pwsh -File stage-win.ps1 -Out C:\ub-app\stage -NodeZip <node-win-x64.zip> -RedisZip <Redis-...-msys2.zip> [-BackendOrigin http://127.0.0.1:3101]
# 木の形（backend が unity-editor・tool-data をリポジトリ相対で読むので、その形のまま置く）:
#   <Out>\node\node.exe  <Out>\redis\*  <Out>\packages\backend\{dist,node_modules,scripts,assistant}
#   <Out>\unity-editor  <Out>\tool-data  <Out>\frontend\（Next standalone。server.js は frontend\packages\frontend\server.js）
param(
  [Parameter(Mandatory)][string]$Out,
  [Parameter(Mandatory)][string]$NodeZip,
  [Parameter(Mandatory)][string]$RedisZip,
  # 画面の /api/* の中継先。standalone では組むときに焼き込まれる（フェーズ1の確認 T5 で扱う）
  [string]$BackendOrigin = "http://127.0.0.1:3001"
)
$ErrorActionPreference = "Stop"
$repo = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
Set-Location $repo
function Run([string]$cmd) { Write-Output "> $cmd"; cmd /c $cmd; if ($LASTEXITCODE -ne 0) { throw "失敗: $cmd" } }

if (Test-Path $Out) { Remove-Item -Recurse -Force $Out }
New-Item -ItemType Directory -Force -Path $Out | Out-Null

# 全体を hoisted（シンボリックリンクの無い並び）で入れる。pnpm のリンクを実体に置き換えると、next などが
# 隣の node_modules（@swc/helpers）を見つけられず起動しなかった（tofu、2026-11-22）。CI=true は作り直しの確認を自動で通す
$env:CI = "true"
Run "pnpm install --frozen-lockfile --config.node-linker=hoisted"

# backend: tsc の出力を木のまま＋本番の依存だけの node_modules
Run "pnpm --filter backend build"
# node_modules はシンボリックリンクの無い並び（hoisted）で作る。インストーラーはリンクを作れない前提
$be = Join-Path $Out "packages\backend"
Run "pnpm --filter backend deploy --legacy --prod --config.node-linker=hoisted `"$be`""
$beLinks = @(Get-ChildItem (Join-Path $be "node_modules") -Recurse -Force -Attributes ReparsePoint -ErrorAction SilentlyContinue)
Write-Output ("backend の node_modules のリンク: {0} 個" -f $beLinks.Count)
# deploy は package の中身（src・dist 含む）も写すので、要る物だけに置き直す
foreach ($d in "dist","scripts","assistant","src") { Remove-Item -Recurse -Force (Join-Path $be $d) -ErrorAction SilentlyContinue }
Copy-Item -Recurse (Join-Path $repo "packages\backend\dist") (Join-Path $be "dist")
Copy-Item -Recurse (Join-Path $repo "packages\backend\scripts") (Join-Path $be "scripts")
Copy-Item -Recurse (Join-Path $repo "packages\backend\assistant") (Join-Path $be "assistant")
# 試験の資料は配らない
Remove-Item -Recurse -Force (Join-Path $be "assistant\evals") -ErrorAction SilentlyContinue
Copy-Item -Recurse (Join-Path $repo "unity-editor") (Join-Path $Out "unity-editor")
Copy-Item -Recurse (Join-Path $repo "tool-data") (Join-Path $Out "tool-data")

# 画面: Next standalone
$env:UNIBRIDGE_NEXT_STANDALONE = "1"
$env:UNIBRIDGE_BACKEND_ORIGIN = $BackendOrigin
$env:UNIBRIDGE_NEXT_DIST_DIR = ".next-app"
Set-Location (Join-Path $repo "packages\frontend")
# pnpm exec は deploy 後の状態を見て install し直そうとして止まる（TTY なし）ので、next を直に呼ぶ
Run "node node_modules\next\dist\bin\next build --webpack"
Set-Location $repo
$sa = Join-Path $repo "packages\frontend\.next-app\standalone"
# standalone の node_modules には pnpm のシンボリックリンクが入っている。Copy-Item は拒み、robocopy /E は辿って回り続けた
# （tofu で 2 時間半止まった）。リンクはリンクのまま写し（/SL）、写した先で実体に置き換える
# （インストーラーはリンクを作れない前提）。robocopy は 8 未満の終了コードが成功
function Expand-Links([string]$root) {
  for ($pass = 1; $pass -le 6; $pass++) {
    $links = @(Get-ChildItem $root -Recurse -Force -Attributes ReparsePoint -ErrorAction SilentlyContinue)
    if ($links.Count -eq 0) { return }
    foreach ($l in $links) {
      $target = [string](@($l.Target)[0])
      $abs = if ([IO.Path]::IsPathRooted($target)) { $target } else { [IO.Path]::GetFullPath((Join-Path (Split-Path $l.FullName -Parent) $target)) }
      if (-not (Test-Path $abs)) { throw "リンクの先が無い: $($l.FullName) -> $target" }
      if ($l -is [IO.FileInfo]) { Remove-Item -Force $l.FullName; Copy-Item -Force $abs $l.FullName; continue }
      cmd /c "rmdir `"$($l.FullName)`" 2>nul"
      robocopy $abs $l.FullName /E /SL /NFL /NDL /NJH /NJS /NP | Out-Null
      if ($LASTEXITCODE -ge 8) { throw "リンクの実体化に失敗（robocopy $LASTEXITCODE）: $($l.FullName)" }
    }
  }
  throw "リンクが 6 回の置き換えで無くならない: $root"
}
robocopy $sa (Join-Path $Out "frontend") /E /SL /NFL /NDL /NJH /NJS /NP | Out-Null
if ($LASTEXITCODE -ge 8) { throw "standalone の複写に失敗（robocopy $LASTEXITCODE）" }
Expand-Links (Join-Path $Out "frontend")
Write-Output ("standalone のリンク（写した先）: {0} 個" -f $links.Count)
$fe = Join-Path $Out "frontend\packages\frontend"
New-Item -ItemType Directory -Force -Path (Join-Path $fe ".next-app") | Out-Null
Copy-Item -Recurse (Join-Path $repo "packages\frontend\.next-app\static") (Join-Path $fe ".next-app\static")
if (Test-Path (Join-Path $repo "packages\frontend\public")) { Copy-Item -Recurse (Join-Path $repo "packages\frontend\public") (Join-Path $fe "public") }

# Node と Redis
Expand-Archive -Path $NodeZip -DestinationPath (Join-Path $Out "_node")
Move-Item (Get-ChildItem (Join-Path $Out "_node") -Directory | Select-Object -First 1).FullName (Join-Path $Out "node")
Remove-Item -Recurse -Force (Join-Path $Out "_node")
Expand-Archive -Path $RedisZip -DestinationPath (Join-Path $Out "_redis")
Move-Item (Get-ChildItem (Join-Path $Out "_redis") -Directory | Select-Object -First 1).FullName (Join-Path $Out "redis")
Remove-Item -Recurse -Force (Join-Path $Out "_redis")

Write-Output "組みました: $Out"
$size = (Get-ChildItem -Recurse -File $Out | Measure-Object Length -Sum)
Write-Output ("ファイル {0} 個、{1:N0} MB" -f $size.Count, ($size.Sum / 1MB))
