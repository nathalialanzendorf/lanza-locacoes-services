/**
 * Adiciona (ou atualiza) as colunas "Tipo" e "Status" em "Contratos - frota.xlsx",
 * com os dados da API Lanza (tipoFrota e ativo de cada veículo).
 *
 * Só grava se a frota veio da API. Se cair no fallback do contrato, não grava.
 * Antes de gravar, salva uma cópia em relatorios/_tmp.
 *
 * Uso, a partir de lanza-locacoes-services:
 *   npx tsx scripts/atualizarContratosTipoStatus.ts --dry-run   (só mostra o que faria)
 *   npx tsx scripts/atualizarContratosTipoStatus.ts             (grava)
 */
import ExcelJS from "exceljs";
import fs from "node:fs";
import path from "node:path";

import { compactPlaca } from "../src/lib/placa.js";
import { carregarFrota, type VeiculoFrota } from "./lib/frotaFonte.js";

const CONTRATOS = process.env.CONTRATOS_FROTA_XLSX?.trim() || "G:\\My Drive\\Lanza Locações\\Contratos - frota.xlsx";
const BACKUP_DIR = path.resolve("relatorios/_tmp");

const TIPO_LEGIVEL: Record<string, string> = {
  locacao: "Locação",
  venda: "Venda",
  particular: "Particular",
};

function textoCelula(v: unknown): string {
  if (v == null) return "";
  if (typeof v === "object") {
    const o = v as { richText?: { text?: string }[]; text?: unknown; result?: unknown };
    if (Array.isArray(o.richText)) return o.richText.map((t) => t.text ?? "").join("").trim();
    if (typeof o.text === "string") return o.text.trim();
    if ("result" in o) return textoCelula(o.result);
  }
  return String(v).trim();
}

function tipoDe(f: VeiculoFrota | undefined): string {
  if (!f) return "Não cadastrado na API";
  return TIPO_LEGIVEL[f.tipoFrota] ?? (f.tipoFrota || "-");
}

function statusDe(f: VeiculoFrota | undefined): string {
  if (!f) return "Não cadastrado na API";
  return f.ativo ? "Ativo" : "Inativo";
}

async function main(): Promise<void> {
  const dryRun = process.argv.includes("--dry-run");
  const frota = await carregarFrota();
  if (frota.fonte !== "api") {
    throw new Error(`Não gravo: a frota veio do fallback (${frota.aviso ?? "sem detalhe"}). Tipo e status só valem com a API.`);
  }
  if (!fs.existsSync(CONTRATOS)) throw new Error(`Planilha de contrato não encontrada: ${CONTRATOS}`);

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(CONTRATOS);
  const ws = wb.worksheets[0];
  if (!ws) throw new Error("Planilha de contrato sem abas.");

  const cab = new Map<string, number>();
  ws.getRow(1).eachCell((c, n) => cab.set(textoCelula(c.value).toLowerCase(), n));
  const cPlaca = cab.get("placa");
  if (!cPlaca) throw new Error("Coluna 'Placa' não encontrada no cabeçalho.");

  // Se já existem, atualiza no mesmo lugar; senão adiciona no fim.
  const ultima = ws.getRow(1).cellCount;
  const cTipo = cab.get("tipo") ?? ultima + 1;
  const cStatus = cab.get("status") ?? ultima + 2;

  const linhas: { r: number; placa: string; tipo: string; status: string }[] = [];
  for (let r = 2; r <= ws.rowCount; r++) {
    const placa = compactPlaca(textoCelula(ws.getRow(r).getCell(cPlaca).value));
    if (!placa) continue;
    const f = frota.veiculos.get(placa);
    linhas.push({ r, placa, tipo: tipoDe(f), status: statusDe(f) });
  }

  console.log(`Frota: ${frota.veiculos.size} veículo(s) pela API. Linhas no contrato: ${linhas.length}.`);
  console.log(`Colunas: Tipo na ${cTipo}, Status na ${cStatus}${cab.has("tipo") ? " (já existia)" : " (nova)"}.`);
  for (const l of linhas) console.log(`  ${l.placa} | ${l.tipo} | ${l.status}`);

  if (dryRun) {
    console.log("\n(DRY-RUN: nada gravado.)");
    return;
  }

  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backup = path.join(BACKUP_DIR, `Contratos-frota-antes-tipo-status-${stamp}.xlsx`);
  fs.copyFileSync(CONTRATOS, backup);
  console.log(`Cópia de segurança: ${backup}`);

  const cabecalhoRef = ws.getRow(1).getCell(ultima);
  for (const [col, nome] of [[cTipo, "Tipo"], [cStatus, "Status"]] as const) {
    const c = ws.getRow(1).getCell(col);
    c.value = nome;
    c.font = cabecalhoRef.font;
    c.fill = cabecalhoRef.fill;
    c.alignment = cabecalhoRef.alignment;
    c.border = cabecalhoRef.border;
  }
  for (const l of linhas) {
    ws.getRow(l.r).getCell(cTipo).value = l.tipo;
    ws.getRow(l.r).getCell(cStatus).value = l.status;
  }
  try {
    await wb.xlsx.writeFile(CONTRATOS);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    const msg = code === "EBUSY" || code === "EPERM"
      ? "Feche o arquivo no Excel e rode de novo."
      : (e instanceof Error ? e.message : String(e));
    throw new Error(`Não consegui gravar ${CONTRATOS}. ${msg}`);
  }
  console.log(`Gravado: ${CONTRATOS} (${linhas.length} linha(s)).`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
});
