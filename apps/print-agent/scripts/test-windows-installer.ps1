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

$tempDir = Join-Path $env:TEMP ('PedeHubPrintAgentTest-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $tempDir -Force | Out-Null

try {
  $settingsPath = Join-Path $tempDir 'settings.json'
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
} finally {
  if (Test-Path -LiteralPath $tempDir) {
    Remove-Item -LiteralPath $tempDir -Recurse -Force
  }
}
