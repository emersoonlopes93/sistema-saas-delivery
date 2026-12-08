$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
. (Join-Path $PSScriptRoot 'AgentConfig.ps1')

$script:installDirectory = $PSScriptRoot
$script:stateDirectory = Get-AgentStateDirectory -InstallDirectory $script:installDirectory
$script:settingsPath = Join-Path $PSScriptRoot 'settings.json'
$script:logDirectory = Join-Path $PSScriptRoot 'logs'
$script:stopSignalPath = Join-Path $script:stateDirectory 'stop.signal'
$script:statusFilePath = Join-Path $script:stateDirectory 'agent-status.json'
$script:trayPidPath = Join-Path $script:stateDirectory 'tray.pid'
$script:agentVersion = '0.1.0'
$script:trustedOrigins = 'https://api2.kigula.dpdns.org'
$script:agentProcess = $null
$script:stopping = $false
$script:nextStartAt = Get-Date
$script:lastAlertedState = $null

New-Item -ItemType Directory -Path $script:logDirectory -Force | Out-Null
New-Item -ItemType Directory -Path $script:stateDirectory -Force | Out-Null

$createdNewInstance = $false
$script:instanceMutex = New-Object System.Threading.Mutex($true, 'Local\PedeHubPrintAgentTray', [ref]$createdNewInstance)
if (-not $createdNewInstance) {
  $script:instanceMutex.Dispose()
  exit 0
}

