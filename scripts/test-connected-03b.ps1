[CmdletBinding()]
param([string]$Project, [string]$ConfirmWrite)
$ErrorActionPreference = 'Stop'
if ($Project -ne 'zuysaglsyixtxszmrlex' -or $ConfirmWrite -ne 'zuysaglsyixtxszmrlex') { throw 'Confirme explicitamente o DEV com -Project e -ConfirmWrite iguais ao project ID autorizado.' }
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location $root
$log = Join-Path $root 'test-results\phase-03b\connected-console.log'
$occupied = Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $_.LocalPort -eq 3001 } | Select-Object -ExpandProperty OwningProcess
if ($occupied) { throw "A porta 3001 já está ocupada pelo(s) PID(s) $($occupied -join ', '). Encerre somente os processos identificados antes da regressão conectada." }
New-Item -ItemType Directory -Force -Path (Split-Path $log) | Out-Null
& cmd.exe /d /c 'pnpm.cmd --filter @saas/api build 2>&1' | Tee-Object -FilePath $log -Append | Out-Host
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
& cmd.exe /d /c 'node apps/api/scripts/run-connected-validation.cjs --project zuysaglsyixtxszmrlex --confirm-write=zuysaglsyixtxszmrlex --cleanup-fixtures 2>&1' | Tee-Object -FilePath $log -Append | Out-Host
$code = $LASTEXITCODE
"CONNECTED_EXIT_CODE=$code" | Tee-Object -FilePath $log -Append
exit $code
