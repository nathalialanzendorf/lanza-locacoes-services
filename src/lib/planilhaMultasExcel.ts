import fs from "node:fs";
import path from "node:path";

import ExcelJS from "exceljs";

import { indexarRawInfracoesDetranSc } from "./detranSc/indexRawInfracoes.js";
import { extrairMultasDetranSc } from "./detranSc/mapInfracoes.js";
import type { DetranScMultaNormalizada } from "./detranSc/types.js";
import { compactPlaca } from "./placa.js";
import { REPO_ROOT } from "./repoRoot.js";

const PASTA_DRIVE = path.join("G:\\My Drive", "Lanza Locações");
const ARQUIVO_RESUMO = "Multas por placa - resumo.xlsx";
const ARQUIVO_EXTRA = "Multas por placa.xlsx";

const CABECALHO_RESUMO = [
  "Parceiro",
  "Placa",
  "Modelo",
  "Data infração",
  "Descrição da infração",
  "Local",
  "Valor",
  "Pontos",
  "Principal infrator",
  "Status indicação principal infrator",
  "Expirada",
  "Vencimento",
];

export function caminhoPlanilhaMultas(): string {
  const env = process.env.MULTAS_PLANILHA_XLSX?.trim();
  if (env) return env;
  return path.join(PASTA_DRIVE, ARQUIVO_RESUMO);
}

function norm(s: string): string {
  return s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function textoCelula(value: ExcelJS.CellValue): string {
  if (value == null) return "";
  if (value instanceof Date) return "";
  if (typeof value === "object") {
    if ("richText" in value && Array.isArray(value.richText)) {
      return value.richText.map((p) => p.text ?? "").join("");
    }
    if ("text" in value && typeof value.text === "string") return value.text;
    if ("result" in value && value.result != null) return textoCelula(value.result as ExcelJS.CellValue);
    return "";
  }
  return String(value);
}

function chaveAuto(s: string): string {
  return s.replace(/[^0-9a-z]/gi, "").toLowerCase();
}

function parseData(s: string): Date | null {
  const t = s.trim();
  const br = t.match(/^(\d{2})\/(\d{2})\/(\d{4})(?:\s+(\d{2}):(\d{2}))?/);
  if (br) {
    return new Date(
      Number(br[3]),
      Number(br[2]) - 1,
      Number(br[1]),
      Number(br[4] ?? 0),
      Number(br[5] ?? 0),
    );
  }
  const iso = t.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/);
  if (iso) {
    return new Date(
      Number(iso[1]),
      Number(iso[2]) - 1,
      Number(iso[3]),
      Number(iso[4] ?? 0),
      Number(iso[5] ?? 0),
    );
  }
  return null;
}

type Cols = {
  headerRow: number;
  auto?: number;
  descricao?: number;
  data?: number;
  local?: number;
  valor?: number;
  prazo?: number;
  vencimento?: number;
  placa?: number;
  modelo?: number;
  parceiro?: number;
};

export function acharColunas(ws: ExcelJS.Worksheet): Cols | null {
  const max = Math.min(4, ws.rowCount || 4);
  for (let r = 1; r <= max; r++) {
    const row = ws.getRow(r);
    const cols: Cols = { headerRow: r };
    let hits = 0;
    row.eachCell({ includeEmpty: false }, (cell, col) => {
      const h = norm(textoCelula(cell.value));
      if (!h) return;
      if (h === "auto" || h.startsWith("auto ")) {
        cols.auto = col;
        hits++;
      } else if (h.startsWith("descri")) {
        cols.descricao = col;
        hits++;
      } else if (h.startsWith("data")) {
        cols.data = col;
        hits++;
      } else if (h === "local") {
        cols.local = col;
        hits++;
      } else if (h === "valor") {
        cols.valor = col;
        hits++;
      } else if (h.startsWith("prazo")) {
        cols.prazo = col;
        hits++;
      } else if (h.startsWith("vencimento")) {
        cols.vencimento = col;
        hits++;
      } else if (h === "placa") {
        cols.placa = col;
        hits++;
      } else if (h === "modelo") {
        cols.modelo = col;
        hits++;
      } else if (h === "parceiro") {
        cols.parceiro = col;
        hits++;
      }
    });
    if (hits >= 3 && (cols.auto || cols.placa)) return cols;
  }
  return null;
}

