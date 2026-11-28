/**
 * Planilha de débitos de estacionamento (ACT / avisos), no mesmo formato da planilha de multas:
 *
 *   G:\My Drive\Lanza Locações\Débitos estacionamento.xlsx
 *
 *   - Aba "Resumo": quantidade e total (R$) por veículo, com total geral.
 *   - Uma aba por parceiro: um bloco por placa (banner "PLACA - MODELO" + tabela de avisos).
 *
 * Os dados ficam num JSON local (chave = placa + data da notificação ao minuto), então
 * consultar de novo (app ou web) atualiza a linha e não duplica. A planilha é reescrita
 * inteira a cada gravação a partir desse JSON.
 *
 * Parceiro e modelo vêm da API Lanza (veículos, parceiros e vínculos). A planilha
 * "Contratos - frota.xlsx" (contrato com início mais recente) é só o fallback: preenche o que
 * a API não tiver, ou tudo se a API estiver fora.
 */
import ExcelJS from "exceljs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const PASTA_DRIVE = path.join("G:\\My Drive", "Lanza Locações");

export const CAMINHO_PLANILHA_ESTACIONAMENTO =
  process.env.PLANILHA_ESTACIONAMENTO_XLSX?.trim() || path.join(PASTA_DRIVE, "Débitos estacionamento.xlsx");

export const CAMINHO_DADOS_ESTACIONAMENTO =
  process.env.PLANILHA_ESTACIONAMENTO_DADOS?.trim() ||
  path.join(os.homedir(), ".lanza-debitos", "estacionamento.json");

const CAMINHO_CONTRATOS =
  process.env.CONTRATOS_FROTA_XLSX?.trim() || path.join(PASTA_DRIVE, "Contratos - frota.xlsx");

const CABECALHO_DETALHE = [
  "Data da notificação",
  "Cidade",
  "Valor (R$)",
  "Status",
  "Prazo para regularização",
  "Motivo",
  "Veículo",
  "Origem",
  "Id",
  "Consultado em",
];

export type LinhaDebito = {
  placa: string;
  cidade: string;
  /** Data/hora da notificação (já convertida). Se não der para ler, fica null e usa dataTexto. */
  dataNotificacao: Date | null;
  dataTexto: string;
  /** null = não informado pela fonte (não sobrescreve valor já salvo). */
  valor: number | null;
  status: string;
  prazo: string;
  motivo: string;
  veiculo: string;
  origem: "App" | "Web";
  id: string;
};

type Registro = {
  placa: string;
  cidade: string;
  dataNotificacao: string | null;
  dataTexto: string;
  valor: number | null;
  status: string;
  prazo: string;
  motivo: string;
  veiculo: string;
  origem: "App" | "Web";
  id: string;
  consultadoEm: string;
};

type Contrato = {
  parceiro: string;
  modelo: string;
  inicio: number;
  /** Situação do contrato mais recente (só para a planilha de contratos). */
  situacao?: string;
  /** Placa como está na fonte (com hífen, se tiver). */
  placaOriginal?: string;
};

export type ResultadoGravacao = { novos: number; atualizados: number; caminho: string };

function placaCompacta(p: string): string {
  return p.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
}

/** Lê "03/11/2025 - 16:21:10" ou "9/10/2026 - 12:51:01" (horário de Brasília). */
export function parseDataBr(s: string): Date | null {
  const m = s.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})\s*-?\s*(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return null;
  const [, dd, mm, yyyy, hh, mi, ss = "00"] = m;
  const d = new Date(
    `${yyyy}-${mm.padStart(2, "0")}-${dd.padStart(2, "0")}T${hh.padStart(2, "0")}:${mi}:${ss}-03:00`,
  );
  return Number.isNaN(d.getTime()) ? null : d;
}

function chaveDe(placa: string, dataIso: string | null, texto: string): string {
  const minuto = dataIso ? dataIso.slice(0, 16) : texto.replace(/\D/g, "").slice(0, 12);
  return `${placaCompacta(placa)}|${minuto}`;
}

function textoCelula(v: ExcelJS.CellValue): string {
  if (v == null) return "";
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "object") {
    if ("richText" in v && Array.isArray(v.richText)) return v.richText.map((p) => p.text ?? "").join("");
    if ("text" in v && typeof v.text === "string") return v.text;
    if ("result" in v && v.result != null) return textoCelula(v.result as ExcelJS.CellValue);
    return "";
  }
  return String(v);
}

