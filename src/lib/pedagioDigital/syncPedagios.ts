/**
 * Orquestra: passagens em aberto no pedagiodigital.com → cliente-despesas.json
 * (categoria "Pedágio"), com vínculo de condutor igual ao das infrações e
 * espelho em Gastos Gerais do Rastreame (tipo PEDAGIO) via sync-recebimentos.
 */
import fs from "node:fs";
import path from "node:path";

import {
  loadClienteDespesasDb,
  loadClienteDespesasDbAsync,
  saveClienteDespesasDb,
  saveClienteDespesasDbAsync,
  sincronizarClienteDespesa,
  simularSincronizarClienteDespesa,
  type ClienteDespesaRegistro,
  type SincronizarClienteDespesaResult,
} from "../clienteDespesasDb.js";
import { useRelationalStore, upsertClienteDespesaRowToSql } from "@lanza/db";
import { loadVeiculosDbAsync } from "../veiculosDb.js";
import { compactPlaca, formatPlacaHyphen } from "../placa.js";
import {
  linhaFromClienteDespesa,
  pushIgnorado,
  type SyncAlteracaoLinha,
} from "../sync/syncAlteracoes.js";
import { REPO_ROOT } from "../repoRoot.js";
import { CATEGORIA_PEDAGIO, isCategoriaPedagio, normalizarCategoriaPedagioNoDb } from "../pedagioCategoria.js";
import { PedagioAuthError } from "./client.js";
import {
  extrairPassagens,
  filtrarStatus,
  listarPassagens,
  listarPassagensLote,
  type PassagemPedagio,
} from "./passagens.js";

