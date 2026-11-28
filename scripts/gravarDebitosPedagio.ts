/**
 * Envia para a API Lanza (`POST /api/sync/pedagios`) um JSON de débitos já capturado
 * por lerDebitosPedagioCdp.ts, atualiza a planilha no Drive e gera as mensagens
 * (resumo e detalhes). Não acessa o portal nem o Postgres.
 *
 * Uso, a partir de lanza-locacoes-services:
 *   npx tsx scripts/gravarDebitosPedagio.ts <arquivo.json> [--dry-run]
 * --dry-run: a API só simula, a planilha não é gravada e as duas mensagens são
 * apenas geradas e mostradas.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { apiRequest } from "./lib/apiLanza.js";
import { ENV_API, carregarEnvDoUsuario } from "./lib/carregarEnvUsuario.js";

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const arquivo = args.find((a) => !a.startsWith("--"));

async function main(): Promise<void> {
  if (!arquivo) throw new Error("Informe o arquivo JSON de débitos.");
  carregarEnvDoUsuario(ENV_API);

  const caminho = path.resolve(arquivo);
  const bruto = JSON.parse(fs.readFileSync(caminho, "utf8")) as { json?: unknown };
  const payload = bruto.json ?? bruto;

  const resp = await apiRequest<Record<string, unknown>>("POST", "/api/sync/pedagios", {
    payload,
    dryRun,
  });
  console.log(
    `API (${String(resp.modo ?? "pedagios")})${dryRun ? " DRY-RUN" : ""}: novos ${resp.novos ?? 0} | atualizados ${resp.atualizados ?? 0} | sem alteração ${resp.semAlteracao ?? 0} | ignorados ${resp.ignorados ?? 0}${dryRun ? " | nada gravado" : ""}`,
  );
  for (const a of (resp.avisos as string[] | undefined) ?? []) console.log(`  aviso: ${a}`);

  // Dry-run: a planilha não é gravada; o script só gera e imprime as mensagens.
  const argsPlanilha = dryRun ? ["--dry-run"] : [];
  const r = spawnSync("npx", ["tsx", "scripts/planilhaDebitosPedagio.ts", caminho, ...argsPlanilha], {
    stdio: "inherit",
    shell: true,
  });
  if (r.status !== 0) throw new Error("Dados gravados na API, mas a planilha não foi gerada.");
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
});
