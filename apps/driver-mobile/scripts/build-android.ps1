param([ValidateSet('dev','prod')][string]$Environment='dev')
$ErrorActionPreference = 'Stop'
$mobileRoot = Split-Path $PSScriptRoot -Parent
if (!$env:JAVA_HOME -and (Test-Path 'C:/Program Files/Android/Android Studio/jbr')) {
  $env:JAVA_HOME = 'C:/Program Files/Android/Android Studio/jbr'
}
if (!$env:ANDROID_HOME) {
  $env:ANDROID_HOME = Join-Path $env:LOCALAPPDATA 'Android/Sdk'
}
if ($Environment -eq 'prod') {
  throw 'PROD exige configuracao, assinatura e autorizacao proprias.'
}
Push-Location $mobileRoot
try {
  pnpm.cmd run build
  if ($LASTEXITCODE) { throw 'Vite build failed' }
  pnpm.cmd exec cap sync android
  if ($LASTEXITCODE) { throw 'Capacitor sync failed' }
  Push-Location android
  try {
    .\gradlew.bat testDevDebugUnitTest assembleDevDebug lintDevDebug
    if ($LASTEXITCODE) { throw 'Gradle test/build/lint failed' }
  } finally {
    Pop-Location
  }
  $apk = Join-Path $mobileRoot 'android/app/build/outputs/apk/dev/debug/app-dev-debug.apk'
  Get-Item -LiteralPath $apk | Select-Object FullName, Length
  Get-FileHash -Algorithm SHA256 -LiteralPath $apk
} finally {
  Pop-Location
}
