$ErrorActionPreference = 'Stop'

. (Join-Path $PSScriptRoot 'AgentConfig.ps1')

$settingsPath = Join-Path $PSScriptRoot 'settings.json'

try {
  $existingSettings = Read-AgentSettings -Path $settingsPath
  $settings = Show-AgentConfigDialog -ExistingSettings $existingSettings
  if (-not $settings) {
    return
  }

  Save-AgentSettings -Path $settingsPath -Settings $settings

  $existingTask = Get-ScheduledTask -TaskName 'PedeHubPrintAgent' -ErrorAction SilentlyContinue
  if ($existingTask) {
    Stop-ScheduledTask -TaskName 'PedeHubPrintAgent' -ErrorAction SilentlyContinue
    Start-ScheduledTask -TaskName 'PedeHubPrintAgent'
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
