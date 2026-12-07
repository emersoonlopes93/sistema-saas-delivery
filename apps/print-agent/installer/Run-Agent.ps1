$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
. (Join-Path $PSScriptRoot 'AgentConfig.ps1')

$script:installDirectory = $PSScriptRoot
$script:settingsPath = Join-Path $PSScriptRoot 'settings.json'
$script:logDirectory = Join-Path $PSScriptRoot 'logs'
$script:agentVersion = '0.1.0'
$script:agentProcess = $null
$script:stopping = $false
$script:nextStartAt = Get-Date

New-Item -ItemType Directory -Path $script:logDirectory -Force | Out-Null

$createdNewInstance = $false
$script:instanceMutex = New-Object System.Threading.Mutex($true, 'Local\PedeHubPrintAgentTray', [ref]$createdNewInstance)
if (-not $createdNewInstance) {
  $script:instanceMutex.Dispose()
  exit 0
}

function Write-AgentLog {
  param([Parameter(Mandatory = $true)][string]$Message)

  Add-Content -LiteralPath (Join-Path $script:logDirectory 'tray-host.log') `
    -Value ('[{0}] {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Message)
}

function Set-AgentTrayStatus {
  param([Parameter(Mandatory = $true)][string]$Status)

  if ($script:statusItem) {
    $script:statusItem.Text = "Status: $Status"
  }
  if ($script:trayIcon) {
    $script:trayIcon.Text = "PedeHub Print Agent - $Status"
  }
}

function Stop-AgentProcess {
  if (-not $script:agentProcess) {
    return
  }

  $process = $script:agentProcess
  $script:agentProcess = $null
  $process.Refresh()
  if (-not $process.HasExited) {
    Stop-Process -Id $process.Id -Force
    [void]$process.WaitForExit(5000)
  }
  $process.Dispose()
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
    }

    $agentToken = $null
    $script:nextStartAt = [DateTime]::MaxValue
    Set-AgentTrayStatus 'Em execução'
    Write-AgentLog 'Processo do agente iniciado.'
  } catch {
    Set-AgentTrayStatus 'Atenção - ver logs'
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
  }
}

function Restart-AgentProcess {
  Stop-AgentProcess
  Start-AgentProcess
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
$openLogsItem.add_Click({
  Start-Process -FilePath (Join-Path $env:WINDIR 'explorer.exe') -ArgumentList $script:logDirectory
})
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
$script:trayIcon.add_DoubleClick({ Start-Process -FilePath (Join-Path $env:WINDIR 'explorer.exe') -ArgumentList $script:logDirectory })

$script:monitorTimer = New-Object System.Windows.Forms.Timer
$script:monitorTimer.Interval = 5000
$script:monitorTimer.add_Tick({
  if ($script:agentProcess) {
    $script:agentProcess.Refresh()
    if ($script:agentProcess.HasExited) {
      $exitCode = $script:agentProcess.ExitCode
      $script:agentProcess.Dispose()
      $script:agentProcess = $null
      Write-AgentLog "Processo do agente encerrou com código $exitCode."
      Set-AgentTrayStatus 'Reiniciando'
      $script:nextStartAt = (Get-Date).AddSeconds(10)
    }
  }

  if (-not $script:stopping -and -not $script:agentProcess -and (Get-Date) -ge $script:nextStartAt) {
    Start-AgentProcess
  }
})

$script:applicationContext = New-Object System.Windows.Forms.ApplicationContext
try {
  Start-AgentProcess
  $script:monitorTimer.Start()
  [System.Windows.Forms.Application]::Run($script:applicationContext)
} finally {
  $script:stopping = $true
  $script:monitorTimer.Stop()
  Stop-AgentProcess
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
