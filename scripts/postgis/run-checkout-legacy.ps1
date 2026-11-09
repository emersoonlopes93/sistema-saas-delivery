$ErrorActionPreference = 'Stop'
$container = 'saas-03c4-checkout-gate'
$root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$exists = & docker ps -aq --filter "name=^/$container$"
if ($LASTEXITCODE -ne 0) { throw 'Docker indisponível.' }
if ($exists) { throw "O container $container já existe; não será alterado." }
$created = $false
try {
  # The password is a disposable local-only value. The container has no network or persistent volume.
  & docker run -d --name $container --network none --memory 1g --tmpfs /var/lib/postgresql/data:rw,size=512m -e POSTGRES_PASSWORD=isolated-checkout-only supabase/postgres:17.11.0.011 | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'Falha ao iniciar banco descartável.' }
  $created = $true
  $ready = $false
  for ($attempt=0; $attempt -lt 50; $attempt++) {
    # The image starts a temporary server during initdb; wait for the final PID 1.
    $pidOne = & docker exec $container cat /proc/1/comm 2>$null
    if ($LASTEXITCODE -ne 0 -or $pidOne -ne '.postgres-wrapp') { Start-Sleep -Milliseconds 500; continue }
    & docker exec $container pg_isready -U supabase_admin -d postgres 2>$null | Out-Null
    if ($LASTEXITCODE -eq 0) { $ready=$true; break }
    Start-Sleep -Milliseconds 500
  }
  if (-not $ready) { throw 'Banco descartável não ficou pronto.' }
  $identity = & docker inspect --format '{{.HostConfig.NetworkMode}}' $container
  if ($identity -ne 'none') { throw 'Banco não está isolado da rede.' }
  & docker exec $container psql -X -v ON_ERROR_STOP=1 -U supabase_admin -d template1 -c 'CREATE DATABASE saas_03c4_checkout TEMPLATE template0'
  if ($LASTEXITCODE -ne 0) { throw 'Falha ao criar banco isolado.' }
  & docker exec $container pg_dump -s -U supabase_admin -n auth postgres | & docker exec -i $container psql -X -q -v ON_ERROR_STOP=1 -U supabase_admin -d saas_03c4_checkout
  if ($LASTEXITCODE -ne 0) { throw 'Falha no schema Auth local vazio.' }
  & docker exec $container psql -X -v ON_ERROR_STOP=1 -U supabase_admin -d saas_03c4_checkout -c 'CREATE SCHEMA storage; CREATE TABLE storage.buckets (id text PRIMARY KEY,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]); CREATE SCHEMA extensions'
  if ($LASTEXITCODE -ne 0) { throw 'Falha no baseline sintético.' }
  $migrations = Get-ChildItem -LiteralPath (Join-Path $root 'supabase/migrations') -Filter '*.sql' | Sort-Object Name
  foreach ($migration in $migrations) {
    Get-Content -LiteralPath $migration.FullName -Raw | & docker exec -i $container psql -X -q -v ON_ERROR_STOP=1 -U supabase_admin -d saas_03c4_checkout
    if ($LASTEXITCODE -ne 0) { throw "Falha na migration isolada $($migration.Name)." }
  }
  Get-Content -LiteralPath (Join-Path $PSScriptRoot 'checkout-legacy-gate.sql') -Raw | & docker exec -i $container psql -X -v ON_ERROR_STOP=1 -U supabase_admin -d saas_03c4_checkout
  if ($LASTEXITCODE -ne 0) { throw 'Falha na regressão SQL do checkout.' }
  Write-Output "CHECKOUT_LEGACY_SQL_EXIT_CODE=0; ISOLATED_MIGRATIONS=$($migrations.Count)"
} finally {
  if ($created) { & docker rm -f $container | Out-Null }
}
