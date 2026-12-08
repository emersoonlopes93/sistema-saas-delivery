Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

function Get-AgentStateDirectory {
  param([Parameter(Mandatory = $true)][string]$InstallDirectory)
  return (Join-Path $InstallDirectory 'state')
}

function Read-AgentSettings {
  param([Parameter(Mandatory = $true)][string]$Path)

  if (-not (Test-Path -LiteralPath $Path)) {
    return $null
  }

  try {
    return Get-Content -LiteralPath $Path -Raw | ConvertFrom-Json
  } catch {
    throw "Não foi possível ler a configuração existente do agente: $($_.Exception.Message)"
  }
}

function Save-AgentSettings {
  param(
    [Parameter(Mandatory = $true)][string]$Path,
    [Parameter(Mandatory = $true)]$Settings
  )

  $directory = Split-Path -Parent $Path
  New-Item -ItemType Directory -Path $directory -Force | Out-Null
  $temporaryPath = "$Path.tmp"
  $json = ConvertTo-Json -InputObject $Settings -Depth 4
  [System.IO.File]::WriteAllText($temporaryPath, $json, [System.Text.UTF8Encoding]::new($false))
  Move-Item -LiteralPath $temporaryPath -Destination $Path -Force
}

function Show-AgentConfigDialog {
  param(
    $ExistingSettings,
    [switch]$RequireToken,
    [switch]$ShowDesktopShortcutOption
  )

  $form = New-Object System.Windows.Forms.Form
  $form.Text = 'Instalar PedeHub Print Agent'
  $form.Size = New-Object System.Drawing.Size(560, 325)
  $form.StartPosition = 'CenterScreen'
  $form.FormBorderStyle = 'FixedDialog'
  $form.MaximizeBox = $false
  $form.MinimizeBox = $false
  $icoCandidate = Join-Path $PSScriptRoot 'pedehub-printer.ico'
  if (Test-Path -LiteralPath $icoCandidate) {
    $form.Icon = New-Object System.Drawing.Icon($icoCandidate)
    $form.ShowIcon = $true
  } else {
    $form.ShowIcon = $false
  }
  $form.Font = New-Object System.Drawing.Font('Segoe UI', 9)

  $intro = New-Object System.Windows.Forms.Label
  $intro.Location = New-Object System.Drawing.Point(20, 18)
  $intro.Size = New-Object System.Drawing.Size(500, 48)
  $intro.Text = 'No painel PedeHub, crie um agente em Configurações > Impressão > Agentes Locais. Cole abaixo o token exibido uma única vez.'
  $form.Controls.Add($intro)

  $tokenLabel = New-Object System.Windows.Forms.Label
  $tokenLabel.Location = New-Object System.Drawing.Point(20, 88)
  $tokenLabel.Size = New-Object System.Drawing.Size(500, 20)
  $tokenLabel.Text = if ($ExistingSettings) { 'Novo token (deixe vazio para manter o atual)' } else { 'Token do agente' }
  $form.Controls.Add($tokenLabel)

  $tokenInput = New-Object System.Windows.Forms.TextBox
  $tokenInput.Location = New-Object System.Drawing.Point(20, 110)
  $tokenInput.Size = New-Object System.Drawing.Size(500, 25)
  $tokenInput.UseSystemPasswordChar = $true
  $form.Controls.Add($tokenInput)

  $securityNote = New-Object System.Windows.Forms.Label
  $securityNote.Location = New-Object System.Drawing.Point(20, 144)
  $securityNote.Size = New-Object System.Drawing.Size(500, 36)
  $securityNote.Text = 'A URL do serviço é gerenciada centralmente. O token fica protegido pelo Windows para esta conta; não compartilhe o token.'
  $form.Controls.Add($securityNote)

  $desktopCheck = New-Object System.Windows.Forms.CheckBox
  $desktopCheck.Location = New-Object System.Drawing.Point(20, 186)
  $desktopCheck.Size = New-Object System.Drawing.Size(340, 24)
  $desktopCheck.Text = 'Criar atalho na Área de Trabalho'
  $desktopCheck.Checked = $true
  $desktopCheck.Visible = [bool]$ShowDesktopShortcutOption
  $form.Controls.Add($desktopCheck)

  $saveButton = New-Object System.Windows.Forms.Button
  $saveButton.Location = New-Object System.Drawing.Point(320, 232)
  $saveButton.Size = New-Object System.Drawing.Size(115, 32)
  $saveButton.Text = 'Salvar e instalar'
  $saveButton.DialogResult = [System.Windows.Forms.DialogResult]::OK
  $form.Controls.Add($saveButton)

  $cancelButton = New-Object System.Windows.Forms.Button
  $cancelButton.Location = New-Object System.Drawing.Point(445, 232)
  $cancelButton.Size = New-Object System.Drawing.Size(75, 32)
  $cancelButton.Text = 'Cancelar'
  $cancelButton.DialogResult = [System.Windows.Forms.DialogResult]::Cancel
  $form.Controls.Add($cancelButton)

  $form.AcceptButton = $saveButton
  $form.CancelButton = $cancelButton

  while ($true) {
    if ($form.ShowDialog() -ne [System.Windows.Forms.DialogResult]::OK) {
      $form.Dispose()
      return $null
    }

    $token = $tokenInput.Text.Trim()

    try {
      if ($token -and ($token.Length -lt 24 -or $token.Length -gt 200 -or -not $token.StartsWith('phpa_'))) {
        throw 'O token informado não tem o formato esperado (phpa_...).'
      }
      if (-not $token -and -not ($ExistingSettings -and $ExistingSettings.protectedToken)) {
        throw 'Cole o token gerado no painel PedeHub.'
      }

      $protectedToken = if ($token) {
        ConvertTo-SecureString $token -AsPlainText -Force | ConvertFrom-SecureString
      } else {
        $ExistingSettings.protectedToken
      }

      $createDesktop = [bool]$desktopCheck.Checked
      $form.Dispose()
      return [pscustomobject]@{
        apiBaseUrl = if ($ExistingSettings) { $ExistingSettings.apiBaseUrl } else { $null }
        protectedToken = $protectedToken
        createDesktopShortcut = $createDesktop
      }
    } catch {
      [System.Windows.Forms.MessageBox]::Show(
        $_.Exception.Message,
        'Configuração inválida',
        [System.Windows.Forms.MessageBoxButtons]::OK,
        [System.Windows.Forms.MessageBoxIcon]::Warning
      ) | Out-Null
    }
  }
}

