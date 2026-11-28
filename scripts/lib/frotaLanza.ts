/**
 * Frota, veículos e parceiros dos scripts locais: sempre da API Lanza
 * (GET /api/veiculos, /api/parceiros e /api/parceiros/vinculos).
 *
 * Fallback: só se a API falhar, a planilha `Contratos - frota.xlsx` entra no lugar.
 * Ela tem placa, marca/modelo, parceiro e RENAVAM (coluna 14). Não tem UF; sem UF
 * o veículo entra como SC, igual à API.
 */
import ExcelJS from "exceljs";

import { caminhoContratosFrota, type CadastroPlaca } from "../../src/lib/planilhaMultasExcel.js";
import { compactPlaca } from "../../src/lib/placa.js";
import { apiRequest } from "./apiLanza.js";

export type VeiculoFrota = {
  placa: string;
  /** Só dígitos, sem zeros à esquerda. null quando a fonte não tem o RENAVAM. */
  renavam: string | null;
  marcaModelo: string;
  /** "" quando a API não tem vínculo de parceiro para o veículo. */
  parceiro: string;
};

export type FrotaLanza = {
  origem: "api" | "contratos";
  /** Motivo do fallback (só quando origem = contratos). */
  motivoFallback?: string;
  /** Frota ativa a consultar: ativa, de SC (ou sem UF) e com RENAVAM. */
  veiculos: VeiculoFrota[];
  /** Todos os veículos conhecidos, mesmo fora da frota ativa. Base do cadastro das mensagens. */
  cadastro: VeiculoFrota[];
};

function lista<T>(r: unknown): T[] {
  return Array.isArray(r) ? (r as T[]) : ((r as { items?: T[] } | null)?.items ?? []);
}

function normRenavam(r: string | number | null | undefined): string | null {
  const s = String(r ?? "").replace(/\D/g, "").replace(/^0+/, "");
  return s || null;
}

type ApiVeiculo = {
  id?: string;
  placa?: string;
  renavam?: string | number | null;
  ativo?: boolean;
  ufRegistro?: string | null;
  marcaModelo?: string | null;
  modelo?: string | null;
  tipoFrota?: string | null;
};
type ApiParceiro = { id?: string; nome?: string | null };
type ApiVinculo = { veiculoId?: string; parceiroId?: string };

async function carregarDaApi(): Promise<{ ativos: VeiculoFrota[]; todos: VeiculoFrota[] }> {
  const [veicR, parcR, vincR] = await Promise.all([
    apiRequest<unknown>("GET", "/api/veiculos"),
    apiRequest<unknown>("GET", "/api/parceiros"),
    apiRequest<unknown>("GET", "/api/parceiros/vinculos"),
  ]);
  const veiculos = lista<ApiVeiculo>(veicR).filter((v) => v.placa);
  if (veiculos.length === 0) throw new Error("API sem veículos");

  const nomeDoParceiro = new Map(
    lista<ApiParceiro>(parcR).map((p) => [p.id ?? "", (p.nome ?? "").trim()]),
  );
  const parceiroDoVeiculo = new Map<string, string>();
  for (const v of lista<ApiVinculo>(vincR)) {
    const veiculoId = v.veiculoId ?? "";
    const nome = nomeDoParceiro.get(v.parceiroId ?? "") ?? "";
    if (nome && !parceiroDoVeiculo.has(veiculoId)) parceiroDoVeiculo.set(veiculoId, nome);
  }

  const todos: VeiculoFrota[] = [];
  const ativos: VeiculoFrota[] = [];
  for (const v of veiculos) {
    const veiculo: VeiculoFrota = {
      placa: v.placa!,
      renavam: normRenavam(v.renavam),
      marcaModelo: String(v.marcaModelo || v.modelo || "").trim(),
      parceiro: parceiroDoVeiculo.get(v.id ?? "") ?? "",
    };
    todos.push(veiculo);
    // Consulta: só ativos, de locação (não venda nem particular), de SC (ou sem UF) e com RENAVAM.
    const naFrota =
      v.ativo !== false &&
      v.tipoFrota === "locacao" &&
      (!v.ufRegistro || String(v.ufRegistro).toUpperCase() === "SC") &&
      veiculo.renavam !== null;
    if (naFrota) ativos.push(veiculo);
  }
  return { ativos, todos };
}

