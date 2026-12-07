Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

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
    [switch]$RequireToken
  )

  $form = New-Object System.Windows.Forms.Form
  $form.Text = 'Configurar agente de impressão PedeHub'
  $form.Size = New-Object System.Drawing.Size(560, 290)
  $form.StartPosition = 'CenterScreen'
  $form.FormBorderStyle = 'FixedDialog'
  $form.MaximizeBox = $false
  $form.MinimizeBox = $false
  $form.ShowIcon = $false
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
  $securityNote.Location = New-Object System.Drawing.Point(20, 148)
  $securityNote.Size = New-Object System.Drawing.Size(500, 42)
  $securityNote.Text = 'A URL do serviço é gerenciada centralmente. O token fica protegido pelo Windows para esta conta; não compartilhe o token.'
  $form.Controls.Add($securityNote)

  $saveButton = New-Object System.Windows.Forms.Button
  $saveButton.Location = New-Object System.Drawing.Point(320, 205)
  $saveButton.Size = New-Object System.Drawing.Size(115, 32)
  $saveButton.Text = 'Salvar e instalar'
  $saveButton.DialogResult = [System.Windows.Forms.DialogResult]::OK
  $form.Controls.Add($saveButton)

  $cancelButton = New-Object System.Windows.Forms.Button
  $cancelButton.Location = New-Object System.Drawing.Point(445, 205)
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

      $form.Dispose()
      return [pscustomobject]@{
        apiBaseUrl = if ($ExistingSettings) { $ExistingSettings.apiBaseUrl } else { $null }
        protectedToken = $protectedToken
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
  $runnerPath = Join-Path $InstallDirectory 'Run-Agent.ps1'
  $powershellPath = Join-Path $PSHOME 'powershell.exe'
  $arguments = '-NoLogo -NoProfile -STA -WindowStyle Hidden -ExecutionPolicy Bypass -File "{0}"' -f $runnerPath
  $action = New-ScheduledTaskAction -Execute $powershellPath -Argument $arguments -WorkingDirectory $InstallDirectory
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

function Stop-InstalledAgentProcesses {
  param([Parameter(Mandatory = $true)][string]$InstallDirectory)

  $existingTask = Get-ScheduledTask -TaskName 'PedeHubPrintAgent' -ErrorAction SilentlyContinue
  if ($existingTask) {
    Stop-ScheduledTask -TaskName 'PedeHubPrintAgent' -ErrorAction SilentlyContinue
  }

  $normalizedDir = $InstallDirectory.TrimEnd('\')
  $processes = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
    ($_.ExecutablePath -and $_.ExecutablePath.StartsWith($normalizedDir, [System.StringComparison]::OrdinalIgnoreCase)) -or
    ($_.Name -match '^powershell' -and $_.CommandLine -and $_.CommandLine.IndexOf($normalizedDir, [System.StringComparison]::OrdinalIgnoreCase) -ge 0)
  }

  foreach ($proc in $processes) {
    if ($proc.ProcessId -ne $PID) {
      Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue
    }
  }

  Start-Sleep -Milliseconds 500
}
