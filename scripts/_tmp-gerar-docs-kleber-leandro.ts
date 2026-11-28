/**
 * Gera Word/PDF dos contratos ativos do Kleber e do Leandro
 * e grava na pasta de cada veículo no Dropbox local.
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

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

loadEnvLocal();
process.env.LANZA_DB_BACKEND = "postgres";
process.env.LANZA_DB_RELATIONAL = "1";
delete process.env.AWS_ROLE_ARN;
delete process.env.VERCEL_OIDC_TOKEN;

const IDS = [
  "63050105-23d2-4082-8b35-1ac06dace6c3",
  "8bd5d802-dbdf-45ad-b47e-dcc611b4d17c",
];

async function main(): Promise<void> {
  const { closePgPool, getDefaultPostgresPool } = await import("@lanza/db");
  const { gerarDocumentoContrato } = await import(
    "../packages/api/src/services/contratosWrite.js"
  );

  const pool = getDefaultPostgresPool();
  const found = await pool.query(
    `SELECT c.id, s.nome, c.status, c.data_inicio, c.data_fim_prevista, c.prazo_dias,
            c.dia_pagamento_texto, c.valor_semanal, c.hora_inicio, v.placa
     FROM lanza.contratos c
     JOIN lanza.contrato_cliente_snapshots s ON s.contrato_id = c.id
     LEFT JOIN lanza.veiculos v ON v.id = c.veiculo_id
     WHERE c.id = ANY($1::uuid[])`,
    [IDS],
    "confere-antes-gerar",
  );
  console.log(JSON.stringify(found.rows, null, 2));

  const rows = found.rows as Array<{
    id: string;
    status: string;
    dia_pagamento_texto: string | null;
  }>;
  if (rows.length !== IDS.length) {
    throw new Error(`Esperava ${IDS.length} contratos, achei ${rows.length}.`);
  }
  for (const row of rows) {
    if (row.status !== "ativo") throw new Error(`Contrato ${row.id} não está ativo.`);
    if (row.dia_pagamento_texto !== "todas as segundas-feiras") {
      throw new Error(
        `Pagamento de ${row.id} é "${row.dia_pagamento_texto}", não segunda-feira.`,
      );
    }
  }

  for (const id of IDS) {
    const t0 = Date.now();
    console.log(`gerando ${id}…`);
    const gerado = await gerarDocumentoContrato(id);
    console.log(
      JSON.stringify({
        id,
        nome: gerado.clienteNome,
        pasta: gerado.pasta,
        docx: gerado.docx,
        pdf: gerado.pdf,
        segundos: Math.round((Date.now() - t0) / 1000),
      }),
    );
  }

  await closePgPool();
}

main().catch((err) => {
  const msg = err instanceof Error ? err.message : String(err);
  console.error("ERRO:", msg.replace(/X-Amz-[^\s]+/g, "[redacted]"));
  process.exit(1);
});
