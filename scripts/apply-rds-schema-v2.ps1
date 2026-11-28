# Aplica as migrações de schema (tabelas lanza.*) no RDS — requer PGPASSWORD válido (token IAM ~15 min ou senha).
#
# 1. No console AWS RDS: "Connect" → copiar token IAM (ou senha)
# 2. Gravar:
#      [Environment]::SetEnvironmentVariable("PGPASSWORD", "<token>", "User")
#    ou: .\scripts\set-postgres-user-env.ps1 -PromptPassword
# 3. Executar este script (dentro de ~15 min se token IAM)

$ErrorActionPreference = "Stop"
. (Join-Path $PSScriptRoot "sync-user-env.ps1")
Sync-UserEnvToProcess

$repoRoot = Split-Path $PSScriptRoot -Parent
Set-Location $repoRoot

if (-not $env:PGHOST) {
  Write-Host "PGHOST nao configurado. Execute: .\scripts\set-postgres-user-env.ps1" -ForegroundColor Red
  exit 1
}

if (-not $env:PGPASSWORD) {
  Write-Host "PGPASSWORD nao configurado (token IAM expirado?)." -ForegroundColor Red
  Write-Host "  Cole novo token: [Environment]::SetEnvironmentVariable('PGPASSWORD', '<token>', 'User')"
  exit 1
}

$env:LANZA_DB_BACKEND = "postgres"
$env:LANZA_DB_RELATIONAL = "1"

Write-Host "Aplicando schema..." -ForegroundColor Cyan
npx tsx scripts/run-schema-only.ts
exit $LASTEXITCODE
