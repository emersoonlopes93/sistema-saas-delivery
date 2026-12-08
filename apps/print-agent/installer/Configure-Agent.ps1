$ErrorActionPreference = 'Stop'

$hostExe = Join-Path $PSScriptRoot 'PedeHubPrintAgent.exe'
if (Test-Path -LiteralPath $hostExe) {
  Start-Process -FilePath $hostExe -ArgumentList '--configure' -WorkingDirectory $PSScriptRoot
  return
}

. (Join-Path $PSScriptRoot 'AgentConfig.ps1')
$settingsPath = Join-Path $PSScriptRoot 'settings.json'

try {
  $existingSettings = Read-AgentSettings -Path $settingsPath
  $settings = Show-AgentConfigDialog -ExistingSettings $existingSettings
  if (-not $settings) {
    return
  }

  Save-AgentSettings -Path $settingsPath -Settings $settings

  Stop-InstalledAgentProcesses -InstallDirectory $PSScriptRoot -GracefulTimeoutSeconds 12
  $existingTask = Get-ScheduledTask -TaskName 'PedeHubPrintAgent' -ErrorAction SilentlyContinue
  if ($existingTask) {
    Start-ScheduledTask -TaskName 'PedeHubPrintAgent'
  } else {
    Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') `
      -ArgumentList ('-NoLogo -NoProfile -STA -WindowStyle Hidden -ExecutionPolicy Bypass -File "{0}"' -f (Join-Path $PSScriptRoot 'Run-Agent.ps1')) `
      -WorkingDirectory $PSScriptRoot
  }

  [System.Windows.Forms.MessageBox]::Show(
    'Configuração salva. O agente foi reiniciado.',
    'PedeHub Print Agent',
    [System.Windows.Forms.MessageBoxButtons]::OK,
    [System.Windows.Forms.MessageBoxIcon]::Information
  ) | Out-Null
} catch {
  [System.Windows.Forms.MessageBox]::Show(
    "Não foi possível salvar a configuração: $($_.Exception.Message)",
    'PedeHub Print Agent',
    [System.Windows.Forms.MessageBoxButtons]::OK,
    [System.Windows.Forms.MessageBoxIcon]::Error
  ) | Out-Null
  exit 1
}
