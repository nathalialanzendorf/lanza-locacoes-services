/**
 * Gera a planilha "Débitos Pedágio.xlsx" no mesmo formato da planilha de multas:
 *   - aba "Resumo": total em valor e quantidade de passagens por veículo;
 *   - uma aba por parceiro, com uma faixa de título por placa (PLACA - MODELO),
 *     cabeçalho azul e as passagens em aberto; linhas vencidas em vermelho.
 *
 * Lê o JSON salvo por lerDebitosPedagioCdp.ts e os dados de veículos, parceiros e
 * vínculos pela API Lanza (sem Postgres). Não acessa o portal.
 *
 * Uso, a partir de lanza-locacoes-services:
 *   npx tsx scripts/planilhaDebitosPedagio.ts [arquivo.json]
 * Sem argumento, usa o debitos-*.json mais recente.
 * Pasta de destino: PEDAGIO_PLANILHA_DIR (padrão: G:\My Drive\Lanza Locações).
 */
import fs from "node:fs";
import path from "node:path";

import ExcelJS from "exceljs";

import { compactPlaca } from "../src/lib/placa.js";
import { REPO_ROOT } from "../src/lib/repoRoot.js";
import { apiRequest } from "./lib/apiLanza.js";
import { ENV_API, carregarEnvDoUsuario } from "./lib/carregarEnvUsuario.js";

const CACHE_DIR = path.join(REPO_ROOT, ".cache", "pedagio-digital");
const PASTA_PLANILHA = process.env.PEDAGIO_PLANILHA_DIR ?? "G:\\My Drive\\Lanza Locações";
const NOME_PLANILHA = "Débitos Pedágio.xlsx";
const NOME_ALTERNATIVO = "Débitos Pedágio (nova).xlsx";

const AZUL = "FF1F4E79";
const VERMELHO = "FFFFC7CE";
const BRL = '"R$" #,##0.00';
const DATA = "dd/mm/yyyy hh:mm";

type Item = {
  id?: number;
  placa?: string;
  tipoPassagem?: string;
  concessionariaNome?: string;
  rodovia?: string;
  pracaNome?: string;
  sentido?: string;
  passagemEm?: string;
  valor?: number;
  vencida?: boolean;
  status?: string;
  podePagarAposVencimento?: boolean;
};

type Grupo = { itens?: Item[] };
type Veiculo = { id?: string; placa?: string; marcaModelo?: string; anoModelo?: string };
type Vinculo = { veiculoId?: string; parceiroId?: string };
type Parceiro = { id?: string; nome?: string };
type InfoPlaca = { modelo: string; parceiro: string };

const SEM_PARCEIRO = "Sem parceiro";

/** Ajustes manuais de parceiro por placa. Têm prioridade sobre o vínculo da API. */
const PARCEIRO_MANUAL: Record<string, string> = {
  IXT7I93: "Jonys",
  IWP5G63: "Luiz Paulo",
};

/** Placa antiga → placa atual (Mercosul). As passagens da antiga entram no veículo atual. */
const PLACA_ANTIGA: Record<string, string> = {
  QJB0883: "QJB0I83",
};

/** Placa do portal → placa de referência (considera a troca de placa). */
function placaReferencia(placa: string): string {
  const c = compactPlaca(placa);
  return PLACA_ANTIGA[c] ?? c;
}

function arquivoMaisRecente(): string {
  if (!fs.existsSync(CACHE_DIR)) throw new Error(`Pasta não existe: ${CACHE_DIR}`);
  const arquivos = fs
    .readdirSync(CACHE_DIR)
    .filter((n) => /^debitos-.*\.json$/.test(n))
    .map((n) => path.join(CACHE_DIR, n))
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  if (arquivos.length === 0) {
    throw new Error("Nenhum debitos-*.json em .cache/pedagio-digital. Rode lerDebitosPedagioCdp.ts primeiro.");
  }
  return arquivos[0]!;
}

