/** Ajusta caução dos contratos renovados para R$ 1.500 via atualizarContrato. */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const IDS = [
  "200948eb-73c5-41e4-955d-51c353efc93f",
  "640cd558-975d-4415-aa19-c30e0e0aef58",
];

function loadEnvLocal(): void {
  const envLocal = resolve(process.cwd(), ".env.local");
  if (!existsSync(envLocal)) return;
  for (const line of readFileSync(envLocal, "utf8").split(/\r?\n/)) {
    const m = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
    if (!m || process.env[m[1]!]) continue;
    let v = m[2]!.trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    process.env[m[1]!] = v;
  }
}

async function main(): Promise<void> {
  loadEnvLocal();
  process.env.LANZA_DB_BACKEND = "postgres";
  delete process.env.AWS_ROLE_ARN;
  delete process.env.VERCEL_OIDC_TOKEN;
  if (!process.env.PGPASSWORD?.trim()) throw new Error("PGPASSWORD ausente.");

  const { closePgPool } = await import("@lanza/db");
  const { atualizarContrato } = await import("../packages/api/src/services/contratosWrite.js");
  try {
    for (const id of IDS) {
      const r = await atualizarContrato(id, { valorCaucao: 1500 });
      const c = r.contrato;
      console.log(
        [c.clienteNome, c.placa, c.tipoContrato, `caucao=${c.valorCaucao}`, `semanal=${c.valorSemanal}`, c.id].join(" | "),
      );
    }
  } finally {
    await closePgPool();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
