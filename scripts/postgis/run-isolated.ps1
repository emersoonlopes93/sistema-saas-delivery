param([switch]$RetainContainer)

$ErrorActionPreference = 'Stop'
$env:COMPOSE_DISABLE_ENV_FILE = '1'
$composeFile = Join-Path $PSScriptRoot 'compose.yaml'
$projectName = 'saas-geo-audit'
$started = $false
if (-not (Get-Command docker -ErrorAction SilentlyContinue)) { throw 'Docker is not installed. No database SQL was executed.' }
if (& docker compose -p $projectName -f $composeFile ps -aq) { throw "Existing $projectName resources found; refusing to alter them." }
function Invoke-ContainerSql([string]$SqlFile) {
  $identity = & docker compose -p $projectName -f $composeFile exec -T postgres psql -X -U postgres -d saas_delivery_geo_test -At -c "SELECT current_database()||'|'||current_setting('saas.isolated_geo_test',true)||'|'||(current_setting('server_version_num')::integer/10000)::text"
  if ($LASTEXITCODE -ne 0 -or ($identity -join '').Trim() -ne 'saas_delivery_geo_test|true|17') { throw 'Isolated database identity check failed BEFORE SQL.' }
  & docker compose -p $projectName -f $composeFile exec -T postgres psql -X -v ON_ERROR_STOP=1 -U postgres -d saas_delivery_geo_test -f $SqlFile
  if ($LASTEXITCODE -ne 0) { throw "SQL validation failed: $SqlFile" }
}
try {
  & docker compose -p $projectName -f $composeFile up -d --wait
  if ($LASTEXITCODE -ne 0) { throw 'Could not initialize the isolated container. No migration executed.' }
  $started = $true
  Invoke-ContainerSql '/workspace/scripts/postgis/preflight.sql'
  Invoke-ContainerSql '/workspace/supabase/migrations/proposals/20261109055653_geographic_delivery_areas.sql'
  if ($env:POSTGIS_EXPECTED_VERSION) {
    if ($env:POSTGIS_EXPECTED_VERSION -notmatch '^\d+\.\d+\.\d+$') { throw 'Invalid expected PostGIS version.' }
    $versions = & docker compose -p $projectName -f $composeFile exec -T postgres psql -X -U postgres -d saas_delivery_geo_test -At -c "SELECT current_setting('server_version_num')||'|'||extensions.postgis_lib_version()"
    if ($LASTEXITCODE -ne 0 -or ($versions -join '').Trim() -ne "170011|$env:POSTGIS_EXPECTED_VERSION") { throw "Unexpected isolated PostgreSQL/PostGIS versions: $versions" }
    Write-Output "VERIFIED_VERSIONS=$versions"
  }
  Invoke-ContainerSql '/workspace/scripts/postgis/signatures.sql'
  Invoke-ContainerSql '/workspace/scripts/validate-geographic-postgis.sql'
  Invoke-ContainerSql '/workspace/scripts/postgis/security-and-geometry.sql'
  & docker compose -p $projectName -f $composeFile exec -T postgres bash /workspace/scripts/postgis/concurrency.sh
  if ($LASTEXITCODE -ne 0) { throw 'Concurrent session validation failed.' }
  Invoke-ContainerSql '/workspace/supabase/migrations/proposals/20261109234459_delivery_area_creation_idempotency.sql'
  Invoke-ContainerSql '/workspace/scripts/postgis/idempotency-security.sql'
  & docker compose -p $projectName -f $composeFile exec -T postgres bash /workspace/scripts/postgis/idempotency-concurrency.sh
  if ($LASTEXITCODE -ne 0) { throw 'Concurrent idempotency validation failed.' }
  Write-Output 'POSTGIS_ISOLATED_EXIT_CODE=0'
} finally {
  if ($started -and -not $RetainContainer) {
    & docker compose -p $projectName -f $composeFile down --volumes --remove-orphans | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Isolated container cleanup failed.' }
    Write-Output 'POSTGIS_ISOLATED_CLEANUP=0'
  }
}
