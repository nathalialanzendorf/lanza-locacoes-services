/**
 * Consulta status do contrato e colunas de migration 017 no Postgres.
 * Uso: npx tsx scripts/_check-contrato.ts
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
    if (!m || process.env[m[1]]) continue;
    let v = m[2].trim();
    if (
      (v.startsWith('"') && v.endsWith('"')) ||
      (v.startsWith("'") && v.endsWith("'"))
    ) {
      v = v.slice(1, -1);
    }
    process.env[m[1]] = v;
  }
}

const id = "4bc471a9-56a1-44e6-b822-609f432ff968";

async function main(): Promise<void> {
  loadEnvLocal();
  delete process.env.PGPASSWORD;
  process.env.LANZA_DB_BACKEND = "postgres";

  if (!process.env.VERCEL_OIDC_TOKEN?.trim() && !process.env.PGHOST?.trim()) {
    throw new Error("Configure VERCEL_OIDC_TOKEN ou PGHOST em .env.local");
  }

  if (process.env.VERCEL_OIDC_TOKEN?.trim()) {
    setVercelPostgresPool(createVercelPostgresPool());
  }

  const pool = getDefaultPostgresPool();

  const cols = await pool.query<{ column_name: string }>(
    `SELECT column_name FROM information_schema.columns
     WHERE table_schema='lanza' AND table_name='contratos'
     AND column_name LIKE 'contrato_assinado%'`,
    undefined,
    "check-cols",
  );
  const row = await pool.query(
    `SELECT id, status, placa, data_encerramento, motivo_encerramento,
            contrato_assinado_storage_key, contrato_assinado_nome
     FROM lanza.contratos WHERE id = $1`,
    [id],
    "check-contrato",
  );

  console.log(JSON.stringify({ cols: cols.rows, contrato: row.rows[0] }, null, 2));
  await closePgPool();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
