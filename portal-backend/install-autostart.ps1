# Run this script once in PowerShell as Administrator to auto-start
# Kendra Voucher WiFi Backend silently whenever Windows boots.

$ErrorActionPreference = 'Stop'
$taskName = 'KendraVoucherWiFiPortal'
$backendDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$nodeExe = (Get-Command node -ErrorAction Stop).Source

Write-Host "Registering Windows auto-start task '$taskName'..." -ForegroundColor Cyan
Write-Host "  Node.js : $nodeExe"
Write-Host "  Folder  : $backendDir"

$action = New-ScheduledTaskAction -Execute $nodeExe -Argument 'server.js' -WorkingDirectory $backendDir
$trigger = New-ScheduledTaskTrigger -AtStartup
$settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable `
    -RestartCount 3 `
    -RestartInterval (New-TimeSpan -Minutes 1) `
    -ExecutionTimeLimit (New-TimeSpan -Days 0)
$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest

Register-ScheduledTask `
    -TaskName $taskName `
    -Action $action `
    -Trigger $trigger `
    -Settings $settings `
    -Principal $principal `
    -Description 'Auto-starts Kendra Voucher WiFi External Portal Backend on Windows startup.' `
    -Force | Out-Null

Write-Host ""
Write-Host "SUCCESS! '$taskName' will now start automatically every time your laptop turns on." -ForegroundColor Green
Write-Host "Note: Because your current backend is already running on port 80, the scheduled task will take over automatically on your next reboot."
