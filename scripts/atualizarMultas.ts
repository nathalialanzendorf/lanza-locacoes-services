/**
 * Atualiza a planilha de multas da frota com o que está no DETRAN SC.
 *
 * Abre o Chrome sozinho (o solver faz isso), faz o login gov.br com o certificado A1
 * e consulta cada placa da frota.
 *
 *   --dry-run   consulta o DETRAN, mostra as mensagens de resumo e de detalhes,
 *               e não grava planilha, API, PDFs nem JSON.
 *   sem flag    grava na API, atualiza a planilha, baixa os PDFs e mostra as mesmas mensagens.
 *
 * Regras:
 *  - Só veículos ativos da frota na API Lanza (fallback: `Contratos - frota.xlsx`).
 *    Veículo inativo ou fora da frota é ignorado.
 *  - Só multas do período do contrato: do início do primeiro contrato até hoje
 *    (data de início lida de `Contratos - frota.xlsx`).
 *  - Não duplica: multa já existente na planilha é atualizada, não repetida.
 *
 * Planilha de destino fixa: G:\My Drive\Lanza Locações\Multas por placa - resumo.xlsx
 *
 * Uso, a partir de lanza-locacoes-services:
 *   npx tsx scripts/atualizarMultas.ts [--placa PLACA] [--dry-run]
 *
 *   --placa PLACA        processa só essa placa
 *   --dry-run            consulta e mostra as mensagens, sem gravar planilha nem API
 */
import { spawn } from "node:child_process";
import path from "node:path";

const args = process.argv.slice(2);

function valorDe(flag: string): string | undefined {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
}

// Sempre esta planilha, independente de variável de ambiente.
const PLANILHA_FIXA = path.join("G:\\My Drive", "Lanza Locações", "Multas por placa - resumo.xlsx");
process.env.MULTAS_PLANILHA_XLSX = PLANILHA_FIXA;

// Repassa só as opções que o solver entende.
const repasse: string[] = ["scripts/detranSolver.ts"];
const placa = valorDe("--placa");
if (placa) repasse.push("--placa", placa);
if (args.includes("--dry-run")) repasse.push("--dry-run");
if (args.includes("--so-pdfs")) repasse.push("--so-pdfs");

const filho = spawn("npx", ["tsx", ...repasse], {
  stdio: "inherit",
  shell: true,
  env: process.env,
});

filho.on("exit", (codigo) => {
  process.exitCode = codigo ?? 1;
});
