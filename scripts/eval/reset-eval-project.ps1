# Restore the eval copy of a Unity project to its eval-base tag (Claude panel evals, packages/backend/assistant/evals).
# The runner stops the copy's Unity (POST /api/unity/stop) before calling this, and reopens the scene afterwards.
# Only touches the eval copy (default sample-avatar-eval). Library is kept so Unity does not reimport everything.
param([string]$Project = "sample-avatar-eval", [string]$Root = (Join-Path $env:USERPROFILE "Documents\git-cloned"))
$ErrorActionPreference = "Stop"
$dir = Join-Path $Root $Project
if (-not (Test-Path (Join-Path $dir ".git"))) { throw "not a git copy: $dir" }
if ($Project -notmatch "-eval$") { throw "refusing to reset a project whose name does not end with -eval: $Project" }
Set-Location $dir
git reset -q --hard eval-base
git clean -fdq -- Assets Packages ProjectSettings
"reset $Project to $(git rev-parse --short HEAD)"