function dataDaCelula(v: ExcelJS.CellValue): number {
  if (v instanceof Date) return v.getTime();
  const d = parseDataBr(textoCelula(v));
  return d ? d.getTime() : 0;
}

/** Contrato mais recente por placa: parceiro e modelo. */
async function carregarContratos(): Promise<Map<string, Contrato>> {
  const mapa = new Map<string, Contrato>();
  if (!fs.existsSync(CAMINHO_CONTRATOS)) return mapa;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(CAMINHO_CONTRATOS);
  const ws = wb.worksheets[0];
  if (!ws) return mapa;

  const header = ws.getRow(1);
  const col: Record<string, number> = {};
  header.eachCell((c, n) => {
    col[textoCelula(c.value).trim().toLowerCase()] = n;
  });
  const cPlaca = col["placa"];
  const cParceiro = col["parceiro"];
  const cModelo = col["marca/modelo"];
  const cInicio = col["início"] ?? col["inicio"];
  const cSituacao = col["situação"] ?? col["situacao"];
  if (!cPlaca || !cParceiro) return mapa;

  for (let r = 2; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    const placaOriginal = textoCelula(row.getCell(cPlaca).value).trim();
    const placa = placaCompacta(placaOriginal);
    const parceiro = textoCelula(row.getCell(cParceiro).value).trim();
    if (!placa || !parceiro) continue;
    const inicio = cInicio ? dataDaCelula(row.getCell(cInicio).value) : 0;
    const atual = mapa.get(placa);
    if (!atual || inicio >= atual.inicio) {
      mapa.set(placa, {
        parceiro,
        modelo: cModelo ? textoCelula(row.getCell(cModelo).value).trim() : "",
        inicio,
        situacao: cSituacao ? textoCelula(row.getCell(cSituacao).value).trim() : "",
        placaOriginal,
      });
    }
  }
  return mapa;
}

/** Fallback da frota: placas cujo contrato mais recente está "ativo" em "Contratos - frota.xlsx". */
export async function frotaAtivaDosContratos(): Promise<string[]> {
  const mapa = await carregarContratos();
  return [...mapa.values()]
    .filter((c) => (c.situacao ?? "").toLowerCase() === "ativo")
    .map((c) => c.placaOriginal ?? "")
    .filter((p) => p.length > 0);
}

type InfoApi = { parceiro: string; modelo: string };

function itensDaApi(r: unknown): Record<string, unknown>[] {
  if (Array.isArray(r)) return r as Record<string, unknown>[];
  const o = r as { items?: unknown; data?: unknown } | null;
  if (Array.isArray(o?.items)) return o.items as Record<string, unknown>[];
  if (Array.isArray(o?.data)) return o.data as Record<string, unknown>[];
  return [];
}

/** Veículos, parceiros e vínculos da API Lanza: parceiro e modelo por placa (compacta). */
async function carregarVeiculosParceirosApi(): Promise<Map<string, InfoApi>> {
  const { apiRequest } = await import("./apiLanza.js");
  const [veiculos, parceiros, vinculos] = await Promise.all([
    apiRequest<unknown>("GET", "/api/veiculos"),
    apiRequest<unknown>("GET", "/api/parceiros"),
    apiRequest<unknown>("GET", "/api/parceiros/vinculos"),
  ]);
  const nomeDoParceiro = new Map<string, string>();
  for (const p of itensDaApi(parceiros)) nomeDoParceiro.set(String(p.id), String(p.nome ?? "").trim());
  const parceiroDoVeiculo = new Map<string, string>();
  for (const v of itensDaApi(vinculos)) {
    if (!parceiroDoVeiculo.has(String(v.veiculoId))) parceiroDoVeiculo.set(String(v.veiculoId), String(v.parceiroId));
  }
  const mapa = new Map<string, InfoApi>();
  for (const v of itensDaApi(veiculos)) {
    const placa = placaCompacta(String(v.placa ?? ""));
    if (!placa) continue;
    mapa.set(placa, {
      parceiro: nomeDoParceiro.get(parceiroDoVeiculo.get(String(v.id)) ?? "") ?? "",
      modelo: String(v.marcaModelo ?? "").trim(),
    });
  }
  return mapa;
}

let cacheVeiculosParceiros: Promise<Map<string, Contrato>> | null = null;

/**
 * Parceiro e modelo por placa. A API Lanza é a fonte; a planilha de contratos só preenche
 * o que a API não tiver (ou tudo, se a API estiver fora). Uma leitura por execução.
 */
