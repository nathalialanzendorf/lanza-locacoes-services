import path from "node:path";

import {
  editarClienteDespesa,
  isClienteDespesaEmAberto,
  loadClienteDespesasDbAsync,
  type ClienteDespesaRegistro,
} from "./clienteDespesasDb.js";
import {
  listarContratosClienteVeiculo,
  loadContratosDbAsync,
  type ContratoRegistro,
} from "./contratosDb.js";
import { placasIguais } from "./placa.js";
import { StatusContrato } from "./domain/index.js";

function normPasta(p: string | null | undefined): string {
  const s = String(p ?? "").trim();
  if (!s) return "";
  return path.normalize(s).toLowerCase();
}

function despesaNaPasta(d: ClienteDespesaRegistro, pasta: string | null | undefined): boolean {
  const alvo = normPasta(pasta);
  if (!alvo) return false;
  return normPasta(d.condutorContrato) === alvo;
}

/** Contratos anteriores do mesmo locatário + veículo (cadeia + encerrados). */
export function listarContratosAnterioresDoContrato(
  contrato: ContratoRegistro,
  contratos?: ContratoRegistro[],
): ContratoRegistro[] {
  const todos = contratos ?? [];
  const out: ContratoRegistro[] = [];
  const vistos = new Set<string>([contrato.id]);

  let cur: ContratoRegistro | undefined = contrato;
  while (cur?.contratoAnteriorId?.trim()) {
    const ant = todos.find((c) => c.id === cur!.contratoAnteriorId!.trim());
    if (!ant || vistos.has(ant.id)) break;
    out.push(ant);
    vistos.add(ant.id);
    cur = ant;
  }

  const irmaos = listarContratosClienteVeiculo(
    {
      placa: contrato.placa,
      veiculoId: contrato.veiculoId,
      clienteId: contrato.clienteId,
      clienteNome: contrato.clienteNome,
    },
    todos,
  );
  for (const c of irmaos) {
    if (vistos.has(c.id) || c.id === contrato.id) continue;
    if (c.status !== StatusContrato.Encerrado) continue;
    out.push(c);
    vistos.add(c.id);
  }

  return out.sort((a, b) => (b.versao ?? 1) - (a.versao ?? 1));
}

export function despesaAbertaDeContratoAnterior(
  d: ClienteDespesaRegistro,
  contratoAtual: ContratoRegistro,
  contratosAnteriores: ContratoRegistro[],
  opts?: { incluirPastaAtual?: boolean },
): boolean {
  if (!isClienteDespesaEmAberto(d)) return false;
  if (!placasIguais(d.veiculoId, contratoAtual.placa)) return false;
  const naPastaAtual = despesaNaPasta(d, contratoAtual.pastaContrato);
  if (naPastaAtual) {
    return opts?.incluirPastaAtual === true;
  }

  const clienteId = contratoAtual.clienteId?.trim() ?? "";
  const pastasAnteriores = contratosAnteriores
    .map((c) => normPasta(c.pastaContrato))
    .filter(Boolean);

  if (d.condutorContrato && pastasAnteriores.includes(normPasta(d.condutorContrato))) {
    return true;
  }

  if (clienteId && d.condutorId === clienteId) {
    const pastaDesp = normPasta(d.condutorContrato);
    if (!pastaDesp) return true;
    const pastaAtual = normPasta(contratoAtual.pastaContrato);
    if (pastaAtual && pastaDesp !== pastaAtual) {
      return pastasAnteriores.length === 0 || pastasAnteriores.includes(pastaDesp);
    }
  }

  return false;
}

export async function listarDespesasAbertasContratosAnteriores(
  contratoId: string,
  opts?: { incluirPastaAtual?: boolean },
): Promise<{
  contrato: ContratoRegistro;
  contratosAnteriores: ContratoRegistro[];
  despesas: ClienteDespesaRegistro[];
}> {
  const contratosDb = await loadContratosDbAsync();
  const contrato = contratosDb.contratos.find((c) => c.id === contratoId.trim());
  if (!contrato) {
    throw new Error("Contrato não encontrado.");
  }
  if (contrato.status !== StatusContrato.Ativo) {
    throw new Error("Só é possível incluir despesas em contratos ativos.");
  }

  const contratosAnteriores = listarContratosAnterioresDoContrato(contrato, contratosDb.contratos);
  const despesasDb = await loadClienteDespesasDbAsync();
  const despesas = despesasDb.clienteDespesas.filter((d) =>
    despesaAbertaDeContratoAnterior(d, contrato, contratosAnteriores, opts),
  );

  return { contrato, contratosAnteriores, despesas };
}

export async function incluirDespesasContratosAnterioresNoContrato(
  contratoId: string,
  opts?: { despesaIds?: string[] },
): Promise<{
  contrato: ContratoRegistro;
  incluidas: ClienteDespesaRegistro[];
  ignoradas: number;
}> {
  const { contrato, contratosAnteriores, despesas } =
    await listarDespesasAbertasContratosAnteriores(contratoId);

  const idsPermitidos = opts?.despesaIds?.map((id) => id.trim()).filter(Boolean);
  const filtradas =
    idsPermitidos?.length ?
      despesas.filter((d) => idsPermitidos.includes(d.id) || idsPermitidos.includes(d.autoInfracao.trim()))
    : despesas;

  const pastaNova = contrato.pastaContrato?.trim() ?? "";
  const clienteId = contrato.clienteId?.trim() ?? "";
  const incluidas: ClienteDespesaRegistro[] = [];

  for (const d of filtradas) {
    const patch: Parameters<typeof editarClienteDespesa>[1] = {};
    if (pastaNova) patch.condutorContrato = pastaNova;
    if (clienteId && !d.condutorId?.trim()) patch.condutorId = clienteId;
    const r = await editarClienteDespesa(d.id || d.autoInfracao, patch);
    if (r?.registro) incluidas.push(r.registro);
  }

  return {
    contrato,
    incluidas,
    ignoradas: despesas.length - filtradas.length,
  };
}
