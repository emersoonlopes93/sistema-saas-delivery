param(
  [ValidateSet('all', 'driver', 'merchant')]
  [string]$Target = 'all',
  [ValidateSet('dev', 'prod')]
  [string]$Environment = 'dev',
  [switch]$SkipContracts
)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path $PSScriptRoot -Parent
$artifactsRoot = 'C:\Projetos\PedeHub-Artefatos\Android\Builds'

if (-not $env:JAVA_HOME -and (Test-Path 'C:\Program Files\Android\Android Studio\jbr')) {
  $env:JAVA_HOME = 'C:\Program Files\Android\Android Studio\jbr'
}
if ($env:JAVA_HOME -and ($env:Path -notlike "*$env:JAVA_HOME\bin*")) {
  $env:Path = "$env:JAVA_HOME\bin;$env:Path"
}
if (-not $env:ANDROID_HOME) {
  $env:ANDROID_HOME = Join-Path $env:LOCALAPPDATA 'Android\Sdk'
}

if (-not (Test-Path $env:ANDROID_HOME)) {
  throw "Android SDK nao encontrado em: $env:ANDROID_HOME"
}

Push-Location $repoRoot
try {
  if (-not $SkipContracts) {
    Write-Host '==> Compilando pacotes compartilhados (packages/*)...' -ForegroundColor Cyan
    pnpm.cmd --filter "./packages/*" run build
    if ($LASTEXITCODE -ne 0) { throw 'Falha ao compilar pacotes compartilhados.' }
  }

  $timestamp = Get-Date -Format 'yyyyMMdd-HHmm'
  New-Item -ItemType Directory -Force -Path $artifactsRoot | Out-Null
  $results = @()

  $apps = @()
  if ($Target -eq 'all' -or $Target -eq 'driver') {
    $apps += @{
      Name = 'PedeHub Entregador'
      Dir = 'apps\driver-mobile'
      Prefix = 'pedehub-entregador'
    }
  }
  if ($Target -eq 'all' -or $Target -eq 'merchant') {
    $apps += @{
      Name = 'PedeHub Gestor'
      Dir = 'apps\merchant-mobile'
      Prefix = 'pedehub-gestor'
    }
  }

  foreach ($app in $apps) {
    Write-Host "`n==> Gerando APK ($Environment): $($app.Name)..." -ForegroundColor Yellow
    $scriptPath = Join-Path $repoRoot "$($app.Dir)\scripts\build-android.ps1"
    powershell -NoProfile -ExecutionPolicy Bypass -File $scriptPath -Environment $Environment
    if ($LASTEXITCODE -ne 0) { throw "Falha ao gerar APK de $($app.Name)." }

    $apkVariant = if ($Environment -eq 'dev') { 'dev\debug\app-dev-debug.apk' } else { 'prod\release\app-prod-release.apk' }
    $apkSrc = Join-Path $repoRoot "$($app.Dir)\android\app\build\outputs\apk\$apkVariant"
    if (-not (Test-Path $apkSrc)) { throw "APK nao encontrado em $apkSrc" }

    $apkDst = Join-Path $artifactsRoot "$($app.Prefix)-$Environment-$timestamp.apk"
    Copy-Item -LiteralPath $apkSrc -Destination $apkDst -Force

    $info = Get-Item -LiteralPath $apkDst
    $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $apkDst).Hash
    $results += [PSCustomObject]@{
      App = $app.Name
      Arquivo = $apkDst
      Bytes = $info.Length
      SHA256 = $hash
    }
  }

  Write-Host "`n==================== APKs GERADOS ====================" -ForegroundColor Green
  $results | Format-Table -AutoSize
  Write-Host "Pasta de artefatos: $artifactsRoot" -ForegroundColor Green
} finally {
  Pop-Location
}