function carregarVeiculosParceiros(): Promise<Map<string, Contrato>> {
  cacheVeiculosParceiros ??= (async () => {
    let mapa = new Map<string, Contrato>();
    try {
      mapa = await carregarContratos();
    } catch {
      // Sem a planilha de contratos, só a API.
    }
    try {
      const api = await carregarVeiculosParceirosApi();
      for (const [placa, info] of api) {
        const base = mapa.get(placa);
        mapa.set(placa, {
          parceiro: info.parceiro || base?.parceiro || "",
          modelo: info.modelo || base?.modelo || "",
          inicio: base?.inicio ?? 0,
          situacao: base?.situacao,
          placaOriginal: base?.placaOriginal,
        });
      }
    } catch (e) {
      console.log(
        `Aviso: não consegui ler veículos e parceiros da API Lanza (${e instanceof Error ? e.message : String(e)}). Usando a planilha de contratos.`,
      );
    }
    return mapa;
  })();
  return cacheVeiculosParceiros;
}

function lerDados(): Registro[] {
  if (!fs.existsSync(CAMINHO_DADOS_ESTACIONAMENTO)) return [];
  return JSON.parse(fs.readFileSync(CAMINHO_DADOS_ESTACIONAMENTO, "utf8")) as Registro[];
}

function gravarDados(registros: Registro[]): void {
  fs.mkdirSync(path.dirname(CAMINHO_DADOS_ESTACIONAMENTO), { recursive: true });
  fs.writeFileSync(CAMINHO_DADOS_ESTACIONAMENTO, JSON.stringify(registros, null, 2), "utf8");
}

/** Nome de aba válido no Excel (máx. 31 caracteres, sem []:*?/\). */
function nomeDeAba(nome: string): string {
  return nome.replace(/[\[\]:*?/\\]/g, " ").replace(/\s+/g, " ").trim().slice(0, 31) || "Sem nome";
}

/**
 * Grava (ou atualiza) as linhas de débito, atualiza o JSON e reescreve a planilha.
 * Regra de valor: se a fonte não trouxe valor (null ou 0), mantém o valor já salvo.
 */
export async function gravarDebitosEstacionamento(linhas: LinhaDebito[]): Promise<ResultadoGravacao> {
  const registros = lerDados();
  const indice = new Map<string, number>();
  registros.forEach((r, i) => {
    indice.set(chaveDe(r.placa, r.dataNotificacao, r.dataTexto), i);
  });

  const agora = new Date().toISOString();
  let novos = 0;
  let atualizados = 0;

  for (const l of linhas) {
    const dataIso = l.dataNotificacao ? l.dataNotificacao.toISOString() : null;
    const chave = chaveDe(l.placa, dataIso, l.dataTexto);
    const valorNovo = l.valor != null && l.valor > 0 ? l.valor : null;
    const i = indice.get(chave);

    if (i != null) {
      atualizados++;
      const r = registros[i];
      registros[i] = {
        ...r,
        cidade: l.cidade || r.cidade,
        valor: valorNovo ?? r.valor,
        status: l.status || r.status,
        prazo: l.prazo || r.prazo,
        motivo: l.motivo || r.motivo,
        veiculo: l.veiculo || r.veiculo,
        origem: l.origem,
        id: l.id || r.id,
        consultadoEm: agora,
      };
    } else {
      novos++;
      indice.set(chave, registros.length);
      registros.push({
        placa: placaCompacta(l.placa),
        cidade: l.cidade,
        dataNotificacao: dataIso,
        dataTexto: l.dataTexto,
        valor: valorNovo,
        status: l.status,
        prazo: l.prazo,
        motivo: l.motivo,
        veiculo: l.veiculo,
        origem: l.origem,
        id: l.id,
        consultadoEm: agora,
      });
    }
  }

  gravarDados(registros);
  const contratos = await carregarVeiculosParceiros();
  const caminho = await gerarPlanilha(registros, contratos);
  return { novos, atualizados, caminho };
}

