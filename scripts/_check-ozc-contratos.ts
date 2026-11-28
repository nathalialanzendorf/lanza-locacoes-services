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
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    process.env[m[1]] = v;
  }
}

async function main(): Promise<void> {
  loadEnvLocal();
  delete process.env.PGPASSWORD;
  process.env.LANZA_DB_BACKEND = "postgres";
  if (process.env.VERCEL_OIDC_TOKEN?.trim()) {
    setVercelPostgresPool(createVercelPostgresPool());
  }
  const pool = getDefaultPostgresPool();
  const ozc = await pool.query(
    `SELECT id, status, cliente_nome, cliente_id, placa, data_inicio, data_encerramento, versao
     FROM lanza.contratos
     WHERE placa ILIKE '%OZC%' OR veiculo_id = $1
     ORDER BY status, data_inicio DESC`,
    ["cf8d3ebe-5246-4e7e-a28d-368173633fc2"],
    "ozc-contratos",
  );
  const kleber = await pool.query(
    `SELECT id, status, cliente_nome, placa, data_inicio, versao
     FROM lanza.contratos
     WHERE cliente_id = $1
     ORDER BY data_inicio DESC LIMIT 5`,
    ["393ebd4f-3290-4c74-a12a-bcb38163093c"],
    "kleber-contratos",
  );
  console.log(JSON.stringify({ ozc: ozc.rows, kleber: kleber.rows }, null, 2));
  await closePgPool();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
