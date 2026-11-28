/**
 * Aplica packages/db/sql/027_cliente_contrato_documentos_storage.sql
 * Uso: npx tsx scripts/apply-migration-027.ts
 *      PGPASSWORD=<token IAM> npx tsx scripts/apply-migration-027.ts
 */
import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";

import {
  closePgPool,
  createVercelPostgresPool,
  getDefaultPostgresPool,
  setVercelPostgresPool,
} from "@lanza/db";

function loadEnvLocal(): void {
  const envLocal = resolve(process.cwd(), ".env.local");
  if (!existsSync(envLocal)) return;
  for (const line of readFileSync(envLocal, "utf8").split(/\r?\n/)) {
    const m = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
    if (!m || process.env[m[1]!]) continue;
    let v = m[2]!.trim();
    if (
      (v.startsWith('"') && v.endsWith('"')) ||
      (v.startsWith("'") && v.endsWith("'"))
    ) {
      v = v.slice(1, -1);
    }
    process.env[m[1]!] = v;
  }
}

async function main(): Promise<void> {
  loadEnvLocal();
  process.env.LANZA_DB_BACKEND = "postgres";

  const useOidc =
    !process.env.PGPASSWORD?.trim() &&
    Boolean(process.env.VERCEL_OIDC_TOKEN?.trim() || process.env.AWS_ROLE_ARN?.trim());

  if (useOidc) {
    setVercelPostgresPool(createVercelPostgresPool());
  } else {
    if (!process.env.PGPASSWORD?.trim()) {
      throw new Error(
        "Defina PGPASSWORD (token IAM RDS) ou VERCEL_OIDC_TOKEN em .env.local.",
      );
    }
    delete process.env.AWS_ROLE_ARN;
    delete process.env.VERCEL_OIDC_TOKEN;
  }

  if (!process.env.PGHOST?.trim()) {
    process.env.PGHOST =
      "aws-pg-lanza-locacoes.cluster-c856s8wi6jzs.us-east-1.rds.amazonaws.com";
  }
  process.env.PGPORT ??= "5432";
  process.env.PGUSER ??= "postgres";
  process.env.PGDATABASE ??= "postgres";
  process.env.PGSSLMODE ??= "require";

  const pool = getDefaultPostgresPool();
  const sqlPath = resolve(
    process.cwd(),
    "packages/db/sql/027_cliente_contrato_documentos_storage.sql",
  );
  const sql = readFileSync(sqlPath, "utf8");

  console.log("Aplicando 027_cliente_contrato_documentos_storage.sql …");
  await pool.query(sql, undefined, "migration-027");

  const check = await pool.query<{ column_name: string }>(
    `SELECT column_name
     FROM information_schema.columns
     WHERE table_schema = 'lanza'
       AND table_name = 'clientes'
       AND column_name IN (
         'cnh_storage_key',
         'comprovante_storage_key'
       )
     ORDER BY column_name`,
    undefined,
    "check-027-clientes",
  );
  const contratos = await pool.query<{ column_name: string }>(
    `SELECT column_name
     FROM information_schema.columns
     WHERE table_schema = 'lanza'
       AND table_name = 'contratos'
       AND column_name IN (
         'documento_docx_storage_key',
         'documento_pdf_storage_key'
       )
     ORDER BY column_name`,
    undefined,
    "check-027-contratos",
  );

  const clientesCols = check.rows.map((r) => r.column_name);
  const contratosCols = contratos.rows.map((r) => r.column_name);
  console.log("clientes:", clientesCols.join(", ") || "(nenhuma)");
  console.log("contratos:", contratosCols.join(", ") || "(nenhuma)");

  if (clientesCols.length >= 2 && contratosCols.length >= 2) {
    console.log("OK: migration 027 aplicada.");
  } else {
    console.log("ERRO: colunas esperadas ausentes.");
    process.exitCode = 1;
  }
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  })
  .finally(() => closePgPool());