/** Reescreve a planilha inteira a partir dos registros. */
async function gerarPlanilha(registros: Registro[], contratos: Map<string, Contrato>): Promise<string> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "Lanza Locações";

  const parceiroDe = (placa: string) => contratos.get(placa)?.parceiro || "Sem parceiro";
  const modeloDe = (placa: string, veiculo: string) => contratos.get(placa)?.modelo || veiculo || "";

  const porPlaca = new Map<string, Registro[]>();
  for (const r of registros) {
    const p = placaCompacta(r.placa);
    const lista = porPlaca.get(p) ?? [];
    lista.push(r);
    porPlaca.set(p, lista);
  }

  const placas = [...porPlaca.keys()].sort(
    (a, b) => parceiroDe(a).localeCompare(parceiroDe(b), "pt-BR") || a.localeCompare(b),
  );

  // Aba Resumo: quantidade e total por veículo.
  const resumo = wb.addWorksheet("Resumo");
  resumo.addRow(["Parceiro", "Placa", "Modelo", "Quantidade", "Valor total (R$)"]);
  resumo.getRow(1).font = { bold: true };
  resumo.columns = [{ width: 18 }, { width: 12 }, { width: 30 }, { width: 12 }, { width: 18 }];
  for (const p of placas) {
    const lista = porPlaca.get(p) ?? [];
    const total = lista.reduce((s, r) => s + (r.valor ?? 0), 0);
    const row = resumo.addRow([parceiroDe(p), p, modeloDe(p, lista[0]?.veiculo ?? ""), lista.length, total]);
    row.getCell(5).numFmt = '"R$" #,##0.00';
  }
  if (placas.length) {
    const ultima = placas.length + 1;
    const total = resumo.addRow([
      "Total",
      "",
      "",
      { formula: `SUM(D2:D${ultima})` },
      { formula: `SUM(E2:E${ultima})` },
    ]);
    total.font = { bold: true };
    total.getCell(5).numFmt = '"R$" #,##0.00';
  }

  // Uma aba por parceiro, com um bloco por placa.
  const porParceiro = new Map<string, string[]>();
  for (const p of placas) {
    const nome = parceiroDe(p);
    const lista = porParceiro.get(nome) ?? [];
    lista.push(p);
    porParceiro.set(nome, lista);
  }

  for (const [parceiro, lista] of [...porParceiro.entries()].sort((a, b) => a[0].localeCompare(b[0], "pt-BR"))) {
    const ws = wb.addWorksheet(nomeDeAba(parceiro));
    ws.columns = [
      { width: 18 },
      { width: 14 },
      { width: 14 },
      { width: 12 },
      { width: 22 },
      { width: 40 },
      { width: 12 },
      { width: 9 },
      { width: 18 },
      { width: 18 },
    ];
    let linha = 1;
    for (const p of lista) {
      const itens = [...(porPlaca.get(p) ?? [])].sort(
        (a, b) => dataOrdem(a) - dataOrdem(b),
      );
      const modelo = modeloDe(p, itens[0]?.veiculo ?? "");

      ws.mergeCells(linha, 1, linha, CABECALHO_DETALHE.length);
      const banner = ws.getCell(linha, 1);
      banner.value = `${p}${modelo ? ` - ${modelo}` : ""}`;
      banner.font = { bold: true, color: { argb: "FFFFFFFF" } };
      banner.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1F4E78" } };
      linha++;

      const cab = ws.getRow(linha);
      cab.values = CABECALHO_DETALHE;
      cab.font = { bold: true };
      linha++;

      for (const r of itens) {
        const row = ws.getRow(linha);
        const data = r.dataNotificacao ? new Date(r.dataNotificacao) : r.dataTexto;
        row.getCell(1).value = data;
        row.getCell(1).numFmt = "dd/mm/yyyy hh:mm";
        row.getCell(2).value = r.cidade;
        row.getCell(3).value = r.valor ?? null;
        row.getCell(3).numFmt = '"R$" #,##0.00';
        row.getCell(4).value = r.status;
        row.getCell(5).value = r.prazo;
        row.getCell(6).value = r.motivo;
        row.getCell(7).value = r.veiculo;
        row.getCell(8).value = r.origem;
        row.getCell(9).value = r.id;
        row.getCell(10).value = new Date(r.consultadoEm);
        row.getCell(10).numFmt = "dd/mm/yyyy hh:mm";
        linha++;
      }
      linha++; // linha em branco entre placas
    }
  }

  fs.mkdirSync(path.dirname(CAMINHO_PLANILHA_ESTACIONAMENTO), { recursive: true });
  try {
    await wb.xlsx.writeFile(CAMINHO_PLANILHA_ESTACIONAMENTO);
    return CAMINHO_PLANILHA_ESTACIONAMENTO;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new Error(
      `Não consegui salvar ${CAMINHO_PLANILHA_ESTACIONAMENTO}: ${msg}. Feche a planilha se ela estiver aberta no Excel.`,
    );
  }
}

