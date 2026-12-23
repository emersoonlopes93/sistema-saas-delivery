param(
  [ValidateSet('debug', 'release')]
  [string]$BuildType = 'debug'
)

$ErrorActionPreference = 'Stop'
$mobileRoot = Split-Path $PSScriptRoot -Parent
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

$prodVars = @{}
foreach ($envFile in @('.env', '.env.local', '.env.production', '.env.production.local')) {
  $envPath = Join-Path $mobileRoot $envFile
  if (Test-Path $envPath) {
    foreach ($line in Get-Content -LiteralPath $envPath) {
      $trimmed = $line.Trim()
      if (-not $trimmed -or $trimmed.StartsWith('#')) { continue }
      $parts = $trimmed -split '=', 2
      if ($parts.Count -eq 2) {
        $prodVars[$parts[0].Trim()] = $parts[1].Trim().Trim('"').Trim("'")
      }
    }
  }
}

function Get-ProdVar([string]$name) {
  $fromEnv = [Environment]::GetEnvironmentVariable($name)
  if ($fromEnv) { return $fromEnv }
  if ($prodVars.ContainsKey($name)) { return $prodVars[$name] }
  return ''
}

$required = @('VITE_API_URL', 'VITE_SUPABASE_URL', 'VITE_SUPABASE_PUBLISHABLE_KEY', 'VITE_MERCHANT_WEB_URL')
foreach ($varName in $required) {
  $val = Get-ProdVar $varName
  if (-not $val) {
    throw "Variavel obrigatoria ausente para PROD: $varName (defina em apps/merchant-mobile/.env.production ou na sessao)."
  }
  if ($varName -ne 'VITE_SUPABASE_PUBLISHABLE_KEY') {
    if (-not $val.StartsWith('https://')) {
      throw "$varName precisa usar HTTPS em producao."
    }
    if ($val -match 'api2\.kigula\.dpdns\.org|supabase-dev\.kigula\.dpdns\.org|localhost|127\.0\.0\.1') {
      throw "$varName aponta para endpoint DEV/local ($val). Abortado por seguranca."
    }
  }
}

$env:VITE_APP_ENV = 'production'

Push-Location $mobileRoot
try {
  Write-Host '==> Compilando bundle web (Vite production)...' -ForegroundColor Cyan
  pnpm.cmd run build
  if ($LASTEXITCODE -ne 0) { throw 'Vite build failed' }

  Write-Host '==> Sincronizando Capacitor Android...' -ForegroundColor Cyan
  pnpm.cmd exec cap sync android
  if ($LASTEXITCODE -ne 0) { throw 'Capacitor sync failed' }

  $gradleTasks = if ($BuildType -eq 'release') {
    @('assembleProdRelease', 'lintProdRelease')
  } else {
    @('assembleProdDebug', 'lintProdDebug')
  }

  Write-Host "==> Executando Gradle ($($gradleTasks -join ' '))..." -ForegroundColor Yellow
  Push-Location android
  try {
    & .\gradlew.bat @gradleTasks
    if ($LASTEXITCODE -ne 0) { throw 'Gradle build/lint failed' }
  } finally {
    Pop-Location
  }

  $apkRel = if ($BuildType -eq 'release') {
    'android\app\build\outputs\apk\prod\release\app-prod-release.apk'
  } else {
    'android\app\build\outputs\apk\prod\debug\app-prod-debug.apk'
  }
  $apkSrc = Join-Path $mobileRoot $apkRel
  if (-not (Test-Path $apkSrc)) {
    throw "APK nao encontrado em: $apkSrc (para release, verifique se signingConfigs esta configurado no build.gradle)."
  }

  $timestamp = Get-Date -Format 'yyyyMMdd-HHmm'
  New-Item -ItemType Directory -Force -Path $artifactsRoot | Out-Null
  $apkDst = Join-Path $artifactsRoot "pedehub-gestor-prod-$BuildType-$timestamp.apk"
  Copy-Item -LiteralPath $apkSrc -Destination $apkDst -Force

  $info = Get-Item -LiteralPath $apkDst
  $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $apkDst).Hash
  Write-Host "`n[OK] APK PROD ($BuildType) gerado:" -ForegroundColor Green
  Write-Host "Arquivo: $($info.FullName)"
  Write-Host "Bytes:   $($info.Length)"
  Write-Host "SHA256:  $hash"
} finally {
  Pop-Location
}
