[CmdletBinding()]
param(
  [switch]$SkipBuild,
  [switch]$OperationalOnly
)

$ErrorActionPreference = 'Stop'
$projectRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$resultsDirectory = Join-Path $projectRoot 'test-results\phase-03b'
$logFile = Join-Path $resultsDirectory 'e2e-console.log'

function Require-Command([string]$Name) {
  if (-not (Get-Command $Name -ErrorAction SilentlyContinue)) {
    throw "Pré-requisito ausente: $Name"
  }
}

function Assert-Environment {
  $environmentFile = Join-Path $projectRoot 'apps\api\.env'
  if (-not (Test-Path -LiteralPath $environmentFile)) {
    throw 'apps/api/.env não foi encontrado.'
  }

  $values = @{}
  foreach ($line in Get-Content -LiteralPath $environmentFile) {
    if ($line -match '^\s*([^#=]+?)\s*=\s*(.+?)\s*$') { $values[$matches[1].Trim()] = $matches[2].Trim().Trim('"').Trim("'") }
  }
  foreach ($name in 'SUPABASE_URL','SUPABASE_PUBLISHABLE_KEY','SUPABASE_SECRET_KEY') {
    if ([string]::IsNullOrWhiteSpace($values[$name])) { throw "Variável obrigatória ausente: $name" }
  }
  $supabaseHost = ([uri]$values.SUPABASE_URL).Host
  if ($supabaseHost -ne 'zuysaglsyixtxszmrlex.supabase.co') {
    throw 'SUPABASE_URL não aponta para o projeto de desenvolvimento autorizado.'
  }
}

function Assert-Ports-Free {
  $occupied = Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue |
    Where-Object { $_.LocalPort -in 3000,3001,3002 } |
    Select-Object LocalPort,OwningProcess
  if ($occupied) {
    $details = ($occupied | ForEach-Object { "porta $($_.LocalPort), PID $($_.OwningProcess)" }) -join '; '
    throw "Há serviços ativos que não serão encerrados automaticamente ($details). Encerre apenas os PIDs identificados e execute novamente."
  }
}

function Invoke-Logged([string[]]$Arguments) {
  $previousErrorActionPreference = $ErrorActionPreference
  try {
    $ErrorActionPreference = 'Continue'
    $commandLine = 'pnpm.cmd ' + (($Arguments | ForEach-Object { '"' + $_.Replace('"', '\"') + '"' }) -join ' ') + ' 2>&1'
    & cmd.exe /d /c $commandLine | Tee-Object -FilePath $logFile -Append | Out-Host
    return [int]$LASTEXITCODE
  }
  finally {
    $ErrorActionPreference = $previousErrorActionPreference
  }
}

Require-Command node
Require-Command pnpm.cmd
Set-Location $projectRoot
Assert-Environment
Assert-Ports-Free
New-Item -ItemType Directory -Force -Path $resultsDirectory | Out-Null

"Fase 03B E2E iniciado em $(Get-Date -Format o)" | Tee-Object -FilePath $logFile -Append
"Raiz: $projectRoot" | Tee-Object -FilePath $logFile -Append
if (-not $SkipBuild) {
  $exitCode = Invoke-Logged @('--filter','@saas/api','build')
  if ($exitCode -ne 0) { throw "Build da API falhou (exit code $exitCode)." }
  $exitCode = Invoke-Logged @('--filter','@saas/merchant-web','build')
  if ($exitCode -ne 0) { throw "Build do merchant-web falhou (exit code $exitCode)." }
  $exitCode = Invoke-Logged @('--filter','@saas/storefront','build')
  if ($exitCode -ne 0) { throw "Build do storefront falhou (exit code $exitCode)." }
}

$playwrightArguments = @('exec','playwright','test','--config','apps/storefront/playwright.config.cjs')
if ($OperationalOnly) { $playwrightArguments += 'order-operations.spec.cjs' }
$testExitCode = Invoke-Logged $playwrightArguments
"PLAYWRIGHT_EXIT_CODE=$testExitCode" | Tee-Object -FilePath $logFile -Append
exit $testExitCode