function modeloDaPlaca(placa: string): string {
  try {
    const p = path.join(REPO_ROOT, "database", "veiculos.json");
    const j = JSON.parse(fs.readFileSync(p, "utf8")) as {
      veiculos?: { placa?: string; marcaModelo?: string; modelo?: string }[];
    };
    const key = compactPlaca(placa);
    const v = (j.veiculos ?? []).find((x) => x.placa && compactPlaca(x.placa) === key);
    return String(v?.marcaModelo || v?.modelo || "").trim();
  } catch {
    return "";
  }
}

function bannerTemPlaca(ws: ExcelJS.Worksheet, placa: string): boolean {
  const key = compactPlaca(placa);
  const row = ws.getRow(1);
  let texto = "";
  row.eachCell({ includeEmpty: false }, (c) => {
    texto += textoCelula(c.value);
  });
  return compactPlaca(texto).includes(key);
}

function fimHoje(): Date {
  const h = new Date();
  return new Date(h.getFullYear(), h.getMonth(), h.getDate(), 23, 59, 59);
}

/** Menor data de início de contrato por placa, lida de `Contratos - frota.xlsx` (com cache). */
let cacheInicios: Map<string, Date> | null = null;
export async function carregarInicios(): Promise<Map<string, Date>> {
  if (cacheInicios) return cacheInicios;
  const mapa = new Map<string, Date>();
  const arq = process.env.CONTRATOS_FROTA_XLSX?.trim() || path.join(PASTA_DRIVE, "Contratos - frota.xlsx");
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(arq);
  const ws = wb.getWorksheet("Contratos") ?? wb.worksheets[0];
  const pd = (s: string): Date | null => {
    const m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
    return m ? new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1])) : null;
  };
  ws.eachRow((r, i) => {
    if (i < 2) return;
    const placa = compactPlaca(textoCelula(r.getCell(1).value));
    const ini = pd(textoCelula(r.getCell(7).value));
    if (!placa || !ini) return;
    const atual = mapa.get(placa);
    if (!atual || ini < atual) mapa.set(placa, ini);
  });
  cacheInicios = mapa;
  return mapa;
}

function setSeVazio(cell: ExcelJS.Cell, value: ExcelJS.CellValue): void {
  const atual = textoCelula(cell.value).trim();
  if (atual) return;
  if (cell.value instanceof Date) return;
  cell.value = value;
}

function setValor(cell: ExcelJS.Cell, n: number): void {
  if (!Number.isFinite(n) || n <= 0) return;
  cell.value = n;
  cell.numFmt = "#,##0.00";
}

function setData(cell: ExcelJS.Cell, data: string, somenteSeVazio: boolean): void {
  const dt = parseData(data);
  if (!dt) return;
  if (somenteSeVazio) {
    const atual = textoCelula(cell.value).trim();
    if (atual || cell.value instanceof Date) return;
  }
  cell.value = dt;
  cell.numFmt = "dd/mm/yyyy hh:mm";
}

export class PlanilhaMultasExcel {
  private wb = new ExcelJS.Workbook();
  private carregada = false;
  private alterou = false;
  readonly caminho: string;

  constructor(caminho = caminhoPlanilhaMultas()) {
    this.caminho = caminho;
  }

  private async carregar(): Promise<void> {
    if (this.carregada) return;
    if (fs.existsSync(this.caminho)) {
      await this.wb.xlsx.readFile(this.caminho);
    } else {
      const ws = this.wb.addWorksheet("Resumo");
      ws.addRow(CABECALHO_RESUMO);
    }
    this.carregada = true;
  }

