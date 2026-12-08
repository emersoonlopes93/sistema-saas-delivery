param(
  [string]$OutputDirectory = (Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'PedeHub-Print-Agent'),
  [switch]$KeepBuildFiles
)

$ErrorActionPreference = 'Stop'
$nodeVersion = '26.13.0'
$nodeArchiveSha256 = 'dcc60d59a0746999f99064a01c020445d54d84228c691cdbf25b49ac3b59150a'
$nodeArchiveName = "node-v$nodeVersion-win-x64.zip"
$repositoryRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..\..')).Path
$agentDirectory = Join-Path $repositoryRoot 'apps\print-agent'
$installerDirectory = Join-Path $agentDirectory 'installer'
$assetsDirectory = Join-Path $agentDirectory 'assets'
$winHostDirectory = Join-Path $agentDirectory 'win-host'
$iconPath = Join-Path $assetsDirectory 'pedehub-printer.ico'
$hostSourcePath = Join-Path $winHostDirectory 'PedeHubPrintAgent.cs'
$cscPath = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$buildDirectory = Join-Path $env:TEMP ('PedeHubPrintAgentBuild-' + [Guid]::NewGuid().ToString('N'))
$payloadDirectory = Join-Path $buildDirectory 'payload'
$nodeArchivePath = Join-Path $buildDirectory $nodeArchiveName
$nodeExtractDirectory = Join-Path $buildDirectory 'node'
$nodeSourceDirectory = Join-Path $nodeExtractDirectory "node-v$nodeVersion-win-x64"
$outputPath = Join-Path $OutputDirectory 'PedeHub-Print-Agent-Setup.exe'
$iexpressPath = Join-Path $env:WINDIR 'System32\iexpress.exe'
$buildSucceeded = $false

if (-not (Test-Path -LiteralPath $iexpressPath)) {
  throw 'O IExpress do Windows não foi encontrado; não é possível gerar o instalador EXE nesta máquina.'
}

if (-not (Test-Path -LiteralPath $cscPath)) {
  throw "Compilador .NET Framework (csc.exe) não encontrado em $cscPath."
}

if (-not (Test-Path -LiteralPath $iconPath) -or -not (Test-Path -LiteralPath $hostSourcePath)) {
  throw 'Recursos gráficos ou código-fonte do host WinForms ausentes.'
}

if (-not (Get-Command pnpm.cmd -ErrorAction SilentlyContinue)) {
  throw 'pnpm.cmd não foi encontrado. Instale as dependências de desenvolvimento antes de compilar.'
}

New-Item -ItemType Directory -Path $buildDirectory -Force | Out-Null
New-Item -ItemType Directory -Path $payloadDirectory -Force | Out-Null
New-Item -ItemType Directory -Path $OutputDirectory -Force | Out-Null

try {
  Push-Location $repositoryRoot
  try {
    & pnpm.cmd --filter @saas/print-agent run build
    if ($LASTEXITCODE -ne 0) {
      throw "Build do print-agent falhou com código $LASTEXITCODE."
    }
  } finally {
    Pop-Location
  }

  $requiredCompiledFiles = @('cli.js', 'agent.js', 'transports.js')
  foreach ($file in $requiredCompiledFiles) {
    $compiledPath = Join-Path $agentDirectory "dist\$file"
    if (-not (Test-Path -LiteralPath $compiledPath)) {
      throw "Arquivo compilado ausente: $compiledPath"
    }
    Copy-Item -LiteralPath $compiledPath -Destination (Join-Path $payloadDirectory $file)
  }

  $nodeArchiveUrl = "https://nodejs.org/dist/v$nodeVersion/$nodeArchiveName"
  Invoke-WebRequest -Uri $nodeArchiveUrl -OutFile $nodeArchivePath
  $actualHash = (Get-FileHash -LiteralPath $nodeArchivePath -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($actualHash -ne $nodeArchiveSha256) {
    throw "Hash do runtime Node.js não corresponde ao valor oficial esperado ($actualHash)."
  }

  Expand-Archive -LiteralPath $nodeArchivePath -DestinationPath $nodeExtractDirectory
  $nodeExecutable = Join-Path $nodeSourceDirectory 'node.exe'
  $nodeLicense = Join-Path $nodeSourceDirectory 'LICENSE'
  if (-not (Test-Path -LiteralPath $nodeExecutable) -or -not (Test-Path -LiteralPath $nodeLicense)) {
    throw 'O arquivo oficial do Node.js não contém node.exe ou LICENSE.'
  }
  $nodeRuntimeVersion = (& $nodeExecutable --version).Trim()
  if ($LASTEXITCODE -ne 0 -or $nodeRuntimeVersion -ne "v$nodeVersion") {
    throw "Versão inesperada do runtime Node.js: $nodeRuntimeVersion."
  }
  Copy-Item -LiteralPath $nodeExecutable -Destination (Join-Path $payloadDirectory 'node.exe')
  Copy-Item -LiteralPath $nodeLicense -Destination (Join-Path $payloadDirectory 'node-license.txt')

  $hostOutputPath = Join-Path $payloadDirectory 'PedeHubPrintAgent.exe'
  & $cscPath /nologo /target:winexe /platform:x64 /optimize+ "/win32icon:$iconPath" "/out:$hostOutputPath" `
    /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Security.dll /r:System.Web.Extensions.dll /r:System.Core.dll `
    $hostSourcePath
  if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $hostOutputPath)) {
    throw "Falha ao compilar PedeHubPrintAgent.exe (código $LASTEXITCODE)."
  }
  Copy-Item -LiteralPath $iconPath -Destination (Join-Path $payloadDirectory 'pedehub-printer.ico')

  foreach ($file in @('AgentConfig.ps1', 'Install-Agent.ps1', 'Configure-Agent.ps1', 'Run-Agent.ps1', 'Uninstall-Agent.ps1')) {
    $sourcePath = Join-Path $installerDirectory $file
    $destinationPath = Join-Path $payloadDirectory $file
    $scriptContent = [System.IO.File]::ReadAllText($sourcePath)
    [System.IO.File]::WriteAllText($destinationPath, $scriptContent, [System.Text.UTF8Encoding]::new($true))
  }

  $launcher = @'
