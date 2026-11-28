/**
 * Gera a planilha "Débitos Pedágio.xlsx" no mesmo formato da planilha de multas:
 *   - aba "Resumo": total em valor e quantidade de passagens por veículo;
 *   - uma aba por parceiro, com uma faixa de título por placa (PLACA - MODELO),
 *     cabeçalho azul e as passagens em aberto; linhas vencidas em vermelho.
 *
 * Lê o JSON salvo por lerDebitosPedagioCdp.ts e os dados de veículos, parceiros e
 * vínculos pela API Lanza (sem Postgres). Não acessa o portal. Se a API não
 * responder, usa "Contratos - frota.xlsx" como fallback (frota, modelo e parceiro).
 *
 * Também gera as duas mensagens de WhatsApp (resumo e detalhes) em
 * .cache/pedagio-digital/mensagem-resumo.txt e mensagem-detalhada.txt.
 *
 * Uso, a partir de lanza-locacoes-services:
 *   npx tsx scripts/planilhaDebitosPedagio.ts [arquivo.json] [--dry-run]
 * Sem argumento, usa o debitos-*.json mais recente.
 * --dry-run: não grava a planilha; só gera e mostra as duas mensagens.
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
type InfoPlaca = { modelo: string; marcaModelo: string; parceiro: string };

const SEM_PARCEIRO = "Sem parceiro";

/** Ajustes manuais de parceiro por placa. Têm prioridade sobre o vínculo da API. */
const PARCEIRO_MANUAL: Record<string, string> = {
  IXT7I93: "Jonys",
  IWP5G63: "Luiz",
};

/** Placa antiga → placa atual (Mercosul). As passagens da antiga entram no veículo atual. */
const PLACA_ANTIGA: Record<string, string> = {
  QJB0883: "QJB0I83",
  QHD7098: "QHD7A98",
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
async function carregarInfoDaApi(): Promise<{ info: Map<string, InfoPlaca>; ativas: string[] }> {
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
      marcaModelo: (v.marcaModelo ?? "").trim(),
      parceiro: parceiroDoVeiculo.get(v.id ?? "") || "",
    });
    const tipoIncluido = v.tipoFrota === "locacao" || v.tipoFrota === "particular";
    if (v.ativo !== false && tipoIncluido) ativas.push(chave);
  }
  return { info, ativas };
}

/** Planilha de contratos da frota (fallback quando a API Lanza não responde). */
const CAMINHO_CONTRATOS =
  process.env.CONTRATOS_FROTA_XLSX?.trim() || path.join(PASTA_PLANILHA, "Contratos - frota.xlsx");

function textoDaCelula(v: ExcelJS.CellValue): string {
  if (v == null) return "";
  if (typeof v === "object") {
    if ("richText" in v && Array.isArray(v.richText)) return v.richText.map((p) => p.text ?? "").join("");
    if ("text" in v && typeof v.text === "string") return v.text;
    if ("result" in v && v.result != null) return textoDaCelula(v.result as ExcelJS.CellValue);
    return "";
  }
  return String(v);
}

/** Frota, modelo e parceiro a partir de "Contratos - frota.xlsx" (contrato com início mais recente por placa). */
async function carregarInfoDoContrato(): Promise<{ info: Map<string, InfoPlaca>; ativas: string[] }> {
  if (!fs.existsSync(CAMINHO_CONTRATOS)) {
    throw new Error(`Planilha de contratos não encontrada: ${CAMINHO_CONTRATOS}`);
  }
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(CAMINHO_CONTRATOS);
  const ws = wb.worksheets[0];
  if (!ws) throw new Error("Planilha de contratos sem abas.");

  const col: Record<string, number> = {};
  ws.getRow(1).eachCell((c, n) => {
    col[textoDaCelula(c.value).trim().toLowerCase()] = n;
  });
  const cPlaca = col["placa"];
  const cParceiro = col["parceiro"];
  const cModelo = col["marca/modelo"];
  const cInicio = col["início"] ?? col["inicio"];
  const cSituacao = col["situação"] ?? col["situacao"];
  if (!cPlaca || !cParceiro) throw new Error('Planilha de contratos sem colunas "Placa" e "Parceiro".');

  const info = new Map<string, InfoPlaca>();
  const inicios = new Map<string, number>();
  const situacoes = new Map<string, string>();
  for (let r = 2; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    const placa = compactPlaca(textoDaCelula(row.getCell(cPlaca).value));
    const parceiro = textoDaCelula(row.getCell(cParceiro).value).trim();
    if (!placa || !parceiro) continue;
    const vInicio = cInicio ? row.getCell(cInicio).value : null;
    let inicio = 0;
    if (vInicio instanceof Date) {
      inicio = vInicio.getTime();
    } else {
      const m = textoDaCelula(vInicio).match(/^(\d{2})\/(\d{2})\/(\d{4})/);
      if (m) inicio = new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1])).getTime();
    }
    if (info.has(placa) && inicio < (inicios.get(placa) ?? 0)) continue;
    const modelo = cModelo ? textoDaCelula(row.getCell(cModelo).value).trim() : "";
    info.set(placa, { modelo, marcaModelo: modelo, parceiro });
    inicios.set(placa, inicio);
    situacoes.set(placa, cSituacao ? textoDaCelula(row.getCell(cSituacao).value).trim() : "ativo");
  }
  const ativas = [...info.keys()].filter((p) => /^ativo$/i.test(situacoes.get(p) ?? ""));
  return { info, ativas };
}

