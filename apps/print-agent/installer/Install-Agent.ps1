$ErrorActionPreference = 'Stop'

. (Join-Path $PSScriptRoot 'AgentConfig.ps1')

$architecture = if ($env:PROCESSOR_ARCHITEW6432) {
  $env:PROCESSOR_ARCHITEW6432
} else {
  $env:PROCESSOR_ARCHITECTURE
}

if ($architecture -ne 'AMD64') {
  [System.Windows.Forms.MessageBox]::Show(
    'Este instalador requer Windows 64 bits (x64).',
    'PedeHub Print Agent',
    [System.Windows.Forms.MessageBoxButtons]::OK,
    [System.Windows.Forms.MessageBoxIcon]::Error
  ) | Out-Null
  exit 1
}

$installDirectory = Join-Path $env:LOCALAPPDATA 'PedeHub\PrintAgent'
$settingsPath = Join-Path $installDirectory 'settings.json'
$requiredPayload = @(
  'node.exe',
  'node-license.txt',
  'cli.js',
  'agent.js',
  'transports.js',
  'AgentConfig.ps1',
  'Configure-Agent.ps1',
  'Run-Agent.ps1',
  'Uninstall-Agent.ps1'
)

try {
  foreach ($file in $requiredPayload) {
    if (-not (Test-Path -LiteralPath (Join-Path $PSScriptRoot $file))) {
      throw "Arquivo do instalador ausente: $file"
    }
  }

  $existingSettings = Read-AgentSettings -Path $settingsPath
  $settings = $existingSettings

  if (-not $settings) {
    $settings = Show-AgentConfigDialog -RequireToken
    if (-not $settings) {
      [System.Windows.Forms.MessageBox]::Show(
        'Instalação cancelada. Nenhum agente foi configurado.',
        'PedeHub Print Agent',
        [System.Windows.Forms.MessageBoxButtons]::OK,
        [System.Windows.Forms.MessageBoxIcon]::Information
      ) | Out-Null
      exit 0
    }
  }

  Stop-InstalledAgentProcesses -InstallDirectory $installDirectory

  New-Item -ItemType Directory -Path $installDirectory -Force | Out-Null
  foreach ($file in $requiredPayload) {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot $file) -Destination (Join-Path $installDirectory $file) -Force
  }

  Save-AgentSettings -Path $settingsPath -Settings $settings
  Register-AgentTask -InstallDirectory $installDirectory

  $programsDirectory = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\PedeHub Print Agent'
  New-Item -ItemType Directory -Path $programsDirectory -Force | Out-Null
  $shell = New-Object -ComObject WScript.Shell

  $launchShortcut = $shell.CreateShortcut((Join-Path $programsDirectory 'Iniciar agente.lnk'))
  $launchShortcut.TargetPath = Join-Path $PSHOME 'powershell.exe'
  $launchShortcut.Arguments = '-NoLogo -NoProfile -STA -WindowStyle Hidden -ExecutionPolicy Bypass -File "{0}"' -f (Join-Path $installDirectory 'Run-Agent.ps1')
  $launchShortcut.WorkingDirectory = $installDirectory
  $launchShortcut.Save()

  $configureShortcut = $shell.CreateShortcut((Join-Path $programsDirectory 'Configurar agente.lnk'))
  $configureShortcut.TargetPath = Join-Path $PSHOME 'powershell.exe'
  $configureShortcut.Arguments = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "{0}"' -f (Join-Path $installDirectory 'Configure-Agent.ps1')
  $configureShortcut.WorkingDirectory = $installDirectory
  $configureShortcut.Save()

  $uninstallShortcut = $shell.CreateShortcut((Join-Path $programsDirectory 'Desinstalar agente.lnk'))
  $uninstallShortcut.TargetPath = Join-Path $PSHOME 'powershell.exe'
  $uninstallShortcut.Arguments = '-NoProfile -ExecutionPolicy Bypass -File "{0}"' -f (Join-Path $installDirectory 'Uninstall-Agent.ps1')
  $uninstallShortcut.WorkingDirectory = $installDirectory
  $uninstallShortcut.Save()

  $uninstallKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\PedeHubPrintAgent'
  New-Item -Path $uninstallKey -Force | Out-Null
  Set-ItemProperty -Path $uninstallKey -Name DisplayName -Value 'PedeHub Print Agent'
  Set-ItemProperty -Path $uninstallKey -Name DisplayVersion -Value '0.1.0'
  Set-ItemProperty -Path $uninstallKey -Name Publisher -Value 'PedeHub'
  Set-ItemProperty -Path $uninstallKey -Name InstallLocation -Value $installDirectory
  Set-ItemProperty -Path $uninstallKey -Name UninstallString -Value ('"{0}" -NoProfile -ExecutionPolicy Bypass -File "{1}"' -f (Join-Path $PSHOME 'powershell.exe'), (Join-Path $installDirectory 'Uninstall-Agent.ps1'))

  Start-ScheduledTask -TaskName 'PedeHubPrintAgent'

  [System.Windows.Forms.MessageBox]::Show(
    'Agente instalado e configurado para iniciar quando esta conta entrar no Windows. Volte ao PedeHub e atualize a aba Agentes Locais.',
    'PedeHub Print Agent',
    [System.Windows.Forms.MessageBoxButtons]::OK,
    [System.Windows.Forms.MessageBoxIcon]::Information
  ) | Out-Null
} catch {
  [System.Windows.Forms.MessageBox]::Show(
    "Não foi possível concluir a instalação: $($_.Exception.Message)",
    'Falha ao instalar PedeHub Print Agent',
    [System.Windows.Forms.MessageBoxButtons]::OK,
    [System.Windows.Forms.MessageBoxIcon]::Error
  ) | Out-Null
  exit 1
}
