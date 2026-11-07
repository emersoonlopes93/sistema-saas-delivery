[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location $root
$log = Join-Path $root 'test-results\phase-03b\connected-console.log'
New-Item -ItemType Directory -Force -Path (Split-Path $log) | Out-Null
& cmd.exe /d /c 'pnpm.cmd --filter @saas/api build 2>&1' | Tee-Object -FilePath $log -Append | Out-Host
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
& cmd.exe /d /c 'node apps/api/scripts/run-connected-validation.cjs 2>&1' | Tee-Object -FilePath $log -Append | Out-Host
$code = $LASTEXITCODE
"CONNECTED_EXIT_CODE=$code" | Tee-Object -FilePath $log -Append
exit $code
