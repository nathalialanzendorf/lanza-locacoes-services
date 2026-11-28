import fs from "node:fs";
import path from "node:path";

const envPath = path.join(process.cwd(), ".env.local");
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const m = line.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (!m) continue;
    const key = m[1]!;
    let val = m[2]!.trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!process.env[key]) process.env[key] = val;
  }
}

import { closePgPool } from "@lanza/db";
import { montarPlanoBaixaAsync } from "../src/lib/recebimento/baixaPlano.js";

const input = {
  clienteId: process.argv[2] ?? "6633da89-7121-4f1c-ba8f-9fbffc9367ef",
  veiculoId: process.argv[3] ?? "20630c6c-0b8a-41a9-b098-ff1773fddc76",
  despesaId: process.argv[4] ?? "5ae8409b-a673-4f83-b371-744ab8eb8ee6",
  valor: Number(process.argv[5] ?? "650"),
  dataBr: process.argv[6] ?? "21/07/2026",
};

async function main() {
  const t0 = Date.now();
  try {
    const plano = await montarPlanoBaixaAsync(input);
    console.log(
      JSON.stringify(
        {
          ms: Date.now() - t0,
          linhas: plano.linhas.length,
          tipoBaixa: plano.tipoBaixa,
          avisos: plano.avisos,
          despesaAlvo: plano.despesaAlvo,
          linhasResumo: plano.linhas.map((l) => ({
            num: l.num,
            operacao: l.operacao,
            total: l.total,
            descricao: l.descricao,
          })),
        },
        null,
        2,
      ),
    );
  } catch (err) {
    console.error("ERRO:", err instanceof Error ? err.message : err);
    console.error("ms:", Date.now() - t0);
    process.exitCode = 1;
  } finally {
    await closePgPool();
  }
}

main();