@echo off
powershell.exe -NoLogo -NoProfile -STA -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0Install-Agent.ps1"
exit /b %errorlevel%
'@
  [System.IO.File]::WriteAllText((Join-Path $payloadDirectory 'install.cmd'), $launcher, [System.Text.Encoding]::ASCII)

  New-Item -ItemType Directory -Path $OutputDirectory -Force | Out-Null
  $sedPath = Join-Path $buildDirectory 'PedeHub-Print-Agent.sed'
  $payloadFiles = @(
    'install.cmd',
    'Install-Agent.ps1',
    'AgentConfig.ps1',
    'Configure-Agent.ps1',
    'Run-Agent.ps1',
    'Uninstall-Agent.ps1',
    'PedeHubPrintAgent.exe',
    'pedehub-printer.ico',
    'node.exe',
    'node-license.txt',
    'cli.js',
    'agent.js',
    'transports.js'
  )

  $sedLines = @(
    '[Version]',
    'Class=IEXPRESS',
    'SEDVersion=3',
    '',
    '[Strings]',
    'FriendlyName=PedeHub Print Agent Setup',
    'FinishMessage=',
    'AppLaunched=cmd.exe /c install.cmd',
    'PostInstallCmd=<none>',
    'AdminQuietInstCmd=',
    'UserQuietInstCmd=',
    ('TargetName=' + $outputPath),
    'FILE0="install.cmd"'
  )

  for ($index = 1; $index -lt $payloadFiles.Count; $index++) {
    $sedLines += ('FILE{0}="{1}"' -f $index, $payloadFiles[$index])
  }

  $sedLines += @(
    '',
    '[Options]',
    'PackagePurpose=InstallApp',
    'ShowInstallProgramWindow=0',
    'HideExtractAnimation=0',
    'UseLongFileName=1',
    'InsideCompressed=1',
    'CAB_FixedSize=0',
    'CAB_ResvCodeSigning=0',
    'RebootMode=N',
    'InstallPrompt=',
    'DisplayLicense=',
    'FinishMessage=%FinishMessage%',
    'TargetName=%TargetName%',
    'FriendlyName=%FriendlyName%',
    'AppLaunched=%AppLaunched%',
    'PostInstallCmd=%PostInstallCmd%',
    'AdminQuietInstCmd=%AdminQuietInstCmd%',
    'UserQuietInstCmd=%UserQuietInstCmd%',
    'SourceFiles=SourceFiles',
    '',
    '[SourceFiles]',
    ('SourceFiles0=' + $payloadDirectory),
    '',
    '[SourceFiles0]'
  )

  for ($index = 0; $index -lt $payloadFiles.Count; $index++) {
    $sedLines += ('%FILE{0}%=' -f $index)
  }

  [System.IO.File]::WriteAllLines($sedPath, $sedLines, [System.Text.Encoding]::ASCII)
  foreach ($extension in @('DDF', 'CAB', 'INF', 'RPT')) {
    $generatedFile = Join-Path $OutputDirectory ("~PedeHub-Print-Agent-Setup.$extension")
    if (Test-Path -LiteralPath $generatedFile) {
      Remove-Item -LiteralPath $generatedFile -Force
    }
  }

  if (Test-Path -LiteralPath $outputPath) {
    Remove-Item -LiteralPath $outputPath -Force
  }

  Push-Location $buildDirectory
  try {
    & $iexpressPath /N /Q /M $sedPath
    $iexpressExitCode = $LASTEXITCODE
  } finally {
    Pop-Location
  }
  $deadline = [DateTime]::UtcNow.AddMinutes(10)
  $previousLength = -1
  $stableLengthChecks = 0
  while ([DateTime]::UtcNow -lt $deadline) {
    if (Test-Path -LiteralPath $outputPath) {
      $currentLength = (Get-Item -LiteralPath $outputPath).Length
      if ($currentLength -gt 0 -and $currentLength -eq $previousLength) {
        $stableLengthChecks += 1
      } else {
        $previousLength = $currentLength
        $stableLengthChecks = 0
      }

      if ($stableLengthChecks -ge 2) {
        break
      }
    }

    Start-Sleep -Seconds 3
  }

  if ($iexpressExitCode -ne 0 -or -not (Test-Path -LiteralPath $outputPath) -or $stableLengthChecks -lt 2) {
    if ($KeepBuildFiles) {
      Write-Output "Arquivos temporários preservados em: $buildDirectory"
    }
    throw "O IExpress não gerou o instalador em $outputPath (código $iexpressExitCode)."
  }

  $signature = [System.IO.File]::ReadAllBytes($outputPath)
  if ($signature.Length -lt 2 -or $signature[0] -ne 0x4D -or $signature[1] -ne 0x5A) {
    throw 'O arquivo gerado não possui assinatura de executável Windows válida.'
  }

  foreach ($extension in @('DDF', 'CAB', 'INF', 'RPT')) {
    $generatedFile = Join-Path $OutputDirectory ("~PedeHub-Print-Agent-Setup.$extension")
    if (Test-Path -LiteralPath $generatedFile) {
      Remove-Item -LiteralPath $generatedFile -Force
    }
  }

  $readme = @"