/** "08/01/2025" → número para comparar datas. Sem data válida, 0. */
function dataPt(s: string): number {
  const m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  return m ? Date.UTC(Number(m[3]), Number(m[2]) - 1, Number(m[1])) : 0;
}

/**
 * Fallback: uma linha por placa, a do contrato mais recente (coluna Início).
 * Entra na frota ativa quem está com situação "ativo" nessa linha.
 * Colunas: 1 Placa, 2 Marca/modelo, 3 Parceiro, 7 Início, 9 Situação, 14 RENAVAM.
 * O RENAVAM é o da placa, em qualquer linha dela (é o mesmo em todas).
 */
async function carregarDaPlanilhaContratos(): Promise<{ ativos: VeiculoFrota[]; todos: VeiculoFrota[] }> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(caminhoContratosFrota());
  const ws = wb.getWorksheet("Contratos") ?? wb.worksheets[0];
  if (!ws) throw new Error("planilha de contratos sem abas");

  const texto = (n: number, r: ExcelJS.Row): string => String(r.getCell(n).text ?? "").trim();
  const ultimo = new Map<string, { data: number; situacao: string; veiculo: VeiculoFrota }>();
  const renavamDaPlaca = new Map<string, string>();
  ws.eachRow((r, i) => {
    if (i < 2) return;
    const placa = texto(1, r);
    const chave = compactPlaca(placa);
    if (!chave) return;
    const ren = normRenavam(texto(14, r));
    if (ren) renavamDaPlaca.set(chave, ren);
    const data = dataPt(texto(7, r));
    const atual = ultimo.get(chave);
    if (atual && atual.data > data) return;
    ultimo.set(chave, {
      data,
      situacao: texto(9, r),
      veiculo: { placa, renavam: null, marcaModelo: texto(2, r), parceiro: texto(3, r) },
    });
  });
  for (const [chave, x] of ultimo) x.veiculo.renavam = renavamDaPlaca.get(chave) ?? null;

  const todos = [...ultimo.values()].map((x) => x.veiculo);
  const ativos = [...ultimo.values()]
    .filter((x) => /^ativo$/i.test(x.situacao))
    .map((x) => x.veiculo);
  return { ativos, todos };
}

/**
 * Frota ativa para os scripts. Tenta a API; se ela falhar, usa a planilha de contratos.
 * Com `placa`, filtra `veiculos` para essa placa e erra se ela não estiver na frota.
 */
export async function carregarFrotaLanza(opts: { placa?: string } = {}): Promise<FrotaLanza> {
  let origem: FrotaLanza["origem"] = "api";
  let motivoFallback: string | undefined;
  let lidos: { ativos: VeiculoFrota[]; todos: VeiculoFrota[] };
  try {
    lidos = await carregarDaApi();
  } catch (e) {
    origem = "contratos";
    motivoFallback = e instanceof Error ? e.message : String(e);
    lidos = await carregarDaPlanilhaContratos();
  }

  let veiculos = lidos.ativos;
  const alvo = opts.placa ? compactPlaca(opts.placa) : null;
  if (alvo) {
    veiculos = veiculos.filter((v) => compactPlaca(v.placa) === alvo);
    if (veiculos.length === 0) {
      const de = origem === "api" ? "API Lanza" : "planilha de contratos";
      throw new Error(`Placa ${opts.placa} não encontrada na frota (${de})`);
    }
  }
  return { origem, motivoFallback, veiculos, cadastro: lidos.todos };
}

/** Parceiro e marca/modelo por placa, para as mensagens e a planilha de multas. */
export function cadastroDaFrota(frota: FrotaLanza): Map<string, CadastroPlaca> {
  return new Map(
    frota.cadastro.map((v) => [compactPlaca(v.placa), { parceiro: v.parceiro, modelo: v.marcaModelo }]),
  );
}