function lista<T>(r: unknown): T[] {
  return Array.isArray(r) ? (r as T[]) : ((r as { items?: T[] } | null)?.items ?? []);
}

/** "2026-09-14T14:36:26" → Date local (sem fuso, como o portal informa). */
function dataIso(iso?: string): Date | null {
  const m = (iso ?? "").match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/);
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] ?? 0), Number(m[5] ?? 0));
}

/**
 * Modelo, parceiro e nome de cada placa, lidos da API; e a lista de placas
 * ativas da frota (para incluir na planilha os veículos sem débito).
 */
async function carregarInfoPorPlaca(): Promise<{ info: Map<string, InfoPlaca>; ativas: string[] }> {
  const [veicR, vincR, parcR] = await Promise.all([
    apiRequest<unknown>("GET", "/api/veiculos"),
    apiRequest<unknown>("GET", "/api/parceiros/vinculos"),
    apiRequest<unknown>("GET", "/api/parceiros"),
  ]);
  const nomeDoParceiro = new Map(lista<Parceiro>(parcR).map((p) => [p.id ?? "", p.nome?.trim() ?? ""]));
  const parceiroDoVeiculo = new Map(
    lista<Vinculo>(vincR).map((v) => [v.veiculoId ?? "", nomeDoParceiro.get(v.parceiroId ?? "") ?? ""]),
  );
  const info = new Map<string, InfoPlaca>();
  const ativas: string[] = [];
  for (const v of lista<Veiculo & { ativo?: boolean; tipoFrota?: string }>(veicR)) {
    const chave = compactPlaca(v.placa ?? "");
    if (!chave) continue;
    info.set(chave, {
      modelo: [v.marcaModelo, v.anoModelo].filter(Boolean).join(" ").trim(),
      parceiro: parceiroDoVeiculo.get(v.id ?? "") || "",
    });
    const tipoIncluido = v.tipoFrota === "locacao" || v.tipoFrota === "particular";
    if (v.ativo !== false && tipoIncluido) ativas.push(chave);
  }
  return { info, ativas };
}

/** Nome de aba válido no Excel: sem \ / ? * [ ] :, até 31 caracteres, único. */
function nomeDaAba(nome: string, usados: Set<string>): string {
  const base =
    nome.replace(/[\\/?*[\]:]/g, " ").replace(/\s+/g, " ").trim().slice(0, 31) || SEM_PARCEIRO;
  let candidato = base;
  let i = 2;
  while (usados.has(candidato.toLowerCase())) {
    const sufixo = ` (${i++})`;
    candidato = base.slice(0, 31 - sufixo.length) + sufixo;
  }
  usados.add(candidato.toLowerCase());
  return candidato;
}

function estiloCabecalho(row: ExcelJS.Row): void {
  row.font = { bold: true, color: { argb: "FFFFFFFF" } };
  row.fill = { type: "pattern", pattern: "solid", fgColor: { argb: AZUL } };
  row.alignment = { vertical: "middle", wrapText: true };
}

function preencherVermelho(row: ExcelJS.Row, colunas: number): void {
  for (let c = 1; c <= colunas; c++) {
    row.getCell(c).fill = { type: "pattern", pattern: "solid", fgColor: { argb: VERMELHO } };
  }
}

/** Nome curto usado nas mensagens do WhatsApp (não altera a planilha). */
const NOME_NA_MENSAGEM: Record<string, string> = {
  "Ana Claudia Pereira Lanzendorf": "Ana Claudia Lanzendorf",
};

