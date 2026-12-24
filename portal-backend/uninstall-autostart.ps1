# Run in PowerShell as Administrator to remove the Windows auto-start task.
$taskName = 'KendraVoucherWiFiPortal'
if (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) {
    Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
    Write-Host "Removed auto-start task '$taskName'." -ForegroundColor Yellow
} else {
    Write-Host "Auto-start task '$taskName' is not installed."
}
