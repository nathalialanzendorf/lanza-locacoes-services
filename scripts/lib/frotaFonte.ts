/**
 * Frota, veículos e parceiros da consulta de real infrator.
 *
 * Fonte principal: API Lanza (veículos ativos de locação + vínculos + parceiros).
 * Fallback: "Contratos - frota.xlsx" (contrato com início mais recente por placa),
 * usado só quando a API falha ou volta sem veículos.
 */
import ExcelJS from "exceljs";
import fs from "node:fs";
import path from "node:path";

import { compactPlaca } from "../../src/lib/placa.js";
import { apiRequest } from "./apiLanza.js";

export type VeiculoFrota = {
  placa: string;
  marca: string;
  parceiro: string;
  /** Status na API. Veículo inativo ou de venda ainda pode ter multa a indicar. */
  ativo: boolean;
  tipoFrota: string;
};

export type FrotaCarregada = {
  fonte: "api" | "contrato";
  veiculos: Map<string, VeiculoFrota>;
  /** Por que caiu no fallback (null quando veio da API). */
  aviso: string | null;
};

const PASTA_DRIVE = "G:\\My Drive\\Lanza Locações";
const CAMINHO_CONTRATOS =
  process.env.CONTRATOS_FROTA_XLSX?.trim() || path.join(PASTA_DRIVE, "Contratos - frota.xlsx");

function lista(r: unknown): Record<string, unknown>[] {
  return (Array.isArray(r) ? r : ((r as { items?: unknown[] } | null)?.items ?? [])) as Record<string, unknown>[];
}

function texto(v: unknown): string {
  if (v == null) return "";
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "object") {
    const o = v as { richText?: { text?: string }[]; text?: unknown; result?: unknown };
    if (Array.isArray(o.richText)) return o.richText.map((t) => t.text ?? "").join("").trim();
    if (typeof o.text === "string") return o.text.trim();
    if ("result" in o) return texto(o.result);
  }
  return String(v).trim();
}

/**
 * Todos os veículos da API (ativos, inativos, locação, venda), com parceiro (vínculo) e marca/modelo.
 * Não filtra por ativo: multa de veículo devolvido ou inativo ainda precisa de indicação.
 */
async function lerFrotaDaApi(): Promise<Map<string, VeiculoFrota>> {
  const [veic, vinc, parc] = await Promise.all([
    apiRequest<unknown>("GET", "/api/veiculos"),
    apiRequest<unknown>("GET", "/api/parceiros/vinculos"),
    apiRequest<unknown>("GET", "/api/parceiros"),
  ]);
  const nomeDoParceiro = new Map(lista(parc).map((p) => [texto(p.id), texto(p.nome)]));
  const parceiroDoVeiculo = new Map(
    lista(vinc).map((v) => [texto(v.veiculoId), nomeDoParceiro.get(texto(v.parceiroId)) ?? ""]),
  );
  const mapa = new Map<string, VeiculoFrota>();
  for (const v of lista(veic)) {
    const chave = compactPlaca(texto(v.placa));
    if (!chave) continue;
    mapa.set(chave, {
      placa: chave,
      marca: texto(v.marcaModelo),
      parceiro: parceiroDoVeiculo.get(texto(v.id)) || "",
      ativo: v.ativo !== false,
      tipoFrota: texto(v.tipoFrota),
    });
  }
  return mapa;
}

/** "dd/mm/aaaa" ou data da célula → milissegundos (0 se não der). */
function inicioEmMs(v: unknown): number {
  if (v instanceof Date) return v.getTime();
  const m = texto(v).match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  return m ? new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1])).getTime() : 0;
}

/** Fallback: contrato mais recente por placa em "Contratos - frota.xlsx". */
async function lerFrotaDoContrato(): Promise<Map<string, VeiculoFrota>> {
  if (!fs.existsSync(CAMINHO_CONTRATOS)) throw new Error(`planilha de contrato não encontrada (${CAMINHO_CONTRATOS})`);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(CAMINHO_CONTRATOS);
  const ws = wb.worksheets[0];
  if (!ws) throw new Error("planilha de contrato vazia");
  const col: Record<string, number> = {};
  ws.getRow(1).eachCell((c, n) => {
    col[texto(c.value).toLowerCase()] = n;
  });
  const cPlaca = col["placa"];
  const cParceiro = col["parceiro"];
  const cModelo = col["marca/modelo"];
  const cInicio = col["início"] ?? col["inicio"];
  if (!cPlaca || !cParceiro) throw new Error("planilha de contrato sem colunas Placa/Parceiro");

  const mapa = new Map<string, VeiculoFrota>();
  const inicios = new Map<string, number>();
  for (let r = 2; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    const placa = compactPlaca(texto(row.getCell(cPlaca).value));
    const parceiro = texto(row.getCell(cParceiro).value);
    if (!placa || !parceiro) continue;
    const inicio = cInicio ? inicioEmMs(row.getCell(cInicio).value) : 0;
    if (mapa.has(placa) && inicio < (inicios.get(placa) ?? 0)) continue;
    inicios.set(placa, inicio);
    mapa.set(placa, {
      placa,
      marca: cModelo ? texto(row.getCell(cModelo).value) : "",
      parceiro,
      // O contrato não traz status: no fallback, todo veículo listado conta como ativo.
      ativo: true,
      tipoFrota: "",
    });
  }
  return mapa;
}

/**
 * Carrega a frota: API primeiro; planilha de contrato só se a API falhar ou vier vazia.
 * Se os dois falharem, lança erro (a consulta não roda sem frota).
 */
export async function carregarFrota(): Promise<FrotaCarregada> {
  let aviso: string;
  try {
    const mapa = await lerFrotaDaApi();
    if (mapa.size > 0) return { fonte: "api", veiculos: mapa, aviso: null };
    aviso = "API sem veículos ativos de locação";
  } catch (e) {
    aviso = `API indisponível (${e instanceof Error ? e.message : String(e)})`;
  }
  try {
    const mapa = await lerFrotaDoContrato();
    return { fonte: "contrato", veiculos: mapa, aviso: `${aviso}. Usando o fallback: Contratos - frota.xlsx.` };
  } catch (e) {
    throw new Error(
      `Sem frota: ${aviso}, e a planilha de contrato também falhou (${e instanceof Error ? e.message : String(e)}).`,
    );
  }
}
