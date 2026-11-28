/**
 * Orquestra: ACT/avisos em aberto no SigaPay → cliente-despesas.json
 * (categoria "Estacionamento"), com inferência e confirmação
 * de responsável igual a pedágios e infrações.
 */
import fs from "node:fs";
import path from "node:path";

import {
  sincronizarClienteDespesa,
  simularSincronizarClienteDespesa,
  type SincronizarClienteDespesaResult,
} from "../clienteDespesasDb.js";
import { CATEGORIA_ESTACIONAMENTO, normalizarCategoriaEstacionamentoNoDb } from "../estacionamentoCategoria.js";
import { compactPlaca, formatPlacaHyphen } from "../placa.js";
import {
  linhaFromClienteDespesa,
  pushIgnorado,
  type SyncAlteracaoLinha,
} from "../sync/syncAlteracoes.js";
import { REPO_ROOT } from "../repoRoot.js";
import { loadPlacasParaSync, loadPlacasParaSyncAsync, loadAliasesPlacaAsync } from "../pedagioDigital/syncPedagios.js";
import { SigapayAuthError } from "./client.js";
import {
  extrairAvisos,
  filtrarStatusAviso,
  listarAvisos,
  listarAvisosLote,
  type AvisoEstacionamento,
} from "./avisos.js";

export type SyncEstacionamentoResult = {
  placa: string;
  novos: number;
  atualizados: number;
  semAlteracao: number;
  ignorados: number;
  avisos: string[];
  alteracoes: SyncAlteracaoLinha[];
};