function dataOrdem(r: Registro): number {
  if (r.dataNotificacao) return new Date(r.dataNotificacao).getTime();
  return parseDataBr(r.dataTexto)?.getTime() ?? 0;
}

// ── Mensagens de WhatsApp (resumo e detalhes) ─────────────────────────────────
// Modelos em scripts/modelos/mensagem-resumo-estacionamento.md e
// scripts/modelos/mensagem-detalhes-estacionamento.md.

export type AvisoMensagem = {
  placa: string;
  cidade: string;
  dataNotificacao: Date | null;
  dataTexto: string;
  /** null ou 0 = valor não informado. */
  valor: number | null;
  /** Vazio vale "Em aberto". */
  status: string;
};

const ICONE_STATUS: Record<string, string> = {
  "Em aberto": "⚠️",
  "ACT não pode ser regularizado": "🚫",
};
const ORDEM_STATUS = ["Em aberto", "ACT não pode ser regularizado"];

const FMT_MOEDA = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });

function moeda(v: number): string {
  return FMT_MOEDA.format(v).replace(/\u00a0/g, " ");
}

function partesBrasilia(d: Date): Record<string, string> {
  const partes = new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(d);
  const o: Record<string, string> = {};
  for (const p of partes) o[p.type] = p.value;
  return o;
}

function dataCurta(d: Date): string {
  const p = partesBrasilia(d);
  return `${p.day}/${p.month}/${p.year}`;
}

/** "dd/mm/aaaa - HH:mm:ss" em horário de Brasília (não o UTC gravado na planilha). */
function dataHoraMensagem(a: AvisoMensagem): string {
  if (a.dataNotificacao) {
    const p = partesBrasilia(a.dataNotificacao);
    return `${p.day}/${p.month}/${p.year} - ${p.hour}:${p.minute}:${p.second}`;
  }
  return a.dataTexto.trim() || "data não informada";
}

function cidadeMensagem(cidade: string): string {
  const c = cidade.trim();
  if (!c) return "não informado";
  return c.toLowerCase().replace(/(^|\s)\S/g, (s) => s.toUpperCase());
}

/** "FORD/FOCUS SE 1.6 SEDAN GNV" → "Focus"; "VW/NOVO GOL TL MBV" → "Gol". */
function modeloCurto(modelo: string): string {
  const depois = modelo.includes("/") ? modelo.split("/").slice(1).join("/") : modelo;
  const palavras = depois.trim().split(/\s+/).filter(Boolean);
  const uteis = palavras[0]?.toUpperCase() === "NOVO" && palavras.length > 1 ? palavras.slice(1) : palavras;
  const p = uteis[0] ?? "";
  return p ? p.charAt(0).toUpperCase() + p.slice(1).toLowerCase() : "";
}

function qtdTexto(n: number): string {
  return `${n} ${n === 1 ? "estacionamento" : "estacionamentos"}`;
}

/**
 * Gera as duas mensagens (resumo e detalhes) a partir dos avisos desta consulta.
 * Parceiro e modelo vêm da API Lanza (fallback: "Contratos - frota.xlsx"), como na planilha.
 */
