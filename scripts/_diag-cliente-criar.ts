/**
 * Diagnóstico: INSERT cliente + locks Postgres.
 * Uso (com PGHOST/PGPASSWORD já no ambiente):
 *   npx tsx scripts/_diag-cliente-criar.ts
 */
import { randomUUID } from "node:crypto";
import { closePgPool, pgQuery, upsertClienteToSql } from "@lanza/db";

async function main(): Promise<void> {
  process.env.LANZA_DB_BACKEND = "postgres";

  console.log("1) ping…");
  const t0 = Date.now();
  const ping = await pgQuery("SELECT now() AS ts, current_user AS u", [], "ping");
  console.log(`   OK ${Date.now() - t0}ms`, ping.rows[0]);

  console.log("2) colunas clientes…");
  const cols = await pgQuery(
    `SELECT column_name FROM information_schema.columns
     WHERE table_schema='lanza' AND table_name='clientes'
     ORDER BY ordinal_position`,
    [],
    "cols",
  );
  console.log(
    "   ",
    cols.rows.map((r) => r.column_name).join(", "),
  );

  console.log("3) sessões ativas / locks…");
  const locks = await pgQuery(
    `SELECT pid, state, wait_event_type, wait_event,
            left(query, 140) AS q, now() - query_start AS age
     FROM pg_stat_activity
     WHERE datname = current_database() AND pid <> pg_backend_pid()
       AND (state <> 'idle' OR wait_event IS NOT NULL)
     ORDER BY query_start NULLS LAST
     LIMIT 30`,
    [],
    "locks",
  );
  console.log("   ", JSON.stringify(locks.rows, null, 2));

  console.log("4) CPF 06777319140 já existe?");
  const existing = await pgQuery(
    `SELECT id, nome, cpf_norm, ativo FROM lanza.clientes WHERE cpf_norm = $1`,
    ["06777319140"],
    "cpf-lookup",
  );
  console.log("   ", existing.rows);

  const id = randomUUID();
  console.log(`5) upsertClienteToSql id=${id}…`);
  const t1 = Date.now();
  await upsertClienteToSql({
    id,
    nome: "Diag Timeout Local",
    cpf: "99988877766",
    ativo: true,
    origemImportacao: "diag-script",
  });
  console.log(`   OK ${Date.now() - t1}ms`);

  console.log("6) cleanup diag…");
  await pgQuery(`DELETE FROM lanza.clientes WHERE id = $1`, [id], "cleanup");
  console.log("   OK");
}

main()
  .catch((err) => {
    console.error("FALHA:", err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => closePgPool());
