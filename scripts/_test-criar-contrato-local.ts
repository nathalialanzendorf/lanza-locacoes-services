/**
 * Testa criarContrato localmente contra RDS (PGPASSWORD/token IAM).
 */
import { closePgPool } from "@lanza/db";
import { criarContrato } from "../packages/api/src/services/contratosWrite.js";

const input = {
  veiculoId: "cf8d3ebe-5246-4e7e-a28d-368173633fc2",
  clienteId: "393ebd4f-3290-4c74-a12a-bcb38163093c",
  semana: 650,
  caucao: 1500,
  diaPagamento: "todos os sábados",
  inicio: "17/07/2026",
  hora: "18:00",
  fim: "15/10/2026",
  dias: 90,
  periodo: "3 meses",
};

async function main(): Promise<void> {
  process.env.LANZA_DB_BACKEND = "postgres";
  process.env.LANZA_DB_RELATIONAL = "1";
  delete process.env.AWS_ROLE_ARN;

  const t0 = Date.now();
  console.log("Iniciando criarContrato…");
  const data = await criarContrato(input);
  console.log(`OK em ${((Date.now() - t0) / 1000).toFixed(2)}s`);
  console.log("contratoId:", data.contrato?.id);
  console.log("pasta:", data.contrato?.pastaContrato);
  if (data.despesasIniciaisAviso) console.log("aviso:", data.despesasIniciaisAviso);
}

main()
  .catch((err) => {
    console.error("ERRO:", err instanceof Error ? err.message : err);
    process.exit(1);
  })
  .finally(() => closePgPool());
