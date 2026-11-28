import { compactPlaca } from "./placa.js";
import { loadVeiculosDb } from "./veiculosDb.js";

/**
 * UF de registro de um veículo, em maiúsculas. Vazio quando ausente
 * (assume-se SC por histórico). Define qual DETRAN consultar:
 * "RS" → tool detran-rs; demais → detran-sc. A frota vem do banco.
 */
export function ufRegistroDaPlaca(placa: string): string {
  const key = compactPlaca(placa);
  const v = loadVeiculosDb().veiculos.find((x) => x.placa && compactPlaca(x.placa) === key);
  return String(v?.ufRegistro ?? "").toUpperCase();
}
