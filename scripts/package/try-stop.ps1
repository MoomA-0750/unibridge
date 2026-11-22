Get-Process node,redis-server -ErrorAction SilentlyContinue | ? { $_.Path -like '*\ub-app\stage\*' } | Stop-Process -Force
Get-Process node,redis-server -ErrorAction SilentlyContinue | ? { $_.Path -like '*\ub-app\stage\*' } | Measure | % { "残り: $($_.Count)" }