const fmtSP = new Intl.DateTimeFormat("pt-BR", {
  timeZone: "America/Sao_Paulo",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

function formatarDataHoraBr(a: AvisoEstacionamento): string | null {
  const raw = a.dataHoraRaw.trim();
  const m = raw.match(/^(\d{2})\/(\d{2})\/(\d{4})(?:[ T](\d{2}):(\d{2}))?/);
  if (m) {
    const [, dd, mm, yyyy, hh = "00", mi = "00"] = m;
    return `${dd}/${mm}/${yyyy} ${hh}:${mi}`;
  }
  if (a.dataHoraIso) {
    const parts = fmtSP.formatToParts(new Date(a.dataHoraIso));
    const get = (t: string) => parts.find((x) => x.type === t)?.value ?? "00";
    return `${get("day")}/${get("month")}/${get("year")} ${get("hour")}:${get("minute")}`;
  }
  return null;
}

/** Título/cobrança do ACT SigaPay. */
export function descricaoEstacionamento(dataHoraBr: string, _emAberto = true): string {
  return `Pagamento estacionamento ${dataHoraBr}`;
}

async function aplicarAviso(
  placa: string,
  a: AvisoEstacionamento,
  dryRun: boolean,
): Promise<{ result: SincronizarClienteDespesaResult | null; aviso: string | null }> {
  const dataHoraBr = formatarDataHoraBr(a);
  if (!dataHoraBr) {
    return { result: null, aviso: `aviso ${a.id}: data inválida (${a.dataHoraRaw})` };
  }

  const autoInfracao = `EST-${a.id}`;
  const descricao = descricaoEstacionamento(dataHoraBr, true);

  if (dryRun) {
    const r = simularSincronizarClienteDespesa(placa, {
      autoInfracao,
      descricao,
      localInfracao: a.local ?? "",
      dataAutuacao: dataHoraBr,
      valorMulta: a.valor,
      situacao: "Em aberto",
      limiteDefesa: "",
      categoria: CATEGORIA_ESTACIONAMENTO,
      origem: "sigapay",
      rastreameTipo: "PEDAGIO",
    });
    return { result: r, aviso: r.aviso };
  }

  const r = await sincronizarClienteDespesa(placa, {
    autoInfracao,
    descricao,
    localInfracao: a.local ?? "",
    dataAutuacao: dataHoraBr,
    valorMulta: a.valor,
    situacao: "Em aberto",
    limiteDefesa: "",
    categoria: CATEGORIA_ESTACIONAMENTO,
    origem: "sigapay",
    rastreameTipo: "PEDAGIO",
  });
  return { result: r, aviso: r.aviso };
}

export async function processarAvisos(
  placa: string,
  avisos: AvisoEstacionamento[],
  opts?: { dryRun?: boolean },
): Promise<SyncEstacionamentoResult> {
  const result: SyncEstacionamentoResult = {
    placa: formatPlacaHyphen(placa),
    novos: 0,
    atualizados: 0,
    semAlteracao: 0,
    ignorados: 0,
    avisos: [],
    alteracoes: [],
  };

  for (const a of filtrarStatusAviso(avisos, "aberto")) {
    const { result: r, aviso } = await aplicarAviso(placa, a, opts?.dryRun === true);
    if (!r) {
      result.ignorados++;
      if (aviso) {
        result.avisos.push(aviso);
        pushIgnorado(result.alteracoes, formatPlacaHyphen(placa), "estacionamento", `EST-${a.id}`, aviso);
      }
      continue;
    }
    if (r.acao === "novo") result.novos++;
    else if (r.acao === "atualizado") result.atualizados++;
    else result.semAlteracao++;
    result.alteracoes.push(
      linhaFromClienteDespesa(
        formatPlacaHyphen(placa),
        "estacionamento",
        r.registro,
        r.acao,
        aviso ?? r.aviso,
        `EST-${a.id}`,
      ),
    );
    if (aviso) result.avisos.push(`${r.registro.autoInfracao}: ${aviso}`);
  }

  return result;
}

function hamming(a: string, b: string): number {
  if (a.length !== b.length) return Infinity;
  let d = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) d++;
  return d;
}

function loadAliasesPlaca(): Map<string, string> {
  const m = new Map<string, string>();
  try {
    const p = path.join(REPO_ROOT, "database", "veiculos.json");
    const j = JSON.parse(fs.readFileSync(p, "utf8")) as {
      veiculos?: { placa?: string; placaAntiga?: string; ativo?: boolean }[];
    };
    for (const v of j.veiculos ?? []) {
      if (v.ativo === false || !v.placa || !v.placaAntiga) continue;
      m.set(compactPlaca(v.placaAntiga), compactPlaca(v.placa));
    }
  } catch {
    // sem aliases
  }
  return m;
}

function resolverPlacaFrota(
  lida: string,
  frotaCompact: string[],
  aliases: Map<string, string>,
): string {
  if (frotaCompact.includes(lida)) return lida;
  const alias = aliases.get(lida);
  if (alias) return alias;
  const candidatos = frotaCompact.filter((p) => hamming(p, lida) === 1);
  return candidatos.length === 1 ? candidatos[0]! : lida;
}

async function agruparPorPlacaAsync(
  avisos: AvisoEstacionamento[],
  frota?: string[],
): Promise<Map<string, AvisoEstacionamento[]>> {
  const frotaCompact = (frota ?? []).map(compactPlaca).filter(Boolean);
  const aliases = frotaCompact.length ? await loadAliasesPlacaAsync() : new Map<string, string>();
  const m = new Map<string, AvisoEstacionamento[]>();
  for (const a of avisos) {
    const lida = compactPlaca(a.placa);
    if (!lida) continue;
    const k = frotaCompact.length ? resolverPlacaFrota(lida, frotaCompact, aliases) : lida;
    const arr = m.get(k);
    if (arr) arr.push(a);
    else m.set(k, [a]);
  }
  return m;
}

function agruparPorPlaca(
  avisos: AvisoEstacionamento[],
  frota?: string[],
): Map<string, AvisoEstacionamento[]> {
  const frotaCompact = (frota ?? []).map(compactPlaca).filter(Boolean);
  const aliases = frotaCompact.length ? loadAliasesPlaca() : new Map<string, string>();
  const m = new Map<string, AvisoEstacionamento[]>();
  for (const a of avisos) {
    const lida = compactPlaca(a.placa);
    if (!lida) continue;
    const k = frotaCompact.length ? resolverPlacaFrota(lida, frotaCompact, aliases) : lida;
    const arr = m.get(k);
    if (arr) arr.push(a);
    else m.set(k, [a]);
  }
  return m;
}

export async function processarAvisosJson(
  placa: string,
  jsonPath: string,
  opts?: { dryRun?: boolean },
): Promise<SyncEstacionamentoResult> {
  const raw = JSON.parse(fs.readFileSync(path.resolve(jsonPath), "utf8"));
  const alvo = compactPlaca(placa);
  const avisos = extrairAvisos(raw).filter((a) => compactPlaca(a.placa) === alvo);
  return processarAvisos(placa, avisos, opts);
}

export async function processarAvisosJsonLote(
  jsonPath: string,
  opts?: { dryRun?: boolean; placa?: string },
): Promise<SyncEstacionamentoResult[]> {
  const raw = JSON.parse(fs.readFileSync(path.resolve(jsonPath), "utf8"));
  return processarAvisosPayloadLote(raw, opts);
}

/**
 * Mesmo que `processarAvisosJsonLote`, mas recebe a resposta de `list-logado`
 * já lida (payload enviado pelo cliente via API).
 */
export async function processarAvisosPayloadLote(
  raw: unknown,
  opts?: { dryRun?: boolean; placa?: string },
): Promise<SyncEstacionamentoResult[]> {
  const placas = await loadPlacasParaSyncAsync(opts?.placa);
  const porPlaca = await agruparPorPlacaAsync(extrairAvisos(raw), placas);
  return Promise.all(
    placas.map((placa) =>
      processarAvisos(placa, porPlaca.get(compactPlaca(placa)) ?? [], {
        dryRun: opts?.dryRun,
      }),
    ),
  );
}

export async function sincronizarEstacionamentoVeiculo(
  placa: string,
  opts?: { dryRun?: boolean },
): Promise<SyncEstacionamentoResult> {
  const avisos = await listarAvisos(placa, { status: "aberto" });
  return processarAvisos(placa, avisos, opts);
}

export async function sincronizarEstacionamentoFrota(opts?: {
  placa?: string;
  dryRun?: boolean;
  onProgress?: (done: number, total: number, falhas: number) => void;
}): Promise<SyncEstacionamentoResult[]> {
  if (!opts?.dryRun) await normalizarCategoriaEstacionamentoNoDb();

  const placas = await loadPlacasParaSyncAsync(opts?.placa);
  if (placas.length === 0) return [];

  const total = placas.length;
  let falhasAcum = 0;
  opts?.onProgress?.(0, total, 0);

  let porPlaca: Map<string, AvisoEstacionamento[]>;
  try {
    porPlaca = await agruparPorPlacaAsync(
      await listarAvisosLote(placas, { status: "aberto" }),
      placas,
    );
  } catch (e) {
    if (e instanceof SigapayAuthError) throw e;
    const msg = e instanceof Error ? e.message : String(e);
    falhasAcum = placas.length;
    opts?.onProgress?.(total, total, falhasAcum);
    return placas.map((placa) => ({
      placa: formatPlacaHyphen(placa),
      novos: 0,
      atualizados: 0,
      semAlteracao: 0,
      ignorados: 0,
      avisos: [msg],
      alteracoes: [],
    }));
  }

  const results: SyncEstacionamentoResult[] = [];
  for (let i = 0; i < placas.length; i++) {
    const placa = placas[i]!;
    const r = await processarAvisos(placa, porPlaca.get(compactPlaca(placa)) ?? [], {
      dryRun: opts?.dryRun,
    });
    results.push(r);
    if (r.avisos.length > 0) falhasAcum++;
    opts?.onProgress?.(i + 1, total, falhasAcum);
  }
  return results;
}

export { loadPlacasParaSync, loadPlacasParaSyncAsync };