export async function gerarMensagensEstacionamento(
  avisos: AvisoMensagem[],
  consulta: Date = new Date(),
): Promise<{ resumo: string; detalhes: string }> {
  // API Lanza primeiro; a planilha de contratos só completa o que faltar.
  const contratos = await carregarVeiculosParceiros();
  const data = dataCurta(consulta);
  const infoDe = (placa: string) => {
    const c = contratos.get(placaCompacta(placa));
    return { parceiro: c?.parceiro || "Sem parceiro", modelo: c ? modeloCurto(c.modelo) : "" };
  };
  const statusDe = (a: AvisoMensagem) => a.status.trim() || "Em aberto";
  const totalDe = (lista: AvisoMensagem[]) => lista.reduce((s, a) => s + (a.valor ?? 0), 0);
  const ordemVeiculo = (a: string, b: string) =>
    infoDe(a).parceiro.localeCompare(infoDe(b).parceiro, "pt-BR") || a.localeCompare(b);

  const agrupar = (lista: AvisoMensagem[]) => {
    const m = new Map<string, AvisoMensagem[]>();
    for (const a of lista) {
      const p = placaCompacta(a.placa);
      m.set(p, [...(m.get(p) ?? []), a]);
    }
    return m;
  };

  // Resumo: uma seção por status, uma linha por veículo.
  const resumo = [`*Resumo Débitos Estacionamento - consulta ${data}*`];
  if (avisos.length === 0) {
    resumo.push("", "Nenhum estacionamento em aberto.");
  } else {
    const presentes = [...new Set(avisos.map(statusDe))].sort((a, b) => {
      const ia = ORDEM_STATUS.indexOf(a);
      const ib = ORDEM_STATUS.indexOf(b);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b, "pt-BR");
    });
    for (const st of presentes) {
      resumo.push("", `*${st}:*`);
      const porPlaca = agrupar(avisos.filter((a) => statusDe(a) === st));
      for (const placa of [...porPlaca.keys()].sort(ordemVeiculo)) {
        const lista = porPlaca.get(placa) ?? [];
        resumo.push(
          `${ICONE_STATUS[st] ?? "❔"} ${infoDe(placa).parceiro} - ${placa} - ${qtdTexto(lista.length)} - ${moeda(totalDe(lista))}`,
        );
      }
    }
  }

  // Detalhes: um bloco por veículo, um aviso por vez, com o total ao fim.
  const detalhes = [`*Detalhes Débitos Estacionamento - consulta ${data}*`];
  if (avisos.length === 0) {
    detalhes.push("", "Nenhum estacionamento em aberto.");
  } else {
    const porPlaca = agrupar(avisos);
    for (const placa of [...porPlaca.keys()].sort(ordemVeiculo)) {
      const { parceiro, modelo } = infoDe(placa);
      const lista = [...(porPlaca.get(placa) ?? [])].sort((a, b) => {
        const da = a.dataNotificacao?.getTime() ?? parseDataBr(a.dataTexto)?.getTime() ?? 0;
        const db = b.dataNotificacao?.getTime() ?? parseDataBr(b.dataTexto)?.getTime() ?? 0;
        return da - db;
      });
      detalhes.push("", `*${parceiro}*`, `${placa}${modelo ? ` - ${modelo}` : ""}`);
      for (const a of lista) {
        detalhes.push(
          "",
          `Data: ${dataHoraMensagem(a)}`,
          `Local: ${cidadeMensagem(a.cidade)}`,
          `Valor: ${a.valor != null && a.valor > 0 ? moeda(a.valor) : "sem valor informado"}`,
          `Status: ${ICONE_STATUS[statusDe(a)] ?? "❔"} ${statusDe(a)}`,
        );
      }
      detalhes.push("", `Total: ${qtdTexto(lista.length)} | ${moeda(totalDe(lista))}`);
    }
  }

  return { resumo: resumo.join("\n"), detalhes: detalhes.join("\n") };
}

/**
 * Gera e mostra as duas mensagens (resumo e detalhes). No modo normal também salva em .txt;
 * no dry-run só mostra (nada é gravado).
 */
export async function emitirMensagensEstacionamento(avisos: AvisoMensagem[], dryRun: boolean): Promise<void> {
  const { resumo, detalhes } = await gerarMensagensEstacionamento(avisos);
  console.log("\n===== MENSAGEM 1: RESUMO =====");
  console.log(resumo);
  console.log("\n===== MENSAGEM 2: DETALHES =====");
  console.log(detalhes);
  if (dryRun) {
    console.log("\nDry-run: mensagens só mostradas, nada gravado.");
    return;
  }
  try {
    const caminhos = salvarMensagensEstacionamento(resumo, detalhes);
    console.log(`\nMensagens salvas em:\n  ${caminhos.resumo}\n  ${caminhos.detalhes}`);
  } catch (e) {
    console.log(`\nNão consegui salvar as mensagens: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** Salva as duas mensagens ao lado do JSON de dados. Devolve os caminhos. */
export function salvarMensagensEstacionamento(
  resumo: string,
  detalhes: string,
): { resumo: string; detalhes: string } {
  const pasta = path.dirname(CAMINHO_DADOS_ESTACIONAMENTO);
  fs.mkdirSync(pasta, { recursive: true });
  const caminhoResumo = path.join(pasta, "mensagem-resumo-estacionamento.txt");
  const caminhoDetalhes = path.join(pasta, "mensagem-detalhes-estacionamento.txt");
  fs.writeFileSync(caminhoResumo, resumo, "utf8");
  fs.writeFileSync(caminhoDetalhes, detalhes, "utf8");
  return { resumo: caminhoResumo, detalhes: caminhoDetalhes };
}
