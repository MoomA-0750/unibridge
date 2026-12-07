#!/bin/bash
# tofu の本番（ub-app\install の packages・frontend・unity-editor・tool-data）へ、この clone の HEAD（今のブランチ）を反映する。
# push は要らない（git bundle で渡す）。仕事中なら swap-lib.ps1 が BLOCKED で止まり、何も入れ替わらない。
# 組み立てと入れ替えは、見える側のタスク（schtasks /it）で走らせる（ssh の子は、ssh が閉じると一緒に消えるため）。
# 前の版は ub-app\install-prev-20261123-lib（その前は -lib2）へ退避される。戻し方は docs/HANDOFF.md。
#   使い方: scripts/deploy-tofu-lib.sh          （終わりに DEPLOY-END。失敗は DEPLOY-FAILED）
#   裏で動かすとき: python3 ~/Documents/git-cloned/Obsidian-Vault/Meta/Scripts/bgguard.py --max 900 --stall 400 -- scripts/deploy-tofu-lib.sh
# 注意: ub-lib の試験用の口（lib-run.ps1）が動いていれば、先に止める（lib-kill.ps1。このスクリプトも止める）。
#       tofu で pwsh に渡すコマンドの文字列に「ub-lib」「ub-fixture-server」を含めると、lib-kill.ps1 が自分自身を止める
set -e
cd "$(git rev-parse --show-toplevel)"
# 今の ub-lib\src の先頭（bundle の前提 commit）
PREREQ=$(ssh tofu 'cd C:\Users\MoomA\ub-lib\src; git log --format=%h -1' | tail -1 | tr -d '\r')
D=$(mktemp -d)
# 束には HEAD を入れ、tofu の build-lib.ps1 は HEAD を取り込む（ブランチの名前に依らない）
git bundle create "$D/lib.bundle" "$PREREQ..HEAD" HEAD >/dev/null 2>&1 || git bundle create "$D/lib.bundle" HEAD >/dev/null 2>&1
scp -q "$D/lib.bundle" tofu:C:/Users/MoomA/ub-lib/lib.bundle
rm -rf "$D"
ssh tofu 'pwsh -NoProfile -File C:\Users\MoomA\ub-lib\kill.ps1; Remove-Item -Recurse -Force C:\Users\MoomA\ub-app\stage-lib -ErrorAction SilentlyContinue; Remove-Item C:\Users\MoomA\ub-app\install-build-lib.log -ErrorAction SilentlyContinue; schtasks /create /tn ub-lib-build /tr "pwsh -NoProfile -WindowStyle Hidden -File C:\Users\MoomA\ub-app\build-lib.ps1" /sc once /st 23:59 /it /f | Out-Null; schtasks /run /tn ub-lib-build' >/dev/null
sleep 20
built=0
for i in $(seq 1 300); do
  r=$(ssh tofu 'Get-Content C:\Users\MoomA\ub-app\install-build-lib.log -Tail 2' 2>&1)
  echo "build $i: $(echo "$r" | tail -1 | cut -c1-100)"
  case "$r" in *BUILD-DONE*) built=1; break ;; *BUILD-FAILED*) echo "$r"; echo DEPLOY-FAILED; exit 1 ;; esac
  sleep 6
done
# 時間切れのまま入れ替えると、組みかけの木が入る
[ $built = 1 ] || { echo "組み立てが終わりません"; echo DEPLOY-FAILED; exit 1; }
ssh tofu 'Get-Content C:\Users\MoomA\ub-app\install-build-lib.log | Select-Object -Skip 1 -First 1'
# 退避の入れ替え（lib → lib2。古い lib2 は消す）
ssh tofu 'Remove-Item -Recurse -Force C:\Users\MoomA\ub-app\install-prev-20261123-lib2 -ErrorAction SilentlyContinue; Rename-Item C:\Users\MoomA\ub-app\install-prev-20261123-lib install-prev-20261123-lib2 -ErrorAction SilentlyContinue; Remove-Item C:\Users\MoomA\ub-app\swap-lib.log -ErrorAction SilentlyContinue; schtasks /create /tn ub-lib-swap /tr "pwsh -NoProfile -WindowStyle Hidden -File C:\Users\MoomA\ub-app\swap-lib.ps1" /sc once /st 23:59 /it /f | Out-Null; schtasks /run /tn ub-lib-swap' >/dev/null
sleep 30
for i in $(seq 1 40); do
  r=$(ssh tofu 'Get-Content C:\Users\MoomA\ub-app\swap-lib.log' 2>&1)
  case "$r" in *SWAP-DONE*|*BLOCKED*|*ABORT*) break ;; esac
  sleep 5
done
echo "$r"
ssh tofu 'schtasks /delete /tn ub-lib-swap /f | Out-Null; schtasks /delete /tn ub-lib-build /f | Out-Null'
echo DEPLOY-END
