/**
 * Parceiros e vínculos veículo–parceiro.
 * Com Postgres, lê lanza.parceiros e lanza.parceiro_veiculo_vinculos.
 * O caminho database/*.json só entra como chave do store quando o backend é arquivo.
 */
import path from "node:path";

import {
  loadJsonDocument,
  loadJsonDocumentForApi,
  loadParceirosFromSql,
  loadVinculosFromSql,
  PostgresNaoConfiguradoError,
  useRelationalStore,
} from "@lanza/db";

import { REPO_ROOT } from "./repoRoot.js";

export type ParceiroNome = { id: string; nome: string };
export type VinculoVeiculoParceiro = { veiculoId: string; parceiroId: string };

export type ParceirosEVinculos = {
  parceiros: ParceiroNome[];
  vinculos: VinculoVeiculoParceiro[];
};

const DB_PARCEIROS = path.join(REPO_ROOT, "database", "parceiros.json");
const DB_VINCULOS = path.join(REPO_ROOT, "database", "parceiro-veiculo.json");

export function loadParceirosEVinculos(): ParceirosEVinculos {
  try {
    const parceiros =
      loadJsonDocument<{ parceiros?: ParceiroNome[] }>(DB_PARCEIROS).parceiros ?? [];
    const vinculos =
      loadJsonDocument<{ vinculos?: VinculoVeiculoParceiro[] }>(DB_VINCULOS).vinculos ?? [];
    return { parceiros, vinculos };
  } catch (e) {
    if (e instanceof PostgresNaoConfiguradoError) throw e;
    return { parceiros: [], vinculos: [] };
  }
}

export async function loadParceirosEVinculosAsync(): Promise<ParceirosEVinculos> {
  if (await useRelationalStore()) {
    const [parceiros, vinculos] = await Promise.all([
      loadParceirosFromSql(),
      loadVinculosFromSql(),
    ]);
    return { parceiros: parceiros.parceiros, vinculos: vinculos.vinculos };
  }
  const [parceiros, vinculos] = await Promise.all([
    loadJsonDocumentForApi<{ parceiros?: ParceiroNome[] }>(DB_PARCEIROS, { parceiros: [] }),
    loadJsonDocumentForApi<{ vinculos?: VinculoVeiculoParceiro[] }>(DB_VINCULOS, { vinculos: [] }),
  ]);
  return { parceiros: parceiros.parceiros ?? [], vinculos: vinculos.vinculos ?? [] };
}

/** veiculoId → nome do parceiro. */
export function mapaParceiroPorVeiculo(data: ParceirosEVinculos): Map<string, string> {
  const nomes = new Map(data.parceiros.map((p) => [p.id, p.nome]));
  const map = new Map<string, string>();
  for (const v of data.vinculos) {
    const nome = nomes.get(v.parceiroId);
    if (nome) map.set(v.veiculoId, nome);
  }
  return map;
}
