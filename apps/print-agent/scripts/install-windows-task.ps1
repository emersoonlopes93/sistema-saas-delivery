<#
.SYNOPSIS
  Registra o Agente Local de Impressao PedeHub como tarefa agendada no Windows.
#>
param(
  [string]$TaskName = "PedeHubPrintAgent",
  [string]$AgentDir = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path,
  [string]$EnvFile = (Join-Path (Resolve-Path (Join-Path $PSScriptRoot "..")).Path ".env")
)

$ErrorActionPreference = "Stop"

if (-not (Test-Path $EnvFile)) {
  throw "Arquivo .env nao encontrado em $EnvFile. Copie .env.example e configure PRINT_AGENT_API_URL e PRINT_AGENT_TOKEN."
}

$nodePath = (Get-Command node -ErrorAction Stop).Source
$entryFile = Join-Path $AgentDir "dist\cli.js"
if (-not (Test-Path $entryFile)) {
  throw "Build do agente nao encontrado em $entryFile. Execute 'pnpm --filter @saas/print-agent run build' primeiro."
}

$wrapperPath = Join-Path $AgentDir "run-agent.cmd"
@"
@echo off
cd /d "$AgentDir"
for /f "usebackq tokens=1,* delims==" %%A in ("%~dp0.env") do (
  if not "%%A"=="" if not "%%A:~0,1%"=="#" set "%%A=%%B"
)
"$nodePath" "$entryFile"
"@ | Set-Content -Path $wrapperPath -Encoding ASCII

$action = New-ScheduledTaskAction -Execute "cmd.exe" -Argument "/c `"$wrapperPath`"" -WorkingDirectory $AgentDir
$trigger = New-ScheduledTaskTrigger -AtLogOn
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 5 -RestartInterval (New-TimeSpan -Minutes 1)

Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Description "Agente local de impressao termica ESC/POS PedeHub" -Force | Out-Null
Write-Host "Tarefa agendada '$TaskName' registrada com sucesso. Execute Start-ScheduledTask -TaskName '$TaskName' para iniciar."
