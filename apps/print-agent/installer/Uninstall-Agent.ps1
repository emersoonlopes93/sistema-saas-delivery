$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.Windows.Forms

$answer = [System.Windows.Forms.MessageBox]::Show(
  'Deseja remover o PedeHub Print Agent deste computador?',
  'Desinstalar PedeHub Print Agent',
  [System.Windows.Forms.MessageBoxButtons]::YesNo,
  [System.Windows.Forms.MessageBoxIcon]::Question
)

if ($answer -ne [System.Windows.Forms.DialogResult]::Yes) {
  return
}

$installDirectory = $PSScriptRoot
$programsDirectory = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\PedeHub Print Agent'
$desktopShortcutPath = Join-Path ([Environment]::GetFolderPath('Desktop')) 'PedeHub Print Agent.lnk'
$uninstallKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\PedeHubPrintAgent'

. (Join-Path $installDirectory 'AgentConfig.ps1')
Stop-InstalledAgentProcesses -InstallDirectory $installDirectory -GracefulTimeoutSeconds 12
Unregister-ScheduledTask -TaskName 'PedeHubPrintAgent' -Confirm:$false -ErrorAction SilentlyContinue
Remove-Item -LiteralPath $programsDirectory -Recurse -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath $desktopShortcutPath -Force -ErrorAction SilentlyContinue
Remove-Item -Path $uninstallKey -Recurse -Force -ErrorAction SilentlyContinue

$escapedInstallDirectory = $installDirectory.Replace("'", "''")
$cleanupPath = Join-Path $env:TEMP ('PedeHubPrintAgent-uninstall-{0}.ps1' -f [Guid]::NewGuid().ToString('N'))
$cleanupScript = @"
Start-Sleep -Seconds 2
Remove-Item -LiteralPath '$escapedInstallDirectory' -Recurse -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath `$PSCommandPath -Force -ErrorAction SilentlyContinue
"@
[System.IO.File]::WriteAllText($cleanupPath, $cleanupScript, [System.Text.UTF8Encoding]::new($false))
Set-Location $env:TEMP
Start-Process `
  -FilePath (Join-Path $PSHOME 'powershell.exe') `
  -ArgumentList ('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "{0}"' -f $cleanupPath) `
  -WorkingDirectory $env:TEMP `
  -WindowStyle Hidden

[System.Windows.Forms.MessageBox]::Show(
  'O agente foi removido. Os arquivos de diagnóstico fora da pasta do aplicativo foram preservados.',
  'PedeHub Print Agent',
  [System.Windows.Forms.MessageBoxButtons]::OK,
  [System.Windows.Forms.MessageBoxIcon]::Information
) | Out-Null