PedeHub Print Agent

INSTALADOR: PedeHub-Print-Agent-Setup.exe
APLICATIVO INSTALADO: %LOCALAPPDATA%\PedeHub\PrintAgent\PedeHubPrintAgent.exe
VERSÃO: 0.1.0
SUPORTE: Windows 10/11 x64

Antes de executar:
1. Instale e teste a impressora no Windows.
2. No PedeHub, abra Configurações > Impressão > Agentes Locais e crie um agente para a unidade.
3. Execute o instalador e cole o token exibido uma única vez.

O aplicativo fica nesta conta do Windows, inicia automaticamente na bandeja do Windows sem abrir janelas de terminal e cria atalhos no Menu Iniciar (e opcionalmente na Área de Trabalho). O runtime Node.js v$nodeVersion está incluído; não é necessário instalar Node, .NET ou pnpm.
Indicador visual na bandeja:
- Verde: conectado à API PedeHub.
- Amarelo: reconectando.
- Vermelho: sem conexão ou pareamento inválido.
- Cinza: iniciando ou encerrando.

O tenant informa apenas o token. A URL é configurada centralmente no Platform Admin e atualizada pelo bootstrap estável. Para atualizar, execute uma nova versão do instalador; o pareamento e as configurações são preservados.

Segurança:
- O token é protegido pelo Windows (DPAPI) para a conta que instalou o agente.
- Não compartilhe o token nem uma cópia configurada do computador.
- Este instalador não está assinado digitalmente e pode mostrar o aviso de editor desconhecido do Windows.
- O runtime Node.js incluído é a versão v$nodeVersion. Consulte node-license.txt para a licença.
"@
  [System.IO.File]::WriteAllText(
    (Join-Path $OutputDirectory 'LEIA-ME.txt'),
    $readme,
    [System.Text.UTF8Encoding]::new($true)
  )

  $installerInfo = Get-Item -LiteralPath $outputPath
  $buildSucceeded = $true
  Write-Output "Instalador criado: $outputPath"
  Write-Output "Tamanho: $([Math]::Round($installerInfo.Length / 1MB, 2)) MB"
  Write-Output "SHA-256: $((Get-FileHash -LiteralPath $outputPath -Algorithm SHA256).Hash)"
} finally {
  if (-not $KeepBuildFiles) {
    if (Test-Path -LiteralPath $buildDirectory) {
      Remove-Item -LiteralPath $buildDirectory -Recurse -Force
    }

    foreach ($extension in @('DDF', 'CAB', 'INF', 'RPT')) {
      $generatedFile = Join-Path $OutputDirectory ("~PedeHub-Print-Agent-Setup.$extension")
      if (Test-Path -LiteralPath $generatedFile) {
        Remove-Item -LiteralPath $generatedFile -Force
      }
    }

    if (-not $buildSucceeded -and (Test-Path -LiteralPath $outputPath)) {
      Remove-Item -LiteralPath $outputPath -Force
    }
  }
}
