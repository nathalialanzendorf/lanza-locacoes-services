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

import { obterResumoAsync } from "../packages/api/src/services/resumo.js";

async function main() {
  const t0 = Date.now();
  const data = await obterResumoAsync();
  const ms = Date.now() - t0;

  console.log(
    JSON.stringify(
      {
        ms,
        clientes: data.clientes,
        veiculos: data.veiculos,
        infracoes: data.infracoes,
      },
      null,
      2,
    ),
  );
}

main().catch((err) => {
  console.error("ERRO:", err);
  process.exit(1);
});