export type SyncPedagiosResult = {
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

/** Devolve `DD/MM/AAAA HH:mm` a partir da passagem. */
function formatarDataHoraBr(p: PassagemPedagio): string | null {
  const raw = p.dataHoraRaw.trim();
  const m = raw.match(/^(\d{2})\/(\d{2})\/(\d{4})(?:[ T](\d{2}):(\d{2}))?/);
  if (m) {
    const [, dd, mm, yyyy, hh = "00", mi = "00"] = m;
    return `${dd}/${mm}/${yyyy} ${hh}:${mi}`;
  }
  if (p.dataHoraIso) {
    const parts = fmtSP.formatToParts(new Date(p.dataHoraIso));
    const get = (t: string) => parts.find((x) => x.type === t)?.value ?? "00";
    const dd = get("day");
    const mm = get("month");
    const yyyy = get("year");
    const hh = get("hour");
    const mi = get("minute");
    return `${dd}/${mm}/${yyyy} ${hh}:${mi}`;
  }
  return null;
}

/** Título/cobrança do pedágio — espelho do campo `info` no Rastreame. */
export function descricaoPedagio(dataHoraBr: string, _emAberto = true): string {
  return `Pagamento pedágio ${dataHoraBr}`;
}

const RE_PEDAGIO_LEGADO =
  /^(ATRASADO\s+)?Pagamento pedágio (\d{2})-(\d{2})-(\d{4}) (\d{2}:\d{2})$/i;

/** Converte título legado `dd-mm-aaaa` → `dd/mm/aaaa`. Retorna null se já está correto. */
export function normalizarDescricaoPedagioLegado(
  descricao: string,
  paga?: boolean,
): string | null {
  const m = descricao.trim().match(RE_PEDAGIO_LEGADO);
  if (!m) return null;
  const [, atrasadoPrefix, dd, mm, yyyy, hm] = m;
  const br = `${dd}/${mm}/${yyyy} ${hm}`;
  if (paga === true) return descricaoPedagio(br, false);
  if (atrasadoPrefix) return descricaoPedagio(br, true);
  return descricaoPedagio(br, false);
}

export function isDescricaoPedagio(descricao: string): boolean {
  return /Pagamento pedágio/i.test(descricao);
}

/** Normaliza títulos legados (`dd-mm-aaaa`) no database local. */
export function normalizarTitulosPedagioNoDb(opts?: {
  dryRun?: boolean;
}): { atualizados: number; exemplos: string[] } {
  const db = loadClienteDespesasDb();
  let atualizados = 0;
  const exemplos: string[] = [];

  for (const m of db.clienteDespesas) {
    if (m.ativo === false) continue;
    if (!isCategoriaPedagio(m.categoria) && !isDescricaoPedagio(m.descricao ?? "")) continue;
    const nova = normalizarDescricaoPedagioLegado(m.descricao ?? "", m.paga);
    if (!nova || nova === m.descricao) continue;
    if (exemplos.length < 3) {
      exemplos.push(`${m.autoInfracao}: ${m.descricao} → ${nova}`);
    }
    if (!opts?.dryRun) {
      m.descricao = nova;
      m.atualizadoEm = new Date().toISOString();
    }
    atualizados++;
  }

  if (!opts?.dryRun && atualizados > 0) saveClienteDespesasDb(db);
  return { atualizados, exemplos };
}

export async function normalizarTitulosPedagioNoDbAsync(opts?: {
  dryRun?: boolean;
}): Promise<{ atualizados: number; exemplos: string[] }> {
  const db = await loadClienteDespesasDbAsync();
  let atualizados = 0;
  const exemplos: string[] = [];
  const changed: ClienteDespesaRegistro[] = [];

  for (const m of db.clienteDespesas) {
    if (m.ativo === false) continue;
    if (!isCategoriaPedagio(m.categoria) && !isDescricaoPedagio(m.descricao ?? "")) continue;
    const nova = normalizarDescricaoPedagioLegado(m.descricao ?? "", m.paga);
    if (!nova || nova === m.descricao) continue;
    if (exemplos.length < 3) {
      exemplos.push(`${m.autoInfracao}: ${m.descricao} → ${nova}`);
    }
    if (!opts?.dryRun) {
      m.descricao = nova;
      m.atualizadoEm = new Date().toISOString();
      changed.push(m);
    }
    atualizados++;
  }

  if (!opts?.dryRun && changed.length) {
    if (await useRelationalStore()) {
      for (const row of changed) {
        await upsertClienteDespesaRowToSql(row as unknown as Record<string, unknown>);
      }
    } else {
      await saveClienteDespesasDbAsync(db);
    }
  }
  return { atualizados, exemplos };
}

function localPassagem(p: PassagemPedagio): string {
  return [p.praca, p.rodovia].filter(Boolean).join(" - ");
}

async function aplicarPassagem(
  placa: string,
  p: PassagemPedagio,
  dryRun: boolean,
): Promise<{ result: SincronizarClienteDespesaResult | null; aviso: string | null }> {
  const dataHoraBr = formatarDataHoraBr(p);
  if (!dataHoraBr) {
    return { result: null, aviso: `passagem ${p.id}: data inválida (${p.dataHoraRaw})` };
  }

  const autoInfracao = `PED-${p.id}`;
  const descricao = descricaoPedagio(dataHoraBr, true);

  if (dryRun) {
    const r = simularSincronizarClienteDespesa(placa, {
      autoInfracao,
      descricao,
      localInfracao: localPassagem(p),
      dataAutuacao: dataHoraBr,
      valorMulta: p.valor,
      situacao: "Em aberto",
      limiteDefesa: "",
      categoria: CATEGORIA_PEDAGIO,
      origem: "pedagio-digital",
      rastreameTipo: "PEDAGIO",
    });
    return { result: r, aviso: r.aviso };
  }

  const r = await sincronizarClienteDespesa(placa, {
    autoInfracao,
    descricao,
    localInfracao: localPassagem(p),
    dataAutuacao: dataHoraBr,
    valorMulta: p.valor,
    situacao: "Em aberto",
    limiteDefesa: "",
    categoria: CATEGORIA_PEDAGIO,
    origem: "pedagio-digital",
    rastreameTipo: "PEDAGIO",
  });
  return { result: r, aviso: r.aviso };
}

/** Processa passagens já obtidas (online ou offline) gravando as em aberto. */
export async function processarPassagens(
  placa: string,
  passagens: PassagemPedagio[],
  opts?: { dryRun?: boolean },
): Promise<SyncPedagiosResult> {
  const result: SyncPedagiosResult = {
    placa: formatPlacaHyphen(placa),
    novos: 0,
    atualizados: 0,
    semAlteracao: 0,
    ignorados: 0,
    avisos: [],
    alteracoes: [],
  };

  for (const p of filtrarStatus(passagens, "aberto")) {
    const { result: r, aviso } = await aplicarPassagem(placa, p, opts?.dryRun === true);
    if (!r) {
      result.ignorados++;
      if (aviso) {
        result.avisos.push(aviso);
        pushIgnorado(result.alteracoes, formatPlacaHyphen(placa), "pedagio", `PED-${p.id}`, aviso);
      }
      continue;
    }
    if (r.acao === "novo") result.novos++;
    else if (r.acao === "atualizado") result.atualizados++;
    else result.semAlteracao++;
    result.alteracoes.push(
      linhaFromClienteDespesa(
        formatPlacaHyphen(placa),
        "pedagio",
        r.registro,
        r.acao,
        aviso ?? r.aviso,
        `PED-${p.id}`,
      ),
    );
    if (aviso) result.avisos.push(`${r.registro.autoInfracao}: ${aviso}`);
  }

  return result;
}

/** Distância de Hamming (Infinity se comprimentos diferentes). */
function hamming(a: string, b: string): number {
  if (a.length !== b.length) return Infinity;
  let d = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) d++;
  return d;
}