  async aplicarPlaca(
    placa: string,
    payload: unknown,
  ): Promise<{ novas: number; atualizadas: number; ignorada?: string }> {
    const inicio = (await carregarInicios()).get(compactPlaca(placa));
    // Só veículos da frota (com contrato na planilha de contratos).
    if (!inicio) return { novas: 0, atualizadas: 0, ignorada: "fora da frota (sem contrato)" };
    await this.carregar();
    const { cobraveis, historico } = extrairMultasDetranSc(payload);
    let novas = 0;
    let atualizadas = 0;
    let foraPeriodo = 0;
    const rawPorAuto = indexarRawInfracoesDetranSc(payload);
    for (const m0 of [...cobraveis, ...historico]) {
      // A data normalizada pode vir vazia; usa a data bruta do DETRAN (dataHoraAutuacao).
      let m = m0;
      if (!m.dataAutuacao) {
        const raw = rawPorAuto.get(m0.autoInfracao.trim().toUpperCase()) as
          | { dataHoraAutuacao?: unknown }
          | undefined;
        const dh = raw?.dataHoraAutuacao;
        if (typeof dh === "string" && dh.trim()) m = { ...m0, dataAutuacao: dh };
      }
      // Só multas do período do contrato: do início do primeiro contrato até hoje.
      const dt = parseData(m.dataAutuacao);
      if (!dt || dt < inicio || dt > fimHoje()) {
        foraPeriodo++;
        continue;
      }
      const r = this.upsert(placa, m);
      if (r === "nova") novas++;
      else if (r === "atualizada") atualizadas++;
    }
    if (novas || atualizadas) this.alterou = true;
    return { novas, atualizadas, ignorada: foraPeriodo ? `${foraPeriodo} fora do período` : undefined };
  }

  private upsert(placa: string, m: DetranScMultaNormalizada): "nova" | "atualizada" | "igual" {
    const folhas = this.folhasDaPlaca(placa);
    let algumaNova = false;
    let algumaAtualizada = false;
    for (const ws of folhas) {
      const cols = acharColunas(ws);
      if (!cols) continue;
      const linha = this.acharLinha(ws, cols, placa, m);
      if (linha) {
        if (this.preencher(linha, cols, placa, m, false)) algumaAtualizada = true;
      } else {
        const row = ws.getRow((ws.lastRow?.number ?? cols.headerRow) + 1);
        this.preencher(row, cols, placa, m, true);
        row.commit();
        algumaNova = true;
      }
    }
    if (algumaNova) return "nova";
    if (algumaAtualizada) return "atualizada";
    return "igual";
  }

  private folhasDaPlaca(placa: string): ExcelJS.Worksheet[] {
    const parceiro = this.wb.worksheets.filter(
      (ws) => norm(ws.name) !== "resumo" && bannerTemPlaca(ws, placa),
    );
    let resumo = this.wb.getWorksheet("Resumo");
    if (!resumo) {
      resumo = this.wb.addWorksheet("Resumo");
      resumo.addRow(CABECALHO_RESUMO);
    }
    return parceiro.length ? [...parceiro, resumo] : [resumo];
  }

