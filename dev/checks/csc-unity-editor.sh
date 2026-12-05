#!/usr/bin/env bash
# Unity を起こさずに unity-editor/*.cs のコンパイルだけを確かめる（手元の gco 用）。
# plum-avatar で Unity が最後に使った Assembly-CSharp-Editor.rsp から .cs と出力先を外し、unity-editor/*.cs を足して csc で通す。
#   dev/checks/csc-unity-editor.sh            # 誤りが無ければ「csc: ok」
# 環境変数 PLUM（既定 ~/Documents/git-cloned/plum-avatar）・UNITY（既定 ~/Unity/Hub/Editor/2022.3.22f1）
set -euo pipefail
here="$(cd "$(dirname "$0")/../.." && pwd)"
plum="${PLUM:-$HOME/Documents/git-cloned/plum-avatar}"
unity="${UNITY:-$HOME/Unity/Hub/Editor/2022.3.22f1}"
rsp_src="$(ls -t "$plum"/Library/Bee/artifacts/*/Assembly-CSharp-Editor.rsp | head -1)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
grep -vE '\.cs"?$|^-out:|^-refout:|^/additionalfile:' "$rsp_src" > "$tmp/a.rsp"
echo "-out:\"$tmp/out.dll\"" >> "$tmp/a.rsp"
for f in "$here"/unity-editor/*.cs; do echo "\"$f\"" >> "$tmp/a.rsp"; done
cd "$plum"
csc="$(ls "$unity"/Editor/Data/DotNetSdkRoslyn/csc.dll)"
if "$unity/Editor/Data/NetCoreRuntime/dotnet" "$csc" "@$tmp/a.rsp" > "$tmp/log" 2>&1; then
  grep -E "error" "$tmp/log" || true
  echo "csc: ok"
else
  grep -E "error" "$tmp/log" | head -40
  echo "csc: failed"
  exit 1
fi
