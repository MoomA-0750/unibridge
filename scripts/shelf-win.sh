#!/bin/bash
# Windows のインストーラーを tofu で組み、appshelf（この機の general-console）に載せる。
#   使い方: scripts/shelf-win.sh [--no-publish] [変更点の1行]
#   裏で動かすとき: python3 ~/Documents/git-cloned/Obsidian-Vault/Meta/Scripts/bgguard.py --max 2400 --stall 900 -- scripts/shelf-win.sh '変更点'
# 組むのはこの clone の HEAD（push は要らない。git bundle で tofu の ub-lib\src へ渡す。deploy-tofu-lib.sh と同じ置き場）。
# 組み立ては見える側のタスク（schtasks /it）で走らせる（ssh の子は ssh が閉じると一緒に消えるため）。
# 出来た exe は dist/windows/ に持ってくる（git には入れない）。--no-publish なら載せずに止める。
# 注意: tofu の本番（ub-app\install）は触らない。ub-lib の試験用の口が動いていれば止める。
set -e
cd "$(git rev-parse --show-toplevel)"
PUBLISH=1
if [ "$1" = "--no-publish" ]; then PUBLISH=0; shift; fi
NOTE="${1:-$(git log -1 --format=%s)}"

PREREQ=$(ssh tofu 'cd C:\Users\MoomA\ub-lib\src; git log --format=%h -1' | tail -1 | tr -d '\r')
D=$(mktemp -d)
git bundle create "$D/lib.bundle" "$PREREQ..HEAD" HEAD >/dev/null 2>&1 || git bundle create "$D/lib.bundle" HEAD >/dev/null 2>&1
scp -q "$D/lib.bundle" tofu:C:/Users/MoomA/ub-lib/lib.bundle
rm -rf "$D"
scp -q scripts/package/tofu/shelf-build.ps1 tofu:C:/Users/MoomA/ub-app/shelf-build.ps1
ssh tofu 'pwsh -NoProfile -File C:\Users\MoomA\ub-lib\kill.ps1; Remove-Item C:\Users\MoomA\ub-app\shelf-build.log -ErrorAction SilentlyContinue; schtasks /create /tn ub-shelf-build /tr "pwsh -NoProfile -WindowStyle Hidden -File C:\Users\MoomA\ub-app\shelf-build.ps1" /sc once /st 23:59 /it /f | Out-Null; schtasks /run /tn ub-shelf-build' >/dev/null
echo "tofu で組んでいます（ログは tofu の ub-app\\shelf-build.log）"
sleep 30
ok=0
for i in $(seq 1 200); do
  r=$(ssh tofu 'Get-Content C:\Users\MoomA\ub-app\shelf-build.log -Tail 3' 2>&1 || true)
  case "$r" in *SHELF-BUILD-DONE*) ok=1; break ;; *SHELF-BUILD-FAILED*) break ;; esac
  sleep 10
done
ssh tofu 'schtasks /delete /tn ub-shelf-build /f | Out-Null' >/dev/null 2>&1 || true
LOG=$(ssh tofu 'Get-Content C:\Users\MoomA\ub-app\shelf-build.log' | tr -d '\r')
echo "$LOG" | grep -aE "^commit |入れる木|インストーラー|SETUP=|SHELF-BUILD" || true
if [ $ok != 1 ]; then echo "$LOG" | tail -30; echo SHELF-FAILED; exit 1; fi

SETUP=$(echo "$LOG" | sed -n 's/^SETUP=//p' | tail -1)
NAME=$(basename "${SETUP//\\//}")
# unibridge-setup-<版>-<BuildId>.exe
VER=$(echo "$NAME" | sed -E 's/^unibridge-setup-(.+)-([0-9]+)\.exe$/\1/')
BUILD=$(echo "$NAME" | sed -E 's/^unibridge-setup-(.+)-([0-9]+)\.exe$/\2/')
mkdir -p dist/windows
scp -q "tofu:${SETUP//\\//}" "dist/windows/$NAME"
ls -l "dist/windows/$NAME"
if [ $PUBLISH = 1 ]; then
  appshelf publish -app unibridge -os windows -arch x86_64 -version "$VER" -build "$BUILD" \
    -commit "$(git rev-parse HEAD)" -note "$NOTE" -title unibridge "dist/windows/$NAME"
fi
echo "SHELF-END dist/windows/$NAME"
