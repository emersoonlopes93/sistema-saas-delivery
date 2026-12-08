$ErrorActionPreference = 'Stop'

$repositoryRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..\..')).Path
$agentDirectory = Join-Path $repositoryRoot 'apps\print-agent'
$installerDirectory = Join-Path $agentDirectory 'installer'
$scriptsDirectory = Join-Path $agentDirectory 'scripts'

$psFiles = @()
$psFiles += Get-ChildItem -Path $installerDirectory -Filter '*.ps1'
$psFiles += Get-ChildItem -Path $scriptsDirectory -Filter '*.ps1'

if ($psFiles.Count -lt 6) {
  throw "Esperado ao menos 6 scripts PowerShell do Print Agent, encontrado $($psFiles.Count)."
}

foreach ($file in $psFiles) {
  $tokens = $null
  $errors = $null
  [void][System.Management.Automation.Language.Parser]::ParseFile($file.FullName, [ref]$tokens, [ref]$errors)
  if ($errors -and $errors.Count -gt 0) {
    $messages = ($errors | ForEach-Object { "$($_.Extent.StartLineNumber): $($_.Message)" }) -join '; '
    throw "Erro de sintaxe PowerShell em $($file.Name): $messages"
  }
}
Write-Output ("Sintaxe PowerShell validada para {0} arquivo(s)." -f $psFiles.Count)

. (Join-Path $installerDirectory 'AgentConfig.ps1')

$tempRoot = Join-Path $env:TEMP ('PedeHub Print Agent Test ' + [Guid]::NewGuid().ToString('N'))
$installDir = Join-Path $tempRoot 'Install With Spaces'
$stateDir = Get-AgentStateDirectory -InstallDirectory $installDir
New-Item -ItemType Directory -Path $stateDir -Force | Out-Null