function Write-AgentLog {
  param([Parameter(Mandatory = $true)][string]$Message)

  $logPath = Join-Path $script:logDirectory 'tray-host.log'
  if (Test-Path -LiteralPath $logPath) {
    $info = Get-Item -LiteralPath $logPath -ErrorAction SilentlyContinue
    if ($info -and $info.Length -ge 1MB) {
      Move-Item -LiteralPath $logPath -Destination (Join-Path $script:logDirectory 'tray-host.prev.log') -Force -ErrorAction SilentlyContinue
    }
  }
  Add-Content -LiteralPath $logPath -Value ('[{0}] {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Message)
}

function Set-AgentTrayStatus {
  param([Parameter(Mandatory = $true)][string]$Status)

  $safeMenuText = "Status: $Status"
  if ($script:statusItem -and $script:statusItem.Text -ne $safeMenuText) {
    $script:statusItem.Text = $safeMenuText
  }

  $fullTrayText = "PedeHub Print Agent - $Status"
  if ($fullTrayText.Length -gt 63) {
    $fullTrayText = $fullTrayText.Substring(0, 63)
  }
  if ($script:trayIcon -and $script:trayIcon.Text -ne $fullTrayText) {
    $script:trayIcon.Text = $fullTrayText
  }
}

function Update-TrayFromOperationalState {
  if (-not $script:agentProcess) {
    return
  }

  if (-not (Test-Path -LiteralPath $script:statusFilePath)) {
    Set-AgentTrayStatus 'Iniciando'
    return
  }

  try {
    $raw = Get-Content -LiteralPath $script:statusFilePath -Raw
    $state = $raw | ConvertFrom-Json
    if (-not $state -or -not $state.updatedAt) {
      return
    }

    $updatedAt = [DateTimeOffset]::Parse([string]$state.updatedAt)
    $ageSeconds = ([DateTimeOffset]::UtcNow - $updatedAt.ToUniversalTime()).TotalSeconds
    if ($ageSeconds -gt 45) {
      Set-AgentTrayStatus 'Reconectando'
      return
    }

    $statusText = if ($state.status) { [string]$state.status } else { 'Iniciando' }
    Set-AgentTrayStatus $statusText

    if ($state.stateCode -eq 'invalid_pairing' -and $script:lastAlertedState -ne 'invalid_pairing') {
      $script:lastAlertedState = 'invalid_pairing'
      if ($script:trayIcon) {
        $script:trayIcon.ShowBalloonTip(
          6000,
          'PedeHub Print Agent',
          'Pareamento inválido ou revogado. Use "Configurar agente" para informar um novo token.',
          [System.Windows.Forms.ToolTipIcon]::Warning
        )
      }
    } elseif ($state.stateCode -eq 'connected') {
      $script:lastAlertedState = 'connected'
    }
  } catch {
    # Leitura concorrente transitória é ignorada até o próximo tick
  }
}

function Stop-AgentProcess {
  if (-not $script:agentProcess) {
    return
  }

  $process = $script:agentProcess
  $script:agentProcess = $null

  Set-AgentTrayStatus 'Encerrando'
  [System.IO.File]::WriteAllText($script:stopSignalPath, (Get-Date -Format 'o'), [System.Text.UTF8Encoding]::new($false))

  $process.Refresh()
  if (-not $process.HasExited) {
    $exitedGracefully = $process.WaitForExit(10000)
    if (-not $exitedGracefully) {
      Write-AgentLog 'Encerramento gracioso excedeu 10s; aplicando encerramento forçado.'
      Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue
      [void]$process.WaitForExit(5000)
    }
  }
  $process.Dispose()
  Remove-Item -LiteralPath $script:stopSignalPath -Force -ErrorAction SilentlyContinue
}

function Start-AgentProcess {
  if ($script:agentProcess) {
    $script:agentProcess.Refresh()
    if (-not $script:agentProcess.HasExited) {
      return
    }
    $script:agentProcess.Dispose()
    $script:agentProcess = $null
  }

  $script:nextStartAt = (Get-Date).AddSeconds(30)
  $tokenPointer = [IntPtr]::Zero
  try {
    # Garante que não existam workers órfãos deste diretório antes de iniciar um novo
    $orphans = @(Get-InstalledAgentProcesses -InstallDirectory $script:installDirectory | Where-Object { $_.Kind -eq 'worker' })
    if ($orphans.Count -gt 0) {
      Write-AgentLog ("Encerrando {0} worker(s) órfão(s) antes de iniciar." -f $orphans.Count)
      Stop-InstalledAgentProcesses -InstallDirectory $script:installDirectory -GracefulTimeoutSeconds 10 -SkipScheduledTask
    }

    Remove-Item -LiteralPath $script:stopSignalPath -Force -ErrorAction SilentlyContinue
    $settings = Read-AgentSettings -Path $script:settingsPath
    if (-not $settings -or -not $settings.protectedToken) {
      throw 'Configuração do agente ausente. Use Configurar agente.'
    }

    $secureToken = ConvertTo-SecureString $settings.protectedToken
    $tokenPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureToken)
    $agentToken = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($tokenPointer)
    $bootstrapApiUrl = 'https://api2.kigula.dpdns.org'
    $apiBaseUrl = if ($settings.apiBaseUrl) { [string]$settings.apiBaseUrl } else { $bootstrapApiUrl }
    $logStamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $stdoutPath = Join-Path $script:logDirectory "agent-$logStamp.log"
    $stderrPath = Join-Path $script:logDirectory "agent-errors-$logStamp.log"

    foreach ($pattern in @('agent-[0-9]*.log', 'agent-errors-[0-9]*.log')) {
      Get-ChildItem -Path $script:logDirectory -Filter $pattern -ErrorAction SilentlyContinue |
        Sort-Object LastWriteTime -Descending |
        Select-Object -Skip 20 |
        Remove-Item -Force -ErrorAction SilentlyContinue
    }

    $env:PRINT_AGENT_TOKEN = $agentToken
    $env:PRINT_AGENT_API_URL = $apiBaseUrl
    $env:PRINT_AGENT_BOOTSTRAP_URL = $bootstrapApiUrl
    $env:PRINT_AGENT_TRUSTED_ORIGINS = $script:trustedOrigins
    $env:PRINT_AGENT_ALLOW_LOOPBACK_HTTP = 'false'
    $env:PRINT_AGENT_REQUEST_TIMEOUT_MS = '15000'
    $env:PRINT_AGENT_STATE_DIR = $script:stateDirectory
    $env:PRINT_AGENT_STOP_FILE = $script:stopSignalPath
    try {
      $script:agentProcess = Start-Process `
        -FilePath (Join-Path $script:installDirectory 'node.exe') `
        -ArgumentList 'cli.js' `
        -WorkingDirectory $script:installDirectory `
        -WindowStyle Hidden `
        -PassThru `
        -RedirectStandardOutput $stdoutPath `
        -RedirectStandardError $stderrPath
    } finally {
      Remove-Item Env:\PRINT_AGENT_TOKEN -ErrorAction SilentlyContinue
      Remove-Item Env:\PRINT_AGENT_API_URL -ErrorAction SilentlyContinue
      Remove-Item Env:\PRINT_AGENT_BOOTSTRAP_URL -ErrorAction SilentlyContinue
      Remove-Item Env:\PRINT_AGENT_TRUSTED_ORIGINS -ErrorAction SilentlyContinue
      Remove-Item Env:\PRINT_AGENT_ALLOW_LOOPBACK_HTTP -ErrorAction SilentlyContinue
      Remove-Item Env:\PRINT_AGENT_REQUEST_TIMEOUT_MS -ErrorAction SilentlyContinue
      Remove-Item Env:\PRINT_AGENT_STATE_DIR -ErrorAction SilentlyContinue
      Remove-Item Env:\PRINT_AGENT_STOP_FILE -ErrorAction SilentlyContinue
    }

    $agentToken = $null
    $script:nextStartAt = [DateTime]::MaxValue
    Set-AgentTrayStatus 'Iniciando'
    Write-AgentLog 'Processo do agente iniciado.'
  } catch {
    Set-AgentTrayStatus 'Sem conexão'
    Write-AgentLog ("Falha ao iniciar o agente: {0}" -f $_.Exception.Message)
    if ($script:trayIcon) {
      $script:trayIcon.ShowBalloonTip(
        5000,
        'PedeHub Print Agent',
        'O agente não iniciou. Abra os logs ou use Configurar agente.',
        [System.Windows.Forms.ToolTipIcon]::Warning
      )
    }
  } finally {
    $agentToken = $null
    if ($tokenPointer -ne [IntPtr]::Zero) {
      [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($tokenPointer)
    }
    Remove-Item Env:\PRINT_AGENT_TOKEN -ErrorAction SilentlyContinue
    Remove-Item Env:\PRINT_AGENT_API_URL -ErrorAction SilentlyContinue
    Remove-Item Env:\PRINT_AGENT_BOOTSTRAP_URL -ErrorAction SilentlyContinue
    Remove-Item Env:\PRINT_AGENT_TRUSTED_ORIGINS -ErrorAction SilentlyContinue
    Remove-Item Env:\PRINT_AGENT_ALLOW_LOOPBACK_HTTP -ErrorAction SilentlyContinue
    Remove-Item Env:\PRINT_AGENT_REQUEST_TIMEOUT_MS -ErrorAction SilentlyContinue
    Remove-Item Env:\PRINT_AGENT_STATE_DIR -ErrorAction SilentlyContinue
    Remove-Item Env:\PRINT_AGENT_STOP_FILE -ErrorAction SilentlyContinue
  }
}

function Restart-AgentProcess {
  Stop-AgentProcess
  Start-AgentProcess
}

function Open-AgentLogsFolder {
  Start-Process -FilePath (Join-Path $env:WINDIR 'explorer.exe') -ArgumentList ('"{0}"' -f $script:logDirectory)
}

$script:contextMenu = New-Object System.Windows.Forms.ContextMenuStrip
$script:statusItem = New-Object System.Windows.Forms.ToolStripMenuItem('Status: Iniciando')
$script:statusItem.Enabled = $false
[void]$script:contextMenu.Items.Add($script:statusItem)
$script:versionItem = New-Object System.Windows.Forms.ToolStripMenuItem("Versão: $script:agentVersion")
$script:versionItem.Enabled = $false
[void]$script:contextMenu.Items.Add($script:versionItem)
[void]$script:contextMenu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))

$configureItem = New-Object System.Windows.Forms.ToolStripMenuItem('Configurar agente')
$configureItem.add_Click({
  try {
    $existingSettings = Read-AgentSettings -Path $script:settingsPath
    $settings = Show-AgentConfigDialog -ExistingSettings $existingSettings
    if ($settings) {
      Save-AgentSettings -Path $script:settingsPath -Settings $settings
      $script:lastAlertedState = $null
      Restart-AgentProcess
    }
  } catch {
    Write-AgentLog ("Falha ao configurar o agente: {0}" -f $_.Exception.Message)
    [System.Windows.Forms.MessageBox]::Show(
      "Não foi possível configurar o agente: $($_.Exception.Message)",
      'PedeHub Print Agent',
      [System.Windows.Forms.MessageBoxButtons]::OK,
      [System.Windows.Forms.MessageBoxIcon]::Error
    ) | Out-Null
  }
})
[void]$script:contextMenu.Items.Add($configureItem)

$openLogsItem = New-Object System.Windows.Forms.ToolStripMenuItem('Abrir logs')
$openLogsItem.add_Click({ Open-AgentLogsFolder })
[void]$script:contextMenu.Items.Add($openLogsItem)

$restartItem = New-Object System.Windows.Forms.ToolStripMenuItem('Reiniciar agente')
$restartItem.add_Click({ Restart-AgentProcess })
[void]$script:contextMenu.Items.Add($restartItem)
[void]$script:contextMenu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))

$exitItem = New-Object System.Windows.Forms.ToolStripMenuItem('Sair do agente')
$exitItem.add_Click({
  $script:stopping = $true
  Stop-AgentProcess
  $script:applicationContext.ExitThread()
})
[void]$script:contextMenu.Items.Add($exitItem)

$script:trayIcon = New-Object System.Windows.Forms.NotifyIcon
$script:trayIcon.Icon = [System.Drawing.SystemIcons]::Application
$script:trayIcon.Text = 'PedeHub Print Agent - Iniciando'
$script:trayIcon.ContextMenuStrip = $script:contextMenu
$script:trayIcon.Visible = $true
$script:trayIcon.add_DoubleClick({ Open-AgentLogsFolder })

$script:monitorTimer = New-Object System.Windows.Forms.Timer
$script:monitorTimer.Interval = 2000
$script:monitorTimer.add_Tick({
  if ($script:agentProcess) {
    $script:agentProcess.Refresh()
    if ($script:agentProcess.HasExited) {
      $exitCode = $script:agentProcess.ExitCode
      $script:agentProcess.Dispose()
      $script:agentProcess = $null
      Write-AgentLog "Processo do agente encerrou com código $exitCode."
      Set-AgentTrayStatus 'Reconectando'
      $script:nextStartAt = (Get-Date).AddSeconds(10)
    } else {
      Update-TrayFromOperationalState
    }
  }

  if (-not $script:stopping -and -not $script:agentProcess -and (Get-Date) -ge $script:nextStartAt) {
    Start-AgentProcess
  }
})

[System.IO.File]::WriteAllText(
  $script:trayPidPath,
  (ConvertTo-Json ([pscustomobject]@{ pid = $PID; startedAt = (Get-Date -Format 'o') })),
  [System.Text.UTF8Encoding]::new($false)
)

$script:applicationContext = New-Object System.Windows.Forms.ApplicationContext
try {
  Start-AgentProcess
  $script:monitorTimer.Start()
  [System.Windows.Forms.Application]::Run($script:applicationContext)
} finally {
  $script:stopping = $true
  $script:monitorTimer.Stop()
  Stop-AgentProcess
  Remove-Item -LiteralPath $script:trayPidPath -Force -ErrorAction SilentlyContinue
  $script:trayIcon.Visible = $false
  $script:trayIcon.Dispose()
  $script:contextMenu.Dispose()
  $script:monitorTimer.Dispose()
  if ($script:instanceMutex) {
    try { $script:instanceMutex.ReleaseMutex() } catch {}
    $script:instanceMutex.Dispose()
  }
  Write-AgentLog 'Agente de bandeja encerrado.'
}
