# 設定の窓・メニューのスクショ（tofu の見える側のセッションで走らせる。conhost --headless powershell で起こすと端末が出ない）
﻿Add-Type -AssemblyName System.Windows.Forms, System.Drawing, UIAutomationClient, UIAutomationTypes
Add-Type @"
using System.Runtime.InteropServices;
public class M { [DllImport("user32.dll")] public static extern bool SetProcessDPIAware(); [DllImport("user32.dll")] public static extern bool SetCursorPos(int x,int y);
 [DllImport("user32.dll")] public static extern void mouse_event(int f,int dx,int dy,int d,int e); }
"@
[void][M]::SetProcessDPIAware()
function Shot($n){ $b=[Windows.Forms.Screen]::PrimaryScreen.Bounds; $bmp=New-Object Drawing.Bitmap $b.Width,$b.Height; $g=[Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen($b.Location,[Drawing.Point]::Empty,$b.Size); $bmp.Save("C:\Users\MoomA\ub-app\$n.png"); $g.Dispose(); $bmp.Dispose() }
$exe="C:\Users\MoomA\ub-app\app-out\unibridge.exe"
$a="--root C:\Users\MoomA\ub-app\stage --data C:\Users\MoomA\ub-app\data-tray --redis-port 6390 --backend-port 3101 --front-port 3100"
$log="C:\Users\MoomA\ub-app\app-test.txt"
Get-Process unibridge,unibridge-tray -ea 0 | Stop-Process -Force
Start-Sleep 2
Start-Process $exe -ArgumentList $a
Start-Sleep 25
"alive: $((Get-Process unibridge -ea 0).Count)  ports: $((Test-NetConnection 127.0.0.1 -Port 3100 -WarningAction SilentlyContinue).TcpTestSucceeded)" | Out-File $log
foreach($pg in "status","setup","projects","downloads","general"){
  Start-Process $exe -ArgumentList ($a + " --settings $pg"); Start-Sleep 4; $cond=New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::NameProperty,"unibridge Settings"); $w=[Windows.Automation.AutomationElement]::RootElement.FindFirst([Windows.Automation.TreeScope]::Children,$cond); if($w){ try{$w.SetFocus()}catch{}; "win found $pg" | Out-File $log -Append } else { "no win $pg" | Out-File $log -Append }; Start-Sleep 1; Shot "app_$pg"
}
# メニュー
$root=[Windows.Automation.AutomationElement]::RootElement
function FindIcon { $all=$root.FindAll([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.Condition]::TrueCondition); foreach($e in $all){ if($e.Current.Name -like "unibridge*" -and $e.Current.ControlType.ProgrammaticName -like "*Button*"){ return $e } } }
$hit=FindIcon
if(-not $hit){ $all=$root.FindAll([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.Condition]::TrueCondition); foreach($e in $all){ if($e.Current.AutomationId -eq "NotificationChevron"){ try{ $e.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke() }catch{}; Start-Sleep 1; break } }; $hit=FindIcon }
if($hit){ $r=$hit.Current.BoundingRectangle; "icon at $r" | Out-File $log -Append; [M]::SetCursorPos([int]($r.X+$r.Width/2),[int]($r.Y+$r.Height/2)); Start-Sleep -m 500; [M]::mouse_event(8,0,0,0,0); [M]::mouse_event(16,0,0,0,0); Start-Sleep 2; Shot "app_menu" } else { "no icon" | Out-File $log -Append; Shot "app_menu" }
"done" | Out-File $log -Append