$unrelatedProc = $null
try {
  # 1. Persistência isolada e DPAPI
  $settingsPath = Join-Path $installDir 'settings.json'
  if ($null -ne (Read-AgentSettings -Path $settingsPath)) {
    throw 'Read-AgentSettings deve retornar null quando o arquivo ainda não existe.'
  }

  $sampleToken = 'phpa_test_token_12345678901234567890'
  $protected = ConvertTo-SecureString $sampleToken -AsPlainText -Force | ConvertFrom-SecureString
  $initial = [pscustomobject]@{
    apiBaseUrl = 'https://api2.kigula.dpdns.org'
    protectedToken = $protected
  }
  Save-AgentSettings -Path $settingsPath -Settings $initial
  $loaded = Read-AgentSettings -Path $settingsPath

  if (-not $loaded -or $loaded.apiBaseUrl -ne 'https://api2.kigula.dpdns.org') {
    throw 'Falha ao persistir/recarregar apiBaseUrl em settings.json.'
  }

  $ptr = [IntPtr]::Zero
  try {
    $sec = ConvertTo-SecureString $loaded.protectedToken
    $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
    $decrypted = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)
    if ($decrypted -ne $sampleToken) {
      throw 'Token descriptografado via DPAPI não corresponde ao original.'
    }
  } finally {
    if ($ptr -ne [IntPtr]::Zero) {
      [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr)
    }
  }
  Write-Output 'Persistência isolada e DPAPI validados com sucesso.'

  # 2. Ciclo de vida isolado em Windows (encerramento gracioso, fallback forçado e proteção de processos externos)
  $nodeCmd = Get-Command node.exe -ErrorAction SilentlyContinue
  if (-not $nodeCmd) {
    throw 'node.exe não encontrado no PATH para testar ciclo de vida isolado.'
  }
  $copiedNode = Join-Path $installDir 'node.exe'
  Copy-Item -LiteralPath $nodeCmd.Source -Destination $copiedNode -Force

  $gracefulScript = Join-Path $tempRoot 'graceful-worker.js'
  [System.IO.File]::WriteAllText($gracefulScript, @'
const fs = require('fs');
const path = require('path');
const stateDir = process.argv[2];
const stopFile = path.join(stateDir, 'stop.signal');
const pidFile = path.join(stateDir, 'worker.pid');
const doneFile = path.join(stateDir, 'graceful-done.txt');
fs.writeFileSync(pidFile, JSON.stringify({ pid: process.pid }));
const timer = setInterval(() => {
  if (fs.existsSync(stopFile)) {
    clearInterval(timer);
    setTimeout(() => {
      fs.writeFileSync(doneFile, 'ok');
      try { fs.rmSync(pidFile, { force: true }); } catch {}
      process.exit(0);
    }, 350);
  }
}, 50);
'@, [System.Text.UTF8Encoding]::new($false))

  $keepAliveScript = Join-Path $tempRoot 'keepalive.js'
  [System.IO.File]::WriteAllText($keepAliveScript, 'setInterval(() => {}, 1000);', [System.Text.UTF8Encoding]::new($false))

  # Processo externo não relacionado ao agente (não deve ser encerrado)
  $unrelatedProc = Start-Process -FilePath $nodeCmd.Source -ArgumentList @("`"$keepAliveScript`"") -WindowStyle Hidden -PassThru
  Start-Sleep -Milliseconds 200
  $unrelatedProc.Refresh()
  if ($unrelatedProc.HasExited) {
    throw 'Processo externo de teste não permaneceu em execução antes do teste.'
  }

  # Teste A: encerramento gracioso via stop.signal
  $gracefulProc = Start-Process -FilePath $copiedNode -ArgumentList @("`"$gracefulScript`"", "`"$stateDir`"") -WindowStyle Hidden -PassThru
  Start-Sleep -Milliseconds 300
  $detected = @(Get-InstalledAgentProcesses -InstallDirectory $installDir)
  if ($detected.Count -ne 1 -or $detected[0].ProcessId -ne $gracefulProc.Id) {
    throw "Get-InstalledAgentProcesses deveria detectar apenas o worker isolado ($($gracefulProc.Id)), detectou $($detected.Count)."
  }

  Stop-InstalledAgentProcesses -InstallDirectory $installDir -GracefulTimeoutSeconds 5 -SkipScheduledTask
  $gracefulProc.Refresh()
  if (-not $gracefulProc.HasExited) {
    throw 'Worker gracioso não encerrou dentro do prazo.'
  }
  if (-not (Test-Path -LiteralPath (Join-Path $stateDir 'graceful-done.txt'))) {
    throw 'Worker não concluiu o ciclo de encerramento gracioso antes de sair.'
  }

  # Teste B: fallback forçado quando worker ignora stop.signal
  $stubbornProc = Start-Process -FilePath $copiedNode -ArgumentList @("`"$keepAliveScript`"") -WindowStyle Hidden -PassThru
  Start-Sleep -Milliseconds 250
  $stubbornProc.Refresh()
  if ($stubbornProc.HasExited) {
    throw 'Worker travado de teste encerrou antes do Stop-InstalledAgentProcesses.'
  }
  Stop-InstalledAgentProcesses -InstallDirectory $installDir -GracefulTimeoutSeconds 1 -SkipScheduledTask
  $stubbornProc.Refresh()
  if (-not $stubbornProc.HasExited) {
    throw 'Fallback forçado não encerrou o worker travado após o timeout.'
  }

  # Teste C: falha recuperável quando processo não encerra nem após fallback
  $persistentProc = Start-Process -FilePath $copiedNode -ArgumentList @("`"$keepAliveScript`"") -WindowStyle Hidden -PassThru
  Start-Sleep -Milliseconds 250
  $threwExpectedError = $false
  try {
    function Stop-Process {
      param($Id, [switch]$Force, $ErrorAction)
    }
    try {
      Stop-InstalledAgentProcesses -InstallDirectory $installDir -GracefulTimeoutSeconds 1 -SkipScheduledTask
    } catch {
      if ($_.Exception.Message -match 'Não foi possível encerrar os processos anteriores do agente') {
        $threwExpectedError = $true
      } else {
        throw
      }
    } finally {
      Remove-Item Function:\Stop-Process -ErrorAction SilentlyContinue
    }
  } finally {
    $persistentProc.Refresh()
    if (-not $persistentProc.HasExited) {
      Microsoft.PowerShell.Management\Stop-Process -Id $persistentProc.Id -Force -ErrorAction SilentlyContinue
    }
    $persistentProc.Dispose()
  }
  if (-not $threwExpectedError) {
    throw 'Stop-InstalledAgentProcesses deveria lançar erro recuperável quando o processo permanece ativo após o fallback.'
  }

  # Verifica que o processo externo e settings.json foram preservados intactos
  $unrelatedProc.Refresh()
  if ($unrelatedProc.HasExited) {
    throw 'Stop-InstalledAgentProcesses encerrou um processo node.exe externo não relacionado!'
  }
  if (-not (Test-Path -LiteralPath $settingsPath)) {
    throw 'settings.json deveria ser preservado após o ciclo de vida.'
  }

  # 3. Compilação do host gráfico PedeHubPrintAgent.exe (subsystem GUI = 2, sem janela de terminal) e instância única
  $cscPath = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
  $icoPath = Join-Path $agentDirectory 'assets\pedehub-printer.ico'
  $hostSrc = Join-Path $agentDirectory 'win-host\PedeHubPrintAgent.cs'
  $hostExe = Join-Path $installDir 'PedeHubPrintAgent.exe'
  & $cscPath /nologo /target:winexe /platform:x64 /optimize+ "/win32icon:$icoPath" "/out:$hostExe" `
    /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Security.dll /r:System.Web.Extensions.dll /r:System.Core.dll `
    $hostSrc
  if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $hostExe)) {
    throw "Falha ao compilar PedeHubPrintAgent.exe no teste."
  }

  # Verifica PE Subsystem == 2 (IMAGE_SUBSYSTEM_WINDOWS_GUI)
  $peBytes = [System.IO.File]::ReadAllBytes($hostExe)
  $peOffset = [BitConverter]::ToInt32($peBytes, 0x3C)
  $subsystem = [BitConverter]::ToUInt16($peBytes, $peOffset + 0x5C)
  if ($subsystem -ne 2) {
    throw "PedeHubPrintAgent.exe deveria usar subsystem GUI (2), encontrado $subsystem."
  }

  # 4. Avaliação de estado operacional verdadeiro (AgentUiStateEvaluator)
  $hostAsm = [System.Reflection.Assembly]::LoadFrom($hostExe)
  $evalType = $hostAsm.GetType('PedeHubPrintAgentHost.AgentUiStateEvaluator', $true)
  $statusType = $hostAsm.GetType('PedeHubPrintAgentHost.AgentStatusData', $true)
  $nowUtc = [DateTimeOffset]::UtcNow
  $startedUtc = $nowUtc.AddSeconds(-10)

  $staleConnected = [Activator]::CreateInstance($statusType)
  $staleConnected.stateCode = 'connected'
  $staleConnected.status = 'Conectado'
  $staleConnected.updatedAt = $nowUtc.AddSeconds(-5).ToString('o')

  # 4a. Worker inativo nunca pode ser exibido como Conectado (Verde)
  $evalDead = $evalType.GetMethod('Evaluate').Invoke($null, @($true, $false, $startedUtc, $null, $false, $staleConnected, $nowUtc))
  if ($evalDead.ToneName -eq 'Green' -or $evalDead.Code -eq 'connected') {
    throw "Worker inativo não pode retornar estado Conectado/Green (retornou $($evalDead.Code)/$($evalDead.ToneName))."
  }

  # 4b. Estado persistido de execução anterior (updatedAt < workerStartedAtUtc) não reutiliza Verde
  $previousRun = [Activator]::CreateInstance($statusType)
  $previousRun.stateCode = 'connected'
  $previousRun.status = 'Conectado'
  $previousRun.updatedAt = $startedUtc.AddSeconds(-30).ToString('o')
  $evalPrev = $evalType.GetMethod('Evaluate').Invoke($null, @($true, $true, $startedUtc, $null, $false, $previousRun, $nowUtc))
  if ($evalPrev.ToneName -ne 'Gray' -or $evalPrev.Code -ne 'starting') {
    throw "Estado de execução anterior deveria retornar starting/Gray, retornou $($evalPrev.Code)/$($evalPrev.ToneName)."
  }

  # 4c. Estado obsoleto (> 45s) degrada para Reconectando (Amarelo)
  $oldStatus = [Activator]::CreateInstance($statusType)
  $oldStatus.stateCode = 'connected'
  $oldStatus.status = 'Conectado'
  $oldStatus.updatedAt = $nowUtc.AddSeconds(-60).ToString('o')
  $evalObsolete = $evalType.GetMethod('Evaluate').Invoke($null, @($true, $true, $nowUtc.AddMinutes(-5), $null, $false, $oldStatus, $nowUtc))
  if ($evalObsolete.ToneName -ne 'Yellow' -or $evalObsolete.Code -ne 'reconnecting') {
    throw "Estado obsoleto deveria degradar para reconnecting/Yellow, retornou $($evalObsolete.Code)/$($evalObsolete.ToneName)."
  }

  # 4d. Erro de inicialização não é sobrescrito por estado antigo
  $evalErr = $evalType.GetMethod('Evaluate').Invoke($null, @($true, $false, $startedUtc, 'Falha ao iniciar worker', $false, $staleConnected, $nowUtc))
  if ($evalErr.ToneName -ne 'Red' -or $evalErr.Detail -ne 'Falha ao iniciar worker') {
    throw "Erro de inicialização deveria retornar Red com mensagem preservada."
  }

  # 4e. Worker ativo com confirmação recente da execução atual retorna Conectado (Verde)
  $evalLive = $evalType.GetMethod('Evaluate').Invoke($null, @($true, $true, $startedUtc, $null, $false, $staleConnected, $nowUtc))
  if ($evalLive.ToneName -ne 'Green' -or $evalLive.Code -ne 'connected') {
    throw "Worker ativo com status recente deveria retornar connected/Green, retornou $($evalLive.Code)/$($evalLive.ToneName)."
  }
  Write-Output 'Avaliação de estados operacionais verdadeiros (incluindo execução anterior e obsoleto) validada.'

  Copy-Item -LiteralPath $icoPath -Destination (Join-Path $installDir 'pedehub-printer.ico') -Force
  foreach ($f in @('cli.js', 'agent.js', 'transports.js')) {
    $distFile = Join-Path $agentDirectory "dist\$f"
    if (Test-Path -LiteralPath $distFile) {
      Copy-Item -LiteralPath $distFile -Destination (Join-Path $installDir $f) -Force
    }
  }

  $host1 = Start-Process -FilePath $hostExe -ArgumentList '--minimized' -WorkingDirectory $installDir -PassThru
  Start-Sleep -Milliseconds 1200
  $host2 = Start-Process -FilePath $hostExe -ArgumentList '--minimized' -WorkingDirectory $installDir -PassThru
  $null = $host2.WaitForExit(4000)
  $host2.Refresh()
  if (-not $host2.HasExited) {
    throw 'Segunda instância de PedeHubPrintAgent.exe deveria ativar a primeira e encerrar imediatamente.'
  }

  $hostsRunning = @(Get-InstalledAgentProcesses -InstallDirectory $installDir | Where-Object { $_.Kind -eq 'tray' })
  if ($hostsRunning.Count -ne 1) {
    throw "Esperado exatamente 1 processo host gráfico em execução, encontrado $($hostsRunning.Count)."
  }

  Stop-InstalledAgentProcesses -InstallDirectory $installDir -GracefulTimeoutSeconds 5 -SkipScheduledTask
  $afterStop = @(Get-InstalledAgentProcesses -InstallDirectory $installDir)
  if ($afterStop.Count -ne 0) {
    throw "Esperado 0 processos do agente após encerramento, encontrado $($afterStop.Count)."
  }

  Write-Output 'Ciclo de vida Windows isolado (gracioso, fallback forçado, host GUI, instância única e preservação) validado com sucesso.'
} finally {
  if ($unrelatedProc) {
    try {
      $unrelatedProc.Refresh()
      if (-not $unrelatedProc.HasExited) {
        Stop-Process -Id $unrelatedProc.Id -Force -ErrorAction SilentlyContinue
      }
      $unrelatedProc.Dispose()
    } catch {}
  }
  if (Test-Path -LiteralPath $tempRoot) {
    Remove-Item -LiteralPath $tempRoot -Recurse -Force -ErrorAction SilentlyContinue
  }
}
