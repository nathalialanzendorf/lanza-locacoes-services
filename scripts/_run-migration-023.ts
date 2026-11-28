import fs from "node:fs";
import path from "node:path";

import { closePgPool, pgQuery } from "@lanza/db";

const sqlPath = path.join(
  process.cwd(),
  "packages/db/sql/023_cliente_despesas_veiculo_id_required.sql",
);
const sql = fs.readFileSync(sqlPath, "utf8");

async function main() {
  await pgQuery(sql, [], "023");
  console.log("OK: migracao 023 aplicada");

  const cols = await pgQuery<{ column_name: string; is_nullable: string }>(
    `SELECT column_name, is_nullable
     FROM information_schema.columns
     WHERE table_schema = 'lanza'
       AND table_name = 'cliente_despesas'
       AND column_name IN ('veiculo_id', 'veiculo_placa')
     ORDER BY column_name`,
    [],
    "verify-023-cols",
  );
  console.log("colunas:", JSON.stringify(cols.rows, null, 2));

  const orphans = await pgQuery<{ n: number }>(
    `SELECT COUNT(*)::int AS n FROM lanza.cliente_despesas WHERE veiculo_id IS NULL`,
    [],
    "verify-023-orphans",
  );
  console.log("sem veiculo_id:", orphans.rows[0]?.n ?? "?");
}

main()
  .catch((err) => {
    console.error("ERRO:", err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => closePgPool());
