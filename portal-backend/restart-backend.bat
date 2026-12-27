@echo off
title Restart Kendra Voucher WiFi Backend
echo Restarting Kendra Voucher WiFi Backend (KendraVoucherWiFiPortal)...
powershell -NoProfile -ExecutionPolicy Bypass -Command "Start-Process powershell -Verb RunAs -Wait -ArgumentList '-NoProfile -ExecutionPolicy Bypass -Command \"Stop-ScheduledTask -TaskName ''KendraVoucherWiFiPortal'' -ErrorAction SilentlyContinue; Get-NetTCPConnection -LocalPort 80 -State Listen -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force }; Start-Sleep 1; Start-ScheduledTask -TaskName ''KendraVoucherWiFiPortal''; Write-Host ''Done! Kendra Voucher WiFi Backend restarted on port 80.'' -ForegroundColor Green; Start-Sleep 2\"'"
