Stop-ScheduledTask -TaskName 'KendraVoucherWiFiPortal' -ErrorAction SilentlyContinue
$conns = Get-NetTCPConnection -LocalPort 80 -State Listen -ErrorAction SilentlyContinue
foreach ($c in $conns) {
  Stop-Process -Id $c.OwningProcess -Force -ErrorAction SilentlyContinue
}
Start-Sleep -Seconds 1
Start-ScheduledTask -TaskName 'KendraVoucherWiFiPortal'
Write-Host 'Done! Kendra Voucher WiFi Backend restarted on port 80.' -ForegroundColor Green
Start-Sleep -Seconds 2