  private acharLinha(
    ws: ExcelJS.Worksheet,
    cols: Cols,
    placa: string,
    m: DetranScMultaNormalizada,
  ): ExcelJS.Row | null {
    const auto = chaveAuto(m.autoInfracao);
    const placaKey = compactPlaca(placa);
    const data = parseData(m.dataAutuacao);
    for (let r = cols.headerRow + 1; r <= ws.rowCount; r++) {
      const row = ws.getRow(r);
      if (cols.auto) {
        const got = chaveAuto(textoCelula(row.getCell(cols.auto).value));
        if (got && got === auto) return row;
        continue;
      }
      if (!cols.placa || !cols.data) continue;
      const pl = compactPlaca(textoCelula(row.getCell(cols.placa).value));
      if (pl !== placaKey) continue;
      const cellData = row.getCell(cols.data).value;
      const dt = cellData instanceof Date ? cellData : parseData(textoCelula(cellData));
      if (!dt || !data) continue;
      const mesmoDia =
        dt.getFullYear() === data.getFullYear() &&
        dt.getMonth() === data.getMonth() &&
        dt.getDate() === data.getDate();
      if (!mesmoDia) continue;
      const descNova = norm(m.descricao).slice(0, 24);
      const descVelha = cols.descricao
        ? norm(textoCelula(row.getCell(cols.descricao).value)).slice(0, 24)
        : "";
      const horaProxima = Math.abs(dt.getTime() - data.getTime()) < 3 * 3_600_000;
      if (horaProxima || !descVelha || descVelha === descNova) return row;
    }
    return null;
  }

  private preencher(
    row: ExcelJS.Row,
    cols: Cols,
    placa: string,
    m: DetranScMultaNormalizada,
    nova: boolean,
  ): boolean {
    let mudou = false;
    const escrever = (col: number | undefined, value: ExcelJS.CellValue, soVazio = false) => {
      if (!col || value == null || value === "") return;
      const cell = row.getCell(col);
      if (soVazio) {
        const antes = textoCelula(cell.value);
        setSeVazio(cell, value);
        if (!antes && textoCelula(cell.value)) mudou = true;
        return;
      }
      const antes = textoCelula(cell.value);
      cell.value = value;
      if (antes !== textoCelula(cell.value)) mudou = true;
    };

    if (nova && cols.auto) escrever(cols.auto, m.autoInfracao);
    if (cols.descricao && m.descricao) escrever(cols.descricao, m.descricao);
    if (cols.local && m.localInfracao) escrever(cols.local, m.localInfracao);
    if (cols.valor && m.valorMulta > 0) {
      const cell = row.getCell(cols.valor);
      const antes = Number(cell.value);
      setValor(cell, m.valorMulta);
      if (antes !== m.valorMulta) mudou = true;
    }
    if (cols.data && m.dataAutuacao) {
      const cell = row.getCell(cols.data);
      const antes = cell.value instanceof Date ? cell.value.getTime() : textoCelula(cell.value);
      setData(cell, m.dataAutuacao, false);
      const depois = cell.value instanceof Date ? cell.value.getTime() : textoCelula(cell.value);
      if (antes !== depois) mudou = true;
    }
    const prazo = m.dataVencimentoOriginal || m.dataLimiteDefesa || m.limiteDefesa;
    if (cols.prazo && prazo) setData(row.getCell(cols.prazo), prazo, !nova);
    if (cols.vencimento && prazo) setData(row.getCell(cols.vencimento), prazo, !nova);
    if (nova) {
      escrever(cols.placa, compactPlaca(placa), true);
      const modelo = modeloDaPlaca(placa);
      if (modelo) escrever(cols.modelo, modelo, true);
      const parceiro = this.nomeParceiro(placa);
      if (parceiro) escrever(cols.parceiro, parceiro, true);
    }
    return mudou || nova;
  }

  private nomeParceiro(placa: string): string {
    const ws = this.wb.worksheets.find(
      (s) => norm(s.name) !== "resumo" && bannerTemPlaca(s, placa),
    );
    return ws?.name ?? "";
  }

  async salvar(): Promise<string | null> {
    if (!this.alterou) return null;
    fs.mkdirSync(path.dirname(this.caminho), { recursive: true });
    try {
      await this.wb.xlsx.writeFile(this.caminho);
      return this.caminho;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code !== "EBUSY" && code !== "EPERM") throw e;
      const alt = path.join(path.dirname(this.caminho), ARQUIVO_EXTRA);
      await this.wb.xlsx.writeFile(alt);
      return alt;
    }
  }
}