/**
 * Mapa `placaAntiga` (compacta) → `placa` atual (compacta), a partir de
 * `veiculos.json`. O pedágio às vezes registra a passagem pela placa
 * pré-Mercosul (ex.: OWN3259 → OWN3C59, QJB0883 → QJB0I83); o vínculo por
 * `placaAntiga` é determinístico (melhor que heurística).
 */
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
    // sem aliases: segue só com match exato/Hamming
  }
  return m;
}

export async function loadAliasesPlacaAsync(): Promise<Map<string, string>> {
  const m = new Map<string, string>();
  try {
    const db = await loadVeiculosDbAsync({ ativo: true });
    for (const v of db.veiculos) {
      const antiga = (v as { placaAntiga?: string }).placaAntiga;
      if (!v.placa || !antiga) continue;
      m.set(compactPlaca(antiga), compactPlaca(v.placa));
    }
  } catch {
    // sem aliases
  }
  return m;
}

/**
 * Resolve a placa registrada na passagem para a placa cadastrada da frota:
 * 1) match exato; 2) `placaAntiga` (determinístico); 3) única placa da frota a
 * distância de Hamming 1 (fallback). Sem correspondência, mantém a lida.
 */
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

/**
 * Agrupa passagens (de várias placas) por placa compacta. Com `frota`,
 * religa placas registradas pela placa antiga/mal lida ao veículo cadastrado.
 */
async function agruparPorPlacaAsync(
  passagens: PassagemPedagio[],
  frota?: string[],
): Promise<Map<string, PassagemPedagio[]>> {
  const frotaCompact = (frota ?? []).map(compactPlaca).filter(Boolean);
  const aliases = frotaCompact.length ? await loadAliasesPlacaAsync() : new Map<string, string>();
  const m = new Map<string, PassagemPedagio[]>();
  for (const p of passagens) {
    const lida = compactPlaca(p.placa);
    if (!lida) continue;
    const k = frotaCompact.length ? resolverPlacaFrota(lida, frotaCompact, aliases) : lida;
    const arr = m.get(k);
    if (arr) arr.push(p);
    else m.set(k, [p]);
  }
  return m;
}

function agruparPorPlaca(
  passagens: PassagemPedagio[],
  frota?: string[],
): Map<string, PassagemPedagio[]> {
  const frotaCompact = (frota ?? []).map(compactPlaca).filter(Boolean);
  const aliases = frotaCompact.length ? loadAliasesPlaca() : new Map<string, string>();
  const m = new Map<string, PassagemPedagio[]>();
  for (const p of passagens) {
    const lida = compactPlaca(p.placa);
    if (!lida) continue;
    const k = frotaCompact.length ? resolverPlacaFrota(lida, frotaCompact, aliases) : lida;
    const arr = m.get(k);
    if (arr) arr.push(p);
    else m.set(k, [p]);
  }
  return m;
}

/** Lê um JSON capturado (DevTools) e processa UMA placa, sem chamar a API. */
export async function processarPassagensJson(
  placa: string,
  jsonPath: string,
  opts?: { dryRun?: boolean },
): Promise<SyncPedagiosResult> {
  const raw = JSON.parse(fs.readFileSync(path.resolve(jsonPath), "utf8"));
  const alvo = compactPlaca(placa);
  const passagens = extrairPassagens(raw).filter((p) => compactPlaca(p.placa) === alvo);
  return processarPassagens(placa, passagens, opts);
}

/**
 * Lê um JSON capturado (resposta de `list-logado`, com várias placas) e processa
 * todas as placas ATIVAS da frota — sem chamar a API (não depende da sessão).
 */
export async function processarPassagensJsonLote(
  jsonPath: string,
  opts?: { dryRun?: boolean; placa?: string },
): Promise<SyncPedagiosResult[]> {
  const raw = JSON.parse(fs.readFileSync(path.resolve(jsonPath), "utf8"));
  return processarPassagensPayloadLote(raw, opts);
}

/**
 * Mesmo que `processarPassagensJsonLote`, mas recebe a resposta de `list-logado`
 * já lida (payload enviado pelo cliente via API). Não abre ficheiro nem portal.
 */
export async function processarPassagensPayloadLote(
  raw: unknown,
  opts?: { dryRun?: boolean; placa?: string },
): Promise<SyncPedagiosResult[]> {
  const placas = await loadPlacasParaSyncAsync(opts?.placa);
  const porPlaca = await agruparPorPlacaAsync(extrairPassagens(raw), placas);
  return Promise.all(
    placas.map((placa) =>
      processarPassagens(placa, porPlaca.get(compactPlaca(placa)) ?? [], {
        dryRun: opts?.dryRun,
      }),
    ),
  );
}