function reais(valor: number): string {
  return `R$ ${valor.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function passagens(qtd: number): string {
  return `${qtd} ${qtd === 1 ? "passagem" : "passagens"}`;
}

/** "dd/mm/aa hh:mm" a partir da data do portal. */
function dataCurta(iso?: string): string {
  const d = dataIso(iso);
  if (!d) return "";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${String(d.getFullYear()).slice(2)} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function somar(lst: Item[]): { qtd: number; valor: number } {
  return { qtd: lst.length, valor: lst.reduce((s, i) => s + (i.valor ?? 0), 0) };
}

/**
 * Duas mensagens prontas para WhatsApp, sem parceiros sem débito:
 *   - resumo: por parceiro, uma linha por placa (passagens | valor) e subtotal;
 *   - detalhado: por placa, uma linha por passagem (data, praça, valor) e subtotais.
 */
function montarMensagens(
  porParceiro: Map<string, Map<string, Item[]>>,
  dataConsulta: string,
): { resumo: string; detalhado: string } {
  const parceiros = [...porParceiro.entries()]
    .map(([nome, porPlaca]) => ({
      nome: NOME_NA_MENSAGEM[nome] ?? nome,
      placas: [...porPlaca.entries()]
        .filter(([, l]) => l.length > 0)
        .sort(([a], [b]) => a.localeCompare(b)),
    }))
    .filter((p) => p.placas.length > 0)
    .sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));

  const todos = parceiros.flatMap((p) => p.placas.flatMap(([, l]) => l));
  const total = somar(todos);
  const cabecalho = [
    `*Débitos Pedágio - consulta ${dataConsulta}*`,
    `Total: *${passagens(total.qtd)}* | *${reais(total.valor)}*`,
  ];

  const resumo: string[] = [...cabecalho];
  const detalhado: string[] = [...cabecalho];

  for (const p of parceiros) {
    resumo.push("", `*${p.nome}*`);
    detalhado.push("", `*${p.nome}*`);

    for (const [placa, lst] of p.placas) {
      const t = somar(lst);
      resumo.push(`${placa}: ${passagens(t.qtd)} | ${reais(t.valor)}`);

      const antigas = [...new Set(lst.map((i) => compactPlaca(i.placa ?? "")))].filter((x) => x !== placa);
      const nota = antigas.length ? ` (antiga ${antigas.join(", ")})` : "";
      detalhado.push(`*${placa}*${nota}`);
      for (const i of lst) {
        detalhado.push(`${dataCurta(i.passagemEm)} - ${i.pracaNome ?? ""} - ${reais(i.valor ?? 0)}`);
      }
      detalhado.push(`Subtotal: ${passagens(t.qtd)} | ${reais(t.valor)}`);
    }

    if (p.placas.length > 1) {
      const sub = somar(p.placas.flatMap(([, l]) => l));
      const linha = `Subtotal ${p.nome}: ${passagens(sub.qtd)} | ${reais(sub.valor)}`;
      resumo.push(`Subtotal: ${passagens(sub.qtd)} | ${reais(sub.valor)}`);
      detalhado.push(linha);
    }
  }

  return { resumo: resumo.join("\n") + "\n", detalhado: detalhado.join("\n") + "\n" };
}

async function main(): Promise<void> {
  carregarEnvDoUsuario(ENV_API);

  const origem = process.argv[2] ? path.resolve(process.argv[2]) : arquivoMaisRecente();
  const bruto = JSON.parse(fs.readFileSync(origem, "utf8")) as { json?: { debitos?: Grupo[] } };
  const itens: Item[] = [];
  for (const g of bruto.json?.debitos ?? []) itens.push(...(g.itens ?? []));
  itens.sort((a, b) => (a.passagemEm ?? "").localeCompare(b.passagemEm ?? ""));

  const { info, ativas } = await carregarInfoPorPlaca();

  // parceiro → placa → passagens
  const porParceiro = new Map<string, Map<string, Item[]>>();
  const parceiroDaPlaca = (placa: string): string =>
    PARCEIRO_MANUAL[placa] || info.get(placa)?.parceiro || SEM_PARCEIRO;
  for (const it of itens) {
    const placa = placaReferencia(it.placa ?? "");
    const parceiro = parceiroDaPlaca(placa);
    if (!porParceiro.has(parceiro)) porParceiro.set(parceiro, new Map());
    const porPlaca = porParceiro.get(parceiro)!;
    if (!porPlaca.has(placa)) porPlaca.set(placa, []);
    porPlaca.get(placa)!.push(it);
  }

  // Veículos ativos sem nenhuma passagem em aberto: entram sem dados.
  const comDebito = new Set([...porParceiro.values()].flatMap((m) => [...m.keys()]));
  const semDebito = ativas.filter((p) => !comDebito.has(p));
  for (const placa of semDebito) {
    const parceiro = parceiroDaPlaca(placa);
    if (!porParceiro.has(parceiro)) porParceiro.set(parceiro, new Map());
    porParceiro.get(parceiro)!.set(placa, []);
  }
  const parceirosOrdenados = [...porParceiro.keys()].sort((a, b) => a.localeCompare(b, "pt-BR"));

  const wb = new ExcelJS.Workbook();
  wb.created = new Date();
  const usados = new Set<string>(["resumo"]);

  // --- Aba Resumo: total em valor e quantidade por veículo ---
  const resumo = wb.addWorksheet("Resumo");
  resumo.columns = [
    { header: "Parceiro", key: "parceiro", width: 24 },
    { header: "Placa", key: "placa", width: 12 },
    { header: "Modelo", key: "modelo", width: 34 },
    { header: "Passagens", key: "qtd", width: 12 },
    { header: "Valor total (R$)", key: "valor", width: 18, style: { numFmt: BRL } },
    { header: "Primeira passagem", key: "primeira", width: 18, style: { numFmt: DATA } },
    { header: "Última passagem", key: "ultima", width: 18, style: { numFmt: DATA } },
  ];
  estiloCabecalho(resumo.getRow(1));
  resumo.views = [{ state: "frozen", ySplit: 1 }];

  const linhasResumo: Array<{ parceiro: string; placa: string; itens: Item[] }> = [];
  for (const parceiro of parceirosOrdenados) {
    const porPlaca = porParceiro.get(parceiro)!;
    for (const placa of [...porPlaca.keys()].sort()) {
      linhasResumo.push({ parceiro, placa, itens: porPlaca.get(placa)! });
    }
  }
  for (const l of linhasResumo) {
    const datas = l.itens.map((i) => dataIso(i.passagemEm)).filter((d): d is Date => d !== null);
    resumo.addRow({
      parceiro: l.parceiro,
      placa: compactPlaca(l.placa),
      modelo: info.get(l.placa)?.modelo ?? "",
      qtd: l.itens.length,
      valor: l.itens.reduce((s, i) => s + (i.valor ?? 0), 0),
      primeira: datas.length ? datas[0] : null,
      ultima: datas.length ? datas[datas.length - 1] : null,
    });
  }
  const ultimaResumo = resumo.rowCount;
  if (ultimaResumo > 1) {
    const total = resumo.addRow({
      parceiro: "TOTAL",
      qtd: { formula: `SUM(D2:D${ultimaResumo})` },
      valor: { formula: `SUM(E2:E${ultimaResumo})` },
    });
    total.font = { bold: true };
    total.getCell("E").numFmt = BRL;
    resumo.autoFilter = { from: "A1", to: { row: ultimaResumo, column: 7 } };
  }
  const carimbo = new Date().toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" });
  resumo.addRow({});
  resumo.addRow({ parceiro: "Consultado em", placa: carimbo }).font = { italic: true };

  // --- Uma aba por parceiro: faixa por placa + passagens ---
  const cabecalhoParceiro = [
    "Passagem",
    "Praça",
    "Rodovia",
    "Sentido",
    "Concessionária",
    "Tipo",
    "Valor (R$)",
    "Status",
    "Vencida",
    "Pode pagar após vencimento",
    "ID",
  ];
  const larguras = [18, 34, 16, 10, 18, 12, 12, 22, 10, 18, 12];
  const NCOLS = cabecalhoParceiro.length;
  const COL_VALOR = 7;

  for (const parceiro of parceirosOrdenados) {
    const ws = wb.addWorksheet(nomeDaAba(parceiro, usados));
    larguras.forEach((w, i) => (ws.getColumn(i + 1).width = w));
    const porPlaca = porParceiro.get(parceiro)!;

    for (const placa of [...porPlaca.keys()].sort()) {
      const lstItens = porPlaca.get(placa)!;
      const modelo = info.get(placa)?.modelo ?? "";

      // Faixa de título: PLACA - MODELO, mesclada na largura da tabela.
      const titulo = ws.addRow([`${compactPlaca(placa)}${modelo ? ` - ${modelo}` : ""}`]);
      ws.mergeCells(titulo.number, 1, titulo.number, NCOLS);
      titulo.font = { bold: true, size: 12 };
      titulo.alignment = { vertical: "middle" };

      estiloCabecalho(ws.addRow(cabecalhoParceiro));

      // Veículo sem débito: só título e cabeçalho, sem dados nem subtotal.
      if (lstItens.length === 0) {
        ws.addRow([]);
        continue;
      }

      const inicioDados = ws.rowCount + 1;
      for (const it of lstItens) {
        const row = ws.addRow([
          dataIso(it.passagemEm),
          it.pracaNome ?? "",
          it.rodovia ?? "",
          it.sentido ?? "",
          it.concessionariaNome ?? "",
          it.tipoPassagem ?? "",
          it.valor ?? 0,
          it.status ?? "",
          it.vencida ? "Sim" : "Não",
          it.podePagarAposVencimento ? "Sim" : "Não",
          it.id ?? "",
        ]);
        row.getCell(1).numFmt = DATA;
        row.getCell(COL_VALOR).numFmt = BRL;
        if (it.vencida) preencherVermelho(row, NCOLS);
      }
      const fimDados = ws.rowCount;
      const subtotal = ws.addRow([
        `Total ${compactPlaca(placa)} (${lstItens.length})`,
        "", "", "", "", "",
        { formula: `SUM(G${inicioDados}:G${fimDados})` },
      ]);
      subtotal.font = { bold: true };
      subtotal.getCell(COL_VALOR).numFmt = BRL;
      ws.addRow([]);
    }
  }

  // --- Mensagens de WhatsApp (resumo e detalhado), salvas em .cache ---
  const dataConsulta = new Date().toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });
  const msgs = montarMensagens(porParceiro, dataConsulta);
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const arqResumo = path.join(CACHE_DIR, "mensagem-resumo.txt");
  const arqDetalhado = path.join(CACHE_DIR, "mensagem-detalhada.txt");
  fs.writeFileSync(arqResumo, msgs.resumo, "utf8");
  fs.writeFileSync(arqDetalhado, msgs.detalhado, "utf8");
  console.log(`Mensagens salvas: ${arqResumo} | ${arqDetalhado}`);

  // --- Salvar na pasta de destino (fallback se o arquivo estiver aberto no Excel) ---
  if (!fs.existsSync(PASTA_PLANILHA)) {
    throw new Error(`Pasta da planilha não existe: ${PASTA_PLANILHA}`);
  }
  const destino = path.join(PASTA_PLANILHA, NOME_PLANILHA);
  let salvo = destino;
  try {
    await wb.xlsx.writeFile(destino);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code !== "EBUSY" && code !== "EPERM") throw e;
    salvo = path.join(PASTA_PLANILHA, NOME_ALTERNATIVO);
    await wb.xlsx.writeFile(salvo);
  }

  const totalValor = itens.reduce((s, i) => s + (i.valor ?? 0), 0);
  const placas = new Set(itens.map((i) => placaReferencia(i.placa ?? ""))).size;
  console.log(`Planilha gerada: ${salvo}`);
  if (semDebito.length) console.log(`Sem débito: ${semDebito.join(", ")}`);
  const totalTexto = totalValor.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  console.log(
    `${itens.length} passagem(ns) | ${placas} placa(s) com débito | ${semDebito.length} sem débito | ${parceirosOrdenados.length} parceiro(s) | total ${totalTexto}`,
  );
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
});