function Register-AgentTask {
  param([Parameter(Mandatory = $true)][string]$InstallDirectory)

  $userId = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
  $hostExe = Join-Path $InstallDirectory 'PedeHubPrintAgent.exe'
  if (Test-Path -LiteralPath $hostExe) {
    $action = New-ScheduledTaskAction -Execute $hostExe -Argument '--minimized' -WorkingDirectory $InstallDirectory
  } else {
    $runnerPath = Join-Path $InstallDirectory 'Run-Agent.ps1'
    $powershellPath = Join-Path $PSHOME 'powershell.exe'
    $arguments = '-NoLogo -NoProfile -STA -WindowStyle Hidden -ExecutionPolicy Bypass -File "{0}"' -f $runnerPath
    $action = New-ScheduledTaskAction -Execute $powershellPath -Argument $arguments -WorkingDirectory $InstallDirectory
  }
  $trigger = New-ScheduledTaskTrigger -AtLogOn -User $userId
  $principal = New-ScheduledTaskPrincipal -UserId $userId -LogonType Interactive -RunLevel Limited
  $settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -RestartCount 5 `
    -RestartInterval (New-TimeSpan -Minutes 1) `
    -ExecutionTimeLimit (New-TimeSpan -Seconds 0)

  Register-ScheduledTask `
    -TaskName 'PedeHubPrintAgent' `
    -Action $action `
    -Trigger $trigger `
    -Principal $principal `
    -Settings $settings `
    -Description 'Agente local de impressão PedeHub' `
    -Force | Out-Null
}

function Get-InstalledAgentProcesses {
  param([Parameter(Mandatory = $true)][string]$InstallDirectory)

  $expectedNodePath = [System.IO.Path]::GetFullPath((Join-Path $InstallDirectory 'node.exe'))
  $expectedHostPath = [System.IO.Path]::GetFullPath((Join-Path $InstallDirectory 'PedeHubPrintAgent.exe'))
  $expectedRunnerPath = [System.IO.Path]::GetFullPath((Join-Path $InstallDirectory 'Run-Agent.ps1'))
  $stateDir = Get-AgentStateDirectory -InstallDirectory $InstallDirectory
  $trackedPids = New-Object 'System.Collections.Generic.HashSet[int]'

  foreach ($pidFileName in @('worker.pid', 'tray.pid')) {
    $pidPath = Join-Path $stateDir $pidFileName
    if (Test-Path -LiteralPath $pidPath) {
      try {
        $data = Get-Content -LiteralPath $pidPath -Raw | ConvertFrom-Json
        if ($data -and $data.pid) {
          [void]$trackedPids.Add([int]$data.pid)
        }
      } catch {
        # ignore malformed pid file
      }
    }
  }

  $matched = @()
  $allProcs = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue
  foreach ($proc in $allProcs) {
    if ([int]$proc.ProcessId -eq $PID) { continue }

    $isNodeMatch = $false
    $isHostMatch = $false
    if ($proc.ExecutablePath) {
      try {
        $procExe = [System.IO.Path]::GetFullPath($proc.ExecutablePath)
        if ($procExe.Equals($expectedNodePath, [System.StringComparison]::OrdinalIgnoreCase)) {
          $isNodeMatch = $true
        } elseif ($procExe.Equals($expectedHostPath, [System.StringComparison]::OrdinalIgnoreCase)) {
          $isHostMatch = $true
        }
      } catch {
        # ignore invalid path
      }
    }

    $isTrayMatch = $false
    if ($proc.Name -match '^powershell(\.exe)?$' -and $proc.CommandLine) {
      if ($proc.CommandLine.IndexOf($expectedRunnerPath, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
        $isTrayMatch = $true
      }
    }

    if ($isNodeMatch -or $isHostMatch -or $isTrayMatch) {
      $matched += [pscustomobject]@{
        ProcessId = [int]$proc.ProcessId
        Kind = if ($isNodeMatch) { 'worker' } else { 'tray' }
        Tracked = $trackedPids.Contains([int]$proc.ProcessId)
      }
    }
  }

  return $matched
}

function Stop-InstalledAgentProcesses {
  param(
    [Parameter(Mandatory = $true)][string]$InstallDirectory,
    [int]$GracefulTimeoutSeconds = 12,
    [switch]$SkipScheduledTask
  )

  $stateDir = Get-AgentStateDirectory -InstallDirectory $InstallDirectory
  New-Item -ItemType Directory -Path $stateDir -Force | Out-Null
  $stopSignalPath = Join-Path $stateDir 'stop.signal'

  # Sinaliza encerramento gracioso para o worker Node.js antes de qualquer terminação
  [System.IO.File]::WriteAllText($stopSignalPath, (Get-Date -Format 'o'), [System.Text.UTF8Encoding]::new($false))

  $deadline = (Get-Date).AddSeconds([Math]::Max(1, $GracefulTimeoutSeconds))
  while ((Get-Date) -lt $deadline) {
    $workers = @(Get-InstalledAgentProcesses -InstallDirectory $InstallDirectory | Where-Object { $_.Kind -eq 'worker' })
    if ($workers.Count -eq 0) {
      break
    }
    Start-Sleep -Milliseconds 250
  }

  if (-not $SkipScheduledTask) {
    $existingTask = Get-ScheduledTask -TaskName 'PedeHubPrintAgent' -ErrorAction SilentlyContinue
    if ($existingTask) {
      Stop-ScheduledTask -TaskName 'PedeHubPrintAgent' -ErrorAction SilentlyContinue
    }
  }

  # Fallback forçado apenas para processos do agente que não encerraram no prazo gracioso
  $remaining = @(Get-InstalledAgentProcesses -InstallDirectory $InstallDirectory)
  foreach ($proc in $remaining) {
    Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue
  }

  # Aguarda confirmação de saída para liberar bloqueios de arquivo antes de atualizar/reiniciar
  $exitDeadline = (Get-Date).AddSeconds(5)
  $stillRunning = @()
  while ((Get-Date) -lt $exitDeadline) {
    $stillRunning = @(Get-InstalledAgentProcesses -InstallDirectory $InstallDirectory)
    if ($stillRunning.Count -eq 0) {
      break
    }
    Start-Sleep -Milliseconds 200
  }

  $stillRunning = @(Get-InstalledAgentProcesses -InstallDirectory $InstallDirectory)
  if ($stillRunning.Count -gt 0) {
    $pids = ($stillRunning | ForEach-Object { $_.ProcessId }) -join ', '
    throw "Não foi possível encerrar os processos anteriores do agente (PIDs: $pids). Feche-os manualmente e tente novamente."
  }

  Remove-Item -LiteralPath $stopSignalPath -Force -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath (Join-Path $stateDir 'worker.pid') -Force -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath (Join-Path $stateDir 'tray.pid') -Force -ErrorAction SilentlyContinue
}