/** Consulta o portal e grava as passagens em aberto de uma placa. */
export async function sincronizarPedagiosVeiculo(
  placa: string,
  opts?: { dryRun?: boolean },
): Promise<SyncPedagiosResult> {
  const passagens = await listarPassagens(placa, { status: "aberto" });
  return processarPassagens(placa, passagens, opts);
}

function loadPlacasFrota(placaFiltro?: string): string[] {
  const p = path.join(REPO_ROOT, "database", "veiculos.json");
  const j = JSON.parse(fs.readFileSync(p, "utf8")) as {
    veiculos?: { placa?: string; ativo?: boolean }[];
  };
  const filtro = placaFiltro ? formatPlacaHyphen(placaFiltro) : null;
  return (j.veiculos ?? [])
    .filter((v) => v.ativo !== false)
    .map((v) => v.placa)
    .filter((p): p is string => !!p)
    .filter((p) => !filtro || formatPlacaHyphen(p) === filtro);
}

async function loadPlacasFrotaAsync(placaFiltro?: string): Promise<string[]> {
  const db = await loadVeiculosDbAsync({
    ativo: true,
    placa: placaFiltro,
    tipoFrota: "locacao",
  });
  const filtro = placaFiltro ? formatPlacaHyphen(placaFiltro) : null;
  return db.veiculos
    .map((v) => v.placa)
    .filter((p): p is string => !!p)
    .filter((p) => !filtro || formatPlacaHyphen(p) === filtro);
}

export async function loadPlacasParaSyncAsync(placaFiltro?: string): Promise<string[]> {
  const list = await loadPlacasFrotaAsync(placaFiltro);
  if (placaFiltro && list.length === 0) {
    const db = await loadVeiculosDbAsync({ placa: placaFiltro });
    const alvo = formatPlacaHyphen(placaFiltro);
    const existe = db.veiculos.find((v) => v.placa && formatPlacaHyphen(v.placa) === alvo);
    if (existe && existe.ativo === false) {
      throw new Error(`Placa ${alvo} está inativa — sync ocorre só para ativos.`);
    }
    throw new Error(`Placa não encontrada: ${placaFiltro}`);
  }
  return list;
}

export function loadPlacasParaSync(placaFiltro?: string): string[] {
  const list = loadPlacasFrota(placaFiltro);
  if (placaFiltro && list.length === 0) {
    const p = path.join(REPO_ROOT, "database", "veiculos.json");
    const j = JSON.parse(fs.readFileSync(p, "utf8")) as {
      veiculos?: { placa?: string; ativo?: boolean }[];
    };
    const alvo = formatPlacaHyphen(placaFiltro);
    const existe = (j.veiculos ?? []).find(
      (v) => v.placa && formatPlacaHyphen(v.placa) === alvo,
    );
    if (existe) {
      throw new Error(`Placa ${alvo} está inativa em veiculos.json — sync ocorre só para ativos.`);
    }
    throw new Error(`Placa não encontrada em veiculos.json: ${placaFiltro}`);
  }
  return list;
}

/**
 * Sincroniza a frota (ou uma placa) consultando o portal numa ÚNICA chamada
 * (`list-logado` aceita todas as placas). Mais robusto que N pedidos, já que a
 * sessão do BFF é curta.
 */
export async function sincronizarPedagiosFrota(opts?: {
  placa?: string;
  dryRun?: boolean;
  onProgress?: (done: number, total: number, falhas: number) => void;
}): Promise<SyncPedagiosResult[]> {
  if (!opts?.dryRun) await normalizarCategoriaPedagioNoDb();

  const placas = await loadPlacasParaSyncAsync(opts?.placa);
  if (placas.length === 0) return [];

  const total = placas.length;
  let falhasAcum = 0;
  opts?.onProgress?.(0, total, 0);

  let porPlaca: Map<string, PassagemPedagio[]>;
  try {
    porPlaca = await agruparPorPlacaAsync(await listarPassagensLote(placas, { status: "aberto" }), placas);
  } catch (e) {
    // Sessão inválida/expirada: aborta cedo com mensagem clara (recapturar
    // PEDAGIO_DIGITAL_COOKIE + PEDAGIO_DIGITAL_CSRF) em vez de devolver o mesmo
    // aviso repetido por placa, fingindo que processou a frota.
    if (e instanceof PedagioAuthError) throw e;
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

  const results: SyncPedagiosResult[] = [];
  for (let i = 0; i < placas.length; i++) {
    const placa = placas[i]!;
    const r = await processarPassagens(placa, porPlaca.get(compactPlaca(placa)) ?? [], {
      dryRun: opts?.dryRun,
    });
    results.push(r);
    if (r.avisos.length > 0) falhasAcum++;
    opts?.onProgress?.(i + 1, total, falhasAcum);
  }
  return results;
}
