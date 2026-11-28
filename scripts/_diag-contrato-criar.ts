/**
 * Diagnóstico local: contratos OZC/Kleber e locks Postgres.
 * Uso: PGPASSWORD=<token IAM> npx tsx scripts/_diag-contrato-criar.ts
 */
import { closePgPool, pgQuery } from "@lanza/db";

const OZC = "cf8d3ebe-5246-4e7e-a28d-368173633fc2";
const KLEBER = "393ebd4f-3290-4c74-a12a-bcb38163093c";

async function main(): Promise<void> {
  process.env.LANZA_DB_BACKEND = "postgres";
  delete process.env.AWS_ROLE_ARN;

  const ping = await pgQuery("SELECT now() AS ts", [], "ping");
  console.log("PING:", ping.rows[0]);

  const cols = await pgQuery(
    `SELECT column_name FROM information_schema.columns
     WHERE table_schema='lanza' AND table_name='contratos'
       AND column_name IN ('hora_inicio','contrato_assinado_storage_key')
     ORDER BY 1`,
    [],
    "cols",
  );
  console.log("COLUNAS:", cols.rows.map((r) => r.column_name).join(", "));

  const ozc = await pgQuery(
    `SELECT id, placa, placa_norm FROM lanza.veiculos
     WHERE id = $1 OR placa_norm LIKE '%OZC0B50%'`,
    [OZC],
    "veiculo",
  );
  console.log("VEICULO:", ozc.rows);

  const contratosOzc = await pgQuery(
    `SELECT c.id, c.status, c.cliente_id, cs.nome, c.data_inicio, c.data_encerramento, c.versao, c.pasta_contrato
     FROM lanza.contratos c
     LEFT JOIN lanza.contrato_cliente_snapshots cs ON cs.contrato_id = c.id
     WHERE c.veiculo_id = $1
     ORDER BY c.cadastrado_em DESC LIMIT 10`,
    [OZC],
    "contratos-ozc",
  );
  console.log("CONTRATOS OZC:", JSON.stringify(contratosOzc.rows, null, 2));

  const kleber = await pgQuery(
    `SELECT c.id, c.status, c.veiculo_id, c.data_inicio, c.versao, c.pasta_contrato
     FROM lanza.contratos c WHERE c.cliente_id = $1`,
    [KLEBER],
    "contratos-kleber",
  );
  console.log("CONTRATOS KLEBER:", JSON.stringify(kleber.rows, null, 2));

  const ativosOzc = await pgQuery(
    `SELECT c.id, cs.nome, c.status FROM lanza.contratos c
     LEFT JOIN lanza.contrato_cliente_snapshots cs ON cs.contrato_id = c.id
     WHERE c.veiculo_id = $1 AND c.status = 'ativo'`,
    [OZC],
    "ativos-ozc",
  );
  console.log("ATIVOS OZC:", ativosOzc.rows);

  const locks = await pgQuery(
    `SELECT pid, state, wait_event_type, wait_event, left(query, 120) AS q,
            now() - query_start AS age
     FROM pg_stat_activity
     WHERE datname = current_database() AND pid <> pg_backend_pid() AND state <> 'idle'`,
    [],
    "locks",
  );
  console.log("SESSOES ATIVAS:", JSON.stringify(locks.rows, null, 2));
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  })
  .finally(() => closePgPool());
