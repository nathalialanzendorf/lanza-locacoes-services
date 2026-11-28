import {
  compactPlaca,
  excluirPlacaPorPlaca,
  findVeiculoByPlaca,
  formatPlacaHyphen,
  consultarDebitosAvulsos,
  listarPassagens,
  listarPassagensLote,
  listarVeiculosPedagio,
  loadPlacasParaSync,
  loadPlacasParaSyncAsync,
  placasIguais,
  registrarPlaca,
  type PassagemPedagio,
  type PassagemStatus,
} from "../lib-imports.js";
import { HttpError } from "../http.js";

function modeloComposto(v: {
  modelo?: string;
  marca?: string;
  marcaModelo?: string;
  ano?: number | string;
  anoModelo?: string;
  cor?: string;
}): string | null {
  let modelo = v.modelo?.trim();
  if (!modelo && v.marcaModelo) {
    const mm = String(v.marcaModelo).trim();
    modelo = mm.includes("/") ? mm.split("/").slice(1).join("/").trim() : mm;
  }
  if (!modelo) return null;
  const ano = v.ano ?? (v.anoModelo ? String(v.anoModelo).split("/")[0]?.trim() : undefined);
  return [modelo, v.marca, ano, v.cor]
    .map((x) => (x == null ? "" : String(x).trim()))
    .filter(Boolean)
    .join(" ");
}

export async function listarVeiculosPortal() {
  const items = await listarVeiculosPedagio();
  return { total: items.length, items };
}

export async function registrarVeiculoPortal(input: {
  placa: string;
  modelo?: string;
  marca?: string;
  ano?: string | number;
  cor?: string;
}) {
  const placa = input.placa?.trim();
  if (!placa) throw new HttpError(400, 'Campo "placa" é obrigatório');

  const local = findVeiculoByPlaca(placa);
  const modelo =
    input.modelo?.trim() ??
    (local ? modeloComposto(local) : null);
  if (!modelo) {
    throw new HttpError(
      400,
      "Modelo não informado e veículo não encontrado em veiculos.json",
    );
  }

  const r = await registrarPlaca({
    placa,
    modelo,
    marca: input.marca ?? local?.marca,
    ano: input.ano ?? local?.ano ?? local?.anoModelo?.split("/")[0],
    cor: input.cor ?? local?.cor,
  });
  if (!r.ok) {
    throw new HttpError(r.status || 502, `Falha ao registrar placa: ${r.body.slice(0, 200)}`);
  }
  return r;
}

export async function excluirVeiculoPortal(placa: string, dryRun = false) {
  if (!placa?.trim()) throw new HttpError(400, "Placa obrigatória");
  if (dryRun) {
    const lista = await listarVeiculosPedagio();
    const v = lista.find((x) => placasIguais(x.placa, placa));
    return {
      dryRun: true,
      placa: formatPlacaHyphen(placa),
      encontrada: Boolean(v),
      id: v?.id ?? null,
    };
  }
  return excluirPlacaPorPlaca(placa);
}

function serializarPassagens(items: PassagemPedagio[]) {
  return items.map(({ id, placa, dataHoraRaw, dataHoraIso, valor, praca, rodovia, emAberto }) => ({
    id,
    placa,
    dataHoraRaw,
    dataHoraIso,
    passagemEm: dataHoraRaw || dataHoraIso,
    valor,
    praca,
    pracaNome: praca,
    rodovia,
    emAberto,
  }));
}

export async function listarPassagensConsultaAvulsa(placa: string) {
  if (!placa?.trim()) throw new HttpError(400, "Placa obrigatória");
  try {
    const items = await consultarDebitosAvulsos(placa);
    return {
      placa: formatPlacaHyphen(placa),
      status: "aberto" as const,
      fonte: "consulta-avulsa",
      total: items.length,
      items: serializarPassagens(items),
    };
  } catch (err) {
    if (err instanceof HttpError) throw err;
    const message = err instanceof Error ? err.message : "Falha na consulta avulsa.";
    throw new HttpError(502, message);
  }
}

export async function listarPassagensPlaca(
  placa: string,
  status: PassagemStatus = "aberto",
) {
  if (!placa?.trim()) throw new HttpError(400, "Placa obrigatória");
  const items = await listarPassagens(placa, { status });
  return {
    placa: formatPlacaHyphen(placa),
    status,
    total: items.length,
    items: serializarPassagens(items),
  };
}

export async function listarPassagensFrota(
  status: PassagemStatus = "aberto",
  placaFiltro?: string,
) {
  const todasPlacas = await loadPlacasParaSyncAsync();
  const placas = placaFiltro?.trim()
    ? todasPlacas.filter((p) => placasIguais(p, placaFiltro))
    : todasPlacas;
  const items = placas.length ? await listarPassagensLote(placas, { status }) : [];
  return {
    placas: placas.map(formatPlacaHyphen),
    status,
    total: items.length,
    items: serializarPassagens(items),
  };
}

export async function conferirPlacasPortal(registrar = false) {
  const locais = await loadPlacasParaSyncAsync();
  const portal = await listarVeiculosPedagio();
  const portalSet = new Set(portal.map((v) => compactPlaca(v.placa)));
  const localSet = new Set(locais.map((p) => compactPlaca(p)));

  const faltam = locais.filter((p) => !portalSet.has(compactPlaca(p)));
  const extras = portal.filter((v) => !localSet.has(compactPlaca(v.placa)));

  const registrados: { placa: string; ok: boolean; detalhe?: string }[] = [];
  if (registrar && faltam.length) {
    for (const p of faltam) {
      const local = findVeiculoByPlaca(p);
      const modelo = local ? modeloComposto(local) : null;
      if (!modelo) {
        registrados.push({
          placa: formatPlacaHyphen(p),
          ok: false,
          detalhe: "sem modelo em veiculos.json",
        });
        continue;
      }
      try {
        const r = await registrarPlaca({
          placa: p,
          modelo,
          marca: local?.marca,
          ano: local?.ano ?? local?.anoModelo?.split("/")[0],
          cor: local?.cor,
        });
        registrados.push({
          placa: r.placa,
          ok: r.ok,
          detalhe: r.ok ? undefined : `HTTP ${r.status}`,
        });
      } catch (e) {
        registrados.push({
          placa: formatPlacaHyphen(p),
          ok: false,
          detalhe: e instanceof Error ? e.message : String(e),
        });
      }
    }
  }

  return {
    local: locais.length,
    portal: portal.length,
    cadastradas: locais.length - faltam.length,
    faltam: faltam.map(formatPlacaHyphen),
    extras: extras.map((v) => ({ placa: v.placa, modelo: v.modelo })),
    registrados,
  };
}
