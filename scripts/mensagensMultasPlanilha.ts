/**
 * Gera as mensagens de WhatsApp (resumo e detalhes) a partir da planilha
 * `Multas por placa - resumo.xlsx`, aba Resumo. Só lê a planilha e a API;
 * não consulta o DETRAN e não grava nada na planilha nem na API.
 *
 * Parceiro e marca/modelo vêm da API Lanza (scripts/lib/frotaLanza.ts).
 * A planilha não tem status de pagamento nem número do auto, então o resumo
 * soma por veículo e o detalhe mostra principal infrator e indicação.
 *
 * Saída: .cache/mensagens-infracoes/planilha-resumo.txt e planilha-detalhes.txt
 *
 * Uso, a partir de lanza-locacoes-services:
 *   npx tsx scripts/mensagensMultasPlanilha.ts
 */
import ExcelJS from "exceljs";
import fs from "node:fs";
import path from "node:path";

import { compactPlaca } from "../src/lib/placa.js";
import { caminhoPlanilhaMultas } from "../src/lib/planilhaMultasExcel.js";
import { carregarEnvDoUsuario, ENV_API } from "./lib/carregarEnvUsuario.js";
import { carregarFrotaLanza, cadastroDaFrota } from "./lib/frotaLanza.js";

carregarEnvDoUsuario(ENV_API);

const SAIDA = path.resolve(".cache", "mensagens-infracoes");

const texto = (c: ExcelJS.Cell): string => String(c.text ?? "").trim();
const reais = (n: number): string => {
  const [i, d] = n.toFixed(2).split(".");
  return `${i!.replace(/\B(?=(\d{3})+(?!\d))/g, ".")},${d}`;
};
const p2 = (x: number): string => String(x).padStart(2, "0");
const dataBR = (d: Date): string => `${p2(d.getDate())}/${p2(d.getMonth() + 1)}/${d.getFullYear()}`;
const dataHora = (d: Date): string => `${dataBR(d)} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
const qtd = (n: number): string => (n === 1 ? "1 infração" : `${n} infrações`);
const hifen = (placa: string): string => placa.replace(/^([A-Z]{3})(\w{4})$/, "$1-$2");

type Linha = {
  parceiro: string;
  placa: string;
  modelo: string;
  data: Date;
  desc: string;
  local: string;
  valor: number;
  pontos: string;
  principal: string;
  indicacao: string;
};

async function lerPlanilha(caminho: string, parceiroDaApi: Map<string, { parceiro: string; modelo: string }>): Promise<Linha[]> {
  const w = new ExcelJS.Workbook();
  await w.xlsx.readFile(caminho);
  const ws = w.getWorksheet("Resumo");
  if (!ws) throw new Error(`aba Resumo não encontrada em ${caminho}`);
  const linhas: Linha[] = [];
  for (let i = 2; i <= ws.rowCount; i++) {
    const r = ws.getRow(i);
    const placa = compactPlaca(texto(r.getCell(2)));
    if (!placa) continue;
    const dv = r.getCell(4).value;
    const da = parceiroDaApi.get(placa);
    linhas.push({
      parceiro: da?.parceiro || texto(r.getCell(1)) || "Sem parceiro",
      placa,
      modelo: da?.modelo || texto(r.getCell(3)),
      data: dv instanceof Date ? dv : new Date(String(dv)),
      desc: texto(r.getCell(5)),
      local: texto(r.getCell(6)),
      valor: Number(r.getCell(7).value) || 0,
      pontos: texto(r.getCell(8)),
      principal: texto(r.getCell(9)),
      indicacao: texto(r.getCell(10)),
    });
  }
  return linhas.sort(
    (a, b) =>
      a.parceiro.localeCompare(b.parceiro, "pt-BR") ||
      a.placa.localeCompare(b.placa) ||
      a.data.getTime() - b.data.getTime(),
  );
}

async function main(): Promise<void> {
  const frota = await carregarFrotaLanza();
  const cadastro = cadastroDaFrota(frota);
  const linhas = await lerPlanilha(caminhoPlanilhaMultas(), cadastro);
  const hoje = dataBR(new Date());

  const porPlaca = new Map<string, { p: string; n: number; v: number }>();
  for (const l of linhas) {
    const a = porPlaca.get(l.placa) ?? { p: l.parceiro, n: 0, v: 0 };
    a.n++;
    a.v += l.valor;
    porPlaca.set(l.placa, a);
  }
  const resumo = [`*Resumo Infrações (planilha) - ${hoje}*`, "", "*Por veículo:*"];
  for (const [placa, a] of [...porPlaca.entries()].sort(
    (x, y) => x[1].p.localeCompare(y[1].p, "pt-BR") || x[0].localeCompare(y[0]),
  )) {
    resumo.push(`${a.p} - ${hifen(placa)} - ${qtd(a.n)} - R$ ${reais(a.v)}`);
  }

  const detalhes = [`*Detalhes Infrações (planilha) - ${hoje}*`];
  const porVeiculo = new Map<string, Linha[]>();
  for (const l of linhas) {
    if (!porVeiculo.has(l.placa)) porVeiculo.set(l.placa, []);
    porVeiculo.get(l.placa)!.push(l);
  }
  for (const [placa, lista] of porVeiculo) {
    const p = lista[0]!;
    detalhes.push("", `*Multas - ${p.parceiro}*`, `*${hifen(placa)} - ${p.modelo}*`);
    for (const l of lista) {
      const pts = l.pontos ? ` (${l.pontos} ${Number(l.pontos) === 1 ? "ponto" : "pontos"})` : "";
      detalhes.push(
        `Descrição: ${l.desc}`,
        `Local: ${l.local}`,
        `Data infração: ${dataHora(l.data)}`,
        `Valor: R$ ${reais(l.valor)}${pts}`,
        `Principal infrator: ${l.principal || "-"}`,
        `Indicação: ${l.indicacao || "-"}`,
        "",
      );
    }
  }

  fs.mkdirSync(SAIDA, { recursive: true });
  fs.writeFileSync(path.join(SAIDA, "planilha-resumo.txt"), resumo.join("\n"), "utf8");
  fs.writeFileSync(path.join(SAIDA, "planilha-detalhes.txt"), detalhes.join("\n").trimEnd(), "utf8");

  const total = linhas.reduce((s, l) => s + l.valor, 0);
  console.log(`Infrações: ${linhas.length} | veículos: ${porPlaca.size} | total: R$ ${reais(total)}`);
  console.log(`Frota da API: ${frota.origem === "api" ? "API Lanza" : "planilha de contratos (fallback)"}`);
  console.log(`Gravado em ${SAIDA}`);
  console.log("");
  console.log(resumo.join("\n"));
}

main().catch((e) => {
  console.error("ERRO:", e instanceof Error ? e.message : String(e));
  process.exit(1);
});