/**
 * Frota, modelo e parceiro: sempre pela API Lanza Locações. A planilha de contratos
 * só entra como fallback se a API não responder.
 */
async function carregarInfoPorPlaca(): Promise<{ info: Map<string, InfoPlaca>; ativas: string[] }> {
  try {
    return await carregarInfoDaApi();
  } catch (e) {
    const motivo = e instanceof Error ? e.message : String(e);
    console.warn(`API Lanza indisponível (${motivo}). Usando fallback: ${CAMINHO_CONTRATOS}`);
    return await carregarInfoDoContrato();
  }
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

function reais(valor: number): string {
  return `R$ ${valor.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function passagens(qtd: number): string {
  return `${qtd} ${qtd === 1 ? "pedágio" : "pedágios"}`;
}

/** "dd/mm/aa hh:mm" a partir da data do portal. */
function dataCurta(iso?: string): string {
  const d = dataIso(iso);
  if (!d) return "";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${String(d.getFullYear()).slice(2)} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** "PEUGEOT/2008 STYLE EAT6" → "Peugeot 2008"; "VW/NOVO GOL TL" → "VW Gol". */
function modeloCurto(marcaModelo: string): string {
  const [marcaRaw = "", ...resto] = marcaModelo.split("/");
  const marca = marcaRaw.trim();
  const marcaTxt = marca.length <= 2 ? marca.toUpperCase() : marca.charAt(0).toUpperCase() + marca.slice(1).toLowerCase();
  const palavras = resto.join("/").trim().split(/\s+/).filter((w) => w && w.toUpperCase() !== "NOVO");
  const primeira = palavras[0] ?? "";
  const modeloTxt = /\d/.test(primeira)
    ? primeira
    : primeira.charAt(0).toUpperCase() + primeira.slice(1).toLowerCase();
  return [marcaTxt, modeloTxt].filter(Boolean).join(" ");
}

/** Ícone e texto do status do pedágio, no mesmo padrão do modelo de infrações. */
function statusPedagio(i: Item): string {
  if (i.status === "AGUARDANDO_PAGAMENTO") {
    return `⚠️ ${i.vencida ? "Vencido - " : ""}Aguardando pagamento`;
  }
  return i.status ?? "";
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
  info: Map<string, InfoPlaca>,
  dataConsulta: string,
): { resumo: string; detalhado: string } {
  const parceiros = [...porParceiro.entries()]
    .map(([nome, porPlaca]) => ({
      nome,
      placas: [...porPlaca.entries()]
        .filter(([, l]) => l.length > 0)
        .sort(([a], [b]) => a.localeCompare(b)),
    }))
    .filter((p) => p.placas.length > 0)
    .sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));

  const todos = parceiros.flatMap((p) => p.placas.flatMap(([, l]) => l));
  const total = somar(todos);
  const cabecalho = [
    `*Detalhes Débitos Pedágio - consulta ${dataConsulta}*`,
    `Total: *${passagens(total.qtd)}* | *${reais(total.valor)}*`,
  ];

  // Resumo no padrão das infrações: uma seção por status, uma linha por veículo.
  const resumo: string[] = [`*Resumo Débitos Pedágio - consulta ${dataConsulta}*`, "", "*Aguardando pagamento:*"];
  const detalhado: string[] = [...cabecalho];

  for (const p of parceiros) {
    detalhado.push("", `*${p.nome}*`);

    for (const [placa, lst] of p.placas) {
      const t = somar(lst);
      resumo.push(`⚠️ ${p.nome} - ${placa} - ${passagens(t.qtd)} - ${reais(t.valor)}`);
    }

    // Detalhado: por placa ("PLACA - Marca Modelo"), passagens em ordem de data, e um subtotal por parceiro.
    for (const [placa, lst] of p.placas) {
      detalhado.push(`${placa} - ${modeloCurto(info.get(placa)?.marcaModelo ?? "")}`);
      for (const i of [...lst].sort((a, b) => (a.passagemEm ?? "").localeCompare(b.passagemEm ?? ""))) {
        detalhado.push(`Data: ${dataCurta(i.passagemEm)}`);
        detalhado.push(`Local: ${i.pracaNome ?? ""}`);
        detalhado.push(`Valor: ${reais(i.valor ?? 0)}`);
        detalhado.push(`Status pedágio: ${statusPedagio(i)}`);
      }
    }
    const subDet = somar(p.placas.flatMap(([, l]) => l));
    detalhado.push(`Subtotal: ${passagens(subDet.qtd)} | ${reais(subDet.valor)}`);
  }

  return { resumo: resumo.join("\n") + "\n", detalhado: detalhado.join("\n") + "\n" };
}

async function main(): Promise<void> {
  carregarEnvDoUsuario(ENV_API);

  const posicionais = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  const origem = posicionais[0] ? path.resolve(posicionais[0]) : arquivoMaisRecente();
  const bruto = JSON.parse(fs.readFileSync(origem, "utf8")) as { json?: { debitos?: Grupo[] } };
  const itens: Item[] = [];
  for (const g of bruto.json?.debitos ?? []) itens.push(...(g.itens ?? []));
  itens.sort((a, b) => (a.passagemEm ?? "").localeCompare(b.passagemEm ?? ""));

  const { info, ativas } = await carregarInfoPorPlaca();

  // Veículo inativo (ou de venda) fica fora da planilha e das mensagens.
  const ativasSet = new Set(ativas);
  const foraDaFrota = new Set<string>();
  const itensFrota = itens.filter((it) => {
    const placa = placaReferencia(it.placa ?? "");
    if (ativasSet.has(placa)) return true;
    foraDaFrota.add(placa);
    return false;
  });
  if (foraDaFrota.size > 0) {
    console.log(`Ignoradas (veículo inativo ou fora da frota): ${[...foraDaFrota].sort().join(", ")}`);
  }

  // parceiro → placa → passagens
  const porParceiro = new Map<string, Map<string, Item[]>>();
  const parceiroDaPlaca = (placa: string): string =>
    PARCEIRO_MANUAL[placa] || info.get(placa)?.parceiro || SEM_PARCEIRO;
  for (const it of itensFrota) {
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
  // (Com --dry-run, a planilha não é gravada e as mensagens são só impressas.)
  const dataConsulta = new Date().toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });
  const msgs = montarMensagens(porParceiro, info, dataConsulta);
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const arqResumo = path.join(CACHE_DIR, "mensagem-resumo.txt");
  const arqDetalhado = path.join(CACHE_DIR, "mensagem-detalhada.txt");
  fs.writeFileSync(arqResumo, msgs.resumo, "utf8");
  fs.writeFileSync(arqDetalhado, msgs.detalhado, "utf8");
  console.log(`Mensagens salvas: ${arqResumo} | ${arqDetalhado}`);

  if (process.argv.includes("--dry-run")) {
    console.log("\n--- RESUMO ---\n" + msgs.resumo);
    console.log("--- DETALHADO ---\n" + msgs.detalhado);
    console.log("Dry-run: planilha não gravada.");
    return;
  }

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

  const totalValor = itensFrota.reduce((s, i) => s + (i.valor ?? 0), 0);
  const placas = new Set(itensFrota.map((i) => placaReferencia(i.placa ?? ""))).size;
  console.log(`Planilha gerada: ${salvo}`);
  if (semDebito.length) console.log(`Sem débito: ${semDebito.join(", ")}`);
  const totalTexto = totalValor.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  console.log(
    `${itensFrota.length} passagem(ns) | ${placas} placa(s) com débito | ${semDebito.length} sem débito | ${parceirosOrdenados.length} parceiro(s) | total ${totalTexto}`,
  );
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
});
