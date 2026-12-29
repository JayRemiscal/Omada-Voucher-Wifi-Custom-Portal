@echo off
title Restart Kendra Voucher WiFi Backend
echo Restarting Kendra Voucher WiFi Backend (KendraVoucherWiFiPortal)...
powershell -NoProfile -ExecutionPolicy Bypass -Command "Start-Process powershell -Verb RunAs -Wait -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File','%~dp0restart-backend.ps1'"
