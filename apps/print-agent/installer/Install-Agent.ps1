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
  'PedeHubPrintAgent.exe',
  'pedehub-printer.ico',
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
  $settingsToSave = $existingSettings
  $createDesktopShortcut = $false

  if (-not $existingSettings) {
    $dialogResult = Show-AgentConfigDialog -RequireToken -ShowDesktopShortcutOption
    if (-not $dialogResult) {
      [System.Windows.Forms.MessageBox]::Show(
        'Instalação cancelada. Nenhum agente foi configurado.',
        'PedeHub Print Agent',
        [System.Windows.Forms.MessageBoxButtons]::OK,
        [System.Windows.Forms.MessageBoxIcon]::Information
      ) | Out-Null
      exit 0
    }
    $createDesktopShortcut = [bool]$dialogResult.createDesktopShortcut
    $settingsToSave = [pscustomobject]@{
      apiBaseUrl = $dialogResult.apiBaseUrl
      protectedToken = $dialogResult.protectedToken
    }
  }

  Stop-InstalledAgentProcesses -InstallDirectory $installDirectory -GracefulTimeoutSeconds 12

  New-Item -ItemType Directory -Path $installDirectory -Force | Out-Null
  foreach ($file in $requiredPayload) {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot $file) -Destination (Join-Path $installDirectory $file) -Force
  }

  Save-AgentSettings -Path $settingsPath -Settings $settingsToSave
  Register-AgentTask -InstallDirectory $installDirectory

  $hostExePath = Join-Path $installDirectory 'PedeHubPrintAgent.exe'
  $iconPath = Join-Path $installDirectory 'pedehub-printer.ico'

  $programsDirectory = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\PedeHub Print Agent'
  New-Item -ItemType Directory -Path $programsDirectory -Force | Out-Null

  # Remove atalho legado caso exista de versões anteriores
  Remove-Item -LiteralPath (Join-Path $programsDirectory 'Iniciar agente.lnk') -Force -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath (Join-Path $programsDirectory 'Configurar agente.lnk') -Force -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath (Join-Path $programsDirectory 'Desinstalar agente.lnk') -Force -ErrorAction SilentlyContinue

  $shell = New-Object -ComObject WScript.Shell

  $launchShortcut = $shell.CreateShortcut((Join-Path $programsDirectory 'PedeHub Print Agent.lnk'))
  $launchShortcut.TargetPath = $hostExePath
  $launchShortcut.WorkingDirectory = $installDirectory
  $launchShortcut.IconLocation = "$iconPath,0"
  $launchShortcut.Description = 'Abrir PedeHub Print Agent'
  $launchShortcut.Save()

  $configureShortcut = $shell.CreateShortcut((Join-Path $programsDirectory 'Configurar PedeHub Print Agent.lnk'))
  $configureShortcut.TargetPath = $hostExePath
  $configureShortcut.Arguments = '--configure'
  $configureShortcut.WorkingDirectory = $installDirectory
  $configureShortcut.IconLocation = "$iconPath,0"
  $configureShortcut.Description = 'Configurar token do PedeHub Print Agent'
  $configureShortcut.Save()

  $uninstallShortcut = $shell.CreateShortcut((Join-Path $programsDirectory 'Desinstalar PedeHub Print Agent.lnk'))
  $uninstallShortcut.TargetPath = Join-Path $PSHOME 'powershell.exe'
  $uninstallShortcut.Arguments = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "{0}"' -f (Join-Path $installDirectory 'Uninstall-Agent.ps1')
  $uninstallShortcut.WorkingDirectory = $installDirectory
  $uninstallShortcut.IconLocation = "$iconPath,0"
  $uninstallShortcut.Description = 'Desinstalar PedeHub Print Agent'
  $uninstallShortcut.Save()

  $desktopPath = [Environment]::GetFolderPath('Desktop')
  $desktopShortcutPath = Join-Path $desktopPath 'PedeHub Print Agent.lnk'
  if ($createDesktopShortcut -or (Test-Path -LiteralPath $desktopShortcutPath)) {
    $desktopShortcut = $shell.CreateShortcut($desktopShortcutPath)
    $desktopShortcut.TargetPath = $hostExePath
    $desktopShortcut.WorkingDirectory = $installDirectory
    $desktopShortcut.IconLocation = "$iconPath,0"
    $desktopShortcut.Description = 'Abrir PedeHub Print Agent'
    $desktopShortcut.Save()
  }

  $uninstallKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\PedeHubPrintAgent'
  New-Item -Path $uninstallKey -Force | Out-Null
  Set-ItemProperty -Path $uninstallKey -Name DisplayName -Value 'PedeHub Print Agent'
  Set-ItemProperty -Path $uninstallKey -Name DisplayVersion -Value '0.1.0'
  Set-ItemProperty -Path $uninstallKey -Name Publisher -Value 'PedeHub'
  Set-ItemProperty -Path $uninstallKey -Name DisplayIcon -Value $iconPath
  Set-ItemProperty -Path $uninstallKey -Name InstallLocation -Value $installDirectory
  Set-ItemProperty -Path $uninstallKey -Name UninstallString -Value ('"{0}" -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "{1}"' -f (Join-Path $PSHOME 'powershell.exe'), (Join-Path $installDirectory 'Uninstall-Agent.ps1'))

  # Inicia o aplicativo gráfico nativo (subsystem GUI) de forma independente do instalador
  Start-Process -FilePath $hostExePath -ArgumentList '--minimized' -WorkingDirectory $installDirectory

  [System.Windows.Forms.MessageBox]::Show(
    'PedeHub Print Agent instalado com sucesso! O ícone já está ativo na bandeja do Windows. Você também pode abri-lo pelo Menu Iniciar.',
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
