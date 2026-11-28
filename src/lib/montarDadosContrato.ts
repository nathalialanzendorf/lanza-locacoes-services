import path from "node:path";

import {
  loadClientesDb,
  loadClientesDbAsync,
  type ClienteRegistro,
} from "./clientesDb.js";
import {
  addDays,
  fmtDataBr,
  fmtHoraBr,
  parseDataBr,
  type ContratoExtraido,
} from "./contratoExtrair.js";
import {
  resolverNomeArquivoContrato,
  resolverPastaContratoFromDados,
  type CaucaoParcelas,
  type CaucaoSemanalParcelado,
  type GerarContratoDados,
  type SemanaParcelas,
} from "./docxGerar.js";
import { gerarDatasParcelasPorTipo } from "./caucaoParcelas.js";
import { defaultContratosDir } from "./lanzaPaths.js";
import { formatPlacaHyphen, placasIguais } from "./placa.js";
import { REPO_ROOT } from "./repoRoot.js";
import { TipoContrato } from "./domain/tipoLocacao.js";
import {
  loadVeiculosDb,
  loadVeiculosDbAsync,
  type VeiculoRegistro,
} from "./veiculosDb.js";

const DEFAULT_TEMPLATE = path.join(
  REPO_ROOT,
  "templates",
  "contratos",
  "Contrato - Modelo v3.docx",
);

export type ClienteDb = ClienteRegistro;

type EnderecoCliente = {
  logradouro?: string;
  numero?: string;
  complemento?: string;
  bairro?: string;
  cidade?: string;
  uf?: string;
  cep?: string;
};

function enderecoCliente(c: ClienteDb): EnderecoCliente {
  const raw = c.endereco;
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as EnderecoCliente;
  }
  return {};
}

export type VeiculoDb = VeiculoRegistro & {
  /**
   * Pasta do veículo em "Aluguel Carros" onde ficam os contratos (ex.:
   * "Felipe - FORD FOCUS 2013-2014"). Aceita nome relativo (resolvido sob
   * defaultContratosDir()) ou caminho absoluto. Quando presente, os contratos
   * são gerados DENTRO desta pasta.
   */
  pastaVeiculo?: string;
};

export type MontarContratoDbInput = {
  /** @deprecated prefer veiculoId */
  placa?: string;
  veiculoId?: string;
  /** @deprecated prefer clienteId */
  cpf?: string;
  clienteId?: string;
  /** Busca parcial por nome (use --cpf se houver ambiguidade). */
  clienteNome?: string;
  /** Contrato ativo selecionado na renovação (permite trocar veículo). */
  contratoRenovarId?: string;
  semana: number;
  caucao: number;
  periodo?: string;
  dias?: number;
  inicio?: string;
  fim?: string;
  hora?: string;
  diaPagamento?: string;
  cnhArquivo?: string;
  /** Valor da diária (atraso / contrato diária). Default 120. */
  diaria?: number;
  /** Valor mensal (contrato mensal). */
  mensal?: number;
  /** Modalidade: semanal | diaria | mensal. Default semanal. */
  tipoContrato?: "semanal" | "diaria" | "mensal";
  template?: string;
  contratosDir?: string;
  /** Saldo de caução em aberto (cláusula 3.3 — modo com datas). */
  caucaoSaldoAberto?: number;
  /** Número de parcelas de caução (--caucao-parcelas). */
  caucaoParcelasN?: number;
  /** Valor de cada parcela de caução (--caucao-valor-parcela). */
  caucaoValorParcela?: number;
  /** Datas das parcelas de caução, separadas por vírgula (DD/MM/AAAA). */
  caucaoDatas?: string;
  caucaoParcelas?: CaucaoParcelas;
  caucaoSemanalParcelado?: CaucaoSemanalParcelado;
  /** Entrada da 1ª semana/período na retirada (cláusula 3.2). */
  semanaEntrada?: number;
  /** Na renovação, transferir despesas em aberto de contratos anteriores para o novo contrato. */
  incluirDespesasContratoAnterior?: boolean;
  /** Parcelas restantes do parcelamento do 1º período (cláusula 3.2). */
  semanaParcelasN?: number;
  /** Valor adicional por parcela no parcelamento (cláusula 3.2). */
  semanaValorParcela?: number;
  /** Datas DD/MM/AAAA das parcelas do 1º período (vírgula), opcional. */
  semanaDatas?: string;
  semanaParcelas?: SemanaParcelas;
  assinatura?: { cidade?: string; estado?: string; data?: string };
};

const PERIODO_DIAS: Record<string, number> = {
  diaria: 1,
  "1 semana": 7,
  semana: 7,
  "15 dias": 15,
  "3 meses": 90,
  "6 meses": 180,
  "1 ano": 365,
  ano: 365,
};

function normNome(s: string): string {
  return s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toUpperCase()
    .replace(/\s+/g, " ")
    .trim();
}

function normCpfDigits(cpf: string | null | undefined): string {
  return (cpf ?? "").replace(/\D/g, "");
}

function strField(v: unknown): string {
  if (v == null) return "";
  return String(v).trim();
}

function findClienteDbInList(
  list: ClienteDb[],
  opts: { cpf?: string; nome?: string; clienteId?: string },
): ClienteDb {
  if (list.length === 0) {
    if (opts.clienteId?.trim()) {
      throw new Error(
        `Cliente id ${opts.clienteId.trim()} não encontrado — verifique o cadastro no PostgreSQL.`,
      );
    }
    throw new Error(
      "Nenhum cliente encontrado para gerar o contrato — use cadastro-cliente ou informe clienteId.",
    );
  }

  if (opts.clienteId?.trim()) {
    const id = opts.clienteId.trim();
    const c = list.find((x) => x.id === id);
    if (!c) {
      throw new Error(`Cliente id ${id} não encontrado em lanza.clientes — use cadastro-cliente.`);
    }
    return c;
  }

  const cpf = opts.cpf;
  if (cpf) {
    const key = normCpfDigits(cpf);
    const c = list.find((x) => normCpfDigits(x.cpf) === key);
    if (!c) {
      throw new Error(
        `Cliente com CPF ${cpf} não encontrado em lanza.clientes — use cadastro-cliente.`,
      );
    }
    return c;
  }

  if (opts.nome) {
    const n = normNome(opts.nome);
    const matches = list.filter((x) => {
      const xn = normNome(x.nome);
      return xn.includes(n) || n.includes(xn);
    });
    if (matches.length === 0) {
      throw new Error(
        `Cliente "${opts.nome}" não encontrado em lanza.clientes — use cadastro-cliente ou informe --cpf.`,
      );
    }
    if (matches.length > 1) {
      throw new Error(
        `Vários clientes para "${opts.nome}": ${matches.map((m) => `${m.nome} (${m.cpf})`).join("; ")} — use --cpf.`,
      );
    }
    return matches[0]!;
  }

  throw new Error("Informe --cpf ou --cliente (nome do locatário).");
}

function findVeiculoDbInList(
  list: VeiculoDb[],
  opts: { placa?: string; veiculoId?: string },
): VeiculoDb {
  if (list.length === 0) {
    if (opts.veiculoId?.trim()) {
      throw new Error(
        `Veículo id ${opts.veiculoId.trim()} não encontrado — verifique o cadastro no PostgreSQL.`,
      );
    }
    throw new Error(
      "Nenhum veículo encontrado — use cadastro-veiculo ou informe veiculoId.",
    );
  }

  if (opts.veiculoId?.trim()) {
    const id = opts.veiculoId.trim();
    const byId = list.find((x) => x.id === id);
    if (byId) return byId;
    throw new Error(`Veículo id ${id} não encontrado — use cadastro-veiculo.`);
  }

  const placa = opts.placa?.trim();
  if (!placa) {
    throw new Error("Informe veiculoId ou placa do veículo.");
  }

  const v = list.find((x) => placasIguais(x.placa, placa));
  if (!v) {
    throw new Error(
      `Placa ${formatPlacaHyphen(placa)} não encontrada — use cadastro-veiculo.`,
    );
  }
  return v;
}

export function findClienteDb(cpf?: string, nome?: string, clienteId?: string): ClienteDb {
  return findClienteDbInList(loadClientesDb().clientes, { cpf, nome, clienteId });
}

export async function findClienteDbAsync(
  cpf?: string,
  nome?: string,
  clienteId?: string,
): Promise<ClienteDb> {
  const id = clienteId?.trim();
  const db = await loadClientesDbAsync(
    id
      ? { ids: [id] }
      : {
          cpf,
          nome,
        },
  );
  return findClienteDbInList(db.clientes, { cpf, nome, clienteId: id });
}

export async function findClienteFromDadosAsync(dados: GerarContratoDados): Promise<ClienteDb> {
  return findClienteDbAsync(
    dados.cliente.cpf?.trim() || undefined,
    dados.cliente.nome,
    dados.cliente.id,
  );
}

export function findVeiculoDb(placa?: string, veiculoId?: string): VeiculoDb {
  return findVeiculoDbInList(loadVeiculosDb().veiculos, { placa, veiculoId });
}

export async function findVeiculoDbAsync(placa?: string, veiculoId?: string): Promise<VeiculoDb> {
  const id = veiculoId?.trim();
  const placaNorm = placa?.trim();
  const db = await loadVeiculosDbAsync(
    id ? { veiculoId: id } : placaNorm ? { placa: placaNorm } : undefined,
  );
  return findVeiculoDbInList(db.veiculos, { placa: placaNorm, veiculoId: id });
}

export async function findVeiculoFromDadosAsync(dados: GerarContratoDados): Promise<VeiculoDb> {
  const id = dados.veiculo.id?.trim();
  return findVeiculoDbAsync(id ? undefined : dados.veiculo.placa, id);
}

export async function findVeiculoFromInputAsync(input: MontarContratoDbInput): Promise<VeiculoDb> {
  const id = input.veiculoId?.trim();
  return findVeiculoDbAsync(id ? undefined : input.placa, id);
}

/**
 * Resolve o diretório onde o contrato será gerado.
 * Prioridade: --contratos-dir explícito > pastaVeiculo do veículo > raiz padrão.
 * `pastaVeiculo` pode ser nome relativo (sob a raiz) ou caminho absoluto.
 */
export function resolverContratosDir(veiculo: VeiculoDb, contratosDirInput?: string): string {
  if (contratosDirInput && contratosDirInput.trim()) return contratosDirInput;
  const pasta = strField(veiculo.pastaVeiculo);
  if (pasta) {
    return path.isAbsolute(pasta) ? pasta : path.join(defaultContratosDir(), pasta);
  }
  return defaultContratosDir();
}

export function periodoParaDias(periodo?: string, dias?: number): number {
  if (dias != null && Number.isFinite(dias) && dias > 0) return Math.round(dias);
  if (!periodo) return 90;
  const key = periodo.trim().toLowerCase();
  const d = PERIODO_DIAS[key];
  if (d) return d;
  const n = parseInt(key, 10);
  if (Number.isFinite(n) && n > 0) return n;
  throw new Error(
    `Período inválido: "${periodo}". Use: diaria, 1 semana, 15 dias, 3 meses, 6 meses, 1 ano ou --dias N.`,
  );
}

function validarEnderecoCliente(c: ClienteDb): void {
  const e = enderecoCliente(c);
  const faltando: string[] = [];
  if (!strField(e.logradouro)) faltando.push("logradouro");
  if (!strField(e.bairro)) faltando.push("bairro");
  if (!strField(e.cidade)) faltando.push("cidade");
  if (!strField(e.uf)) faltando.push("uf");
  if (faltando.length > 0) {
    throw new Error(
      `Endereço incompleto para ${c.nome} (${faltando.join(", ")}) — complete no cadastro do cliente antes de gerar o contrato.`,
    );
  }
}

function mapVeiculo(v: VeiculoDb): Record<string, string> & { id?: string } {
  return {
    id: v.id,
    placa: formatPlacaHyphen(v.placa),
    marcaModelo: strField(v.marcaModelo),
    fipeModelo: strField(v.fipeModelo),
    chassi: strField(v.chassi),
    renavam: strField(v.renavam),
    anoModelo: strField(v.anoModelo),
    cor: strField(v.cor),
    fipe: strField(v.fipe || v.fipeValor),
  };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function parseDatasLista(raw: string): string[] {
  return raw
    .split(/[,;]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function validarDataBr(s: string): void {
  if (!/^\d{2}\/\d{2}\/\d{4}$/.test(s)) {
    throw new Error(`Data inválida "${s}" — use DD/MM/AAAA.`);
  }
}

/** Resolve flags/JSON de parcelamento para cláusulas 3.2 e 3.3. */
export function resolverParcelamentoContrato(input: MontarContratoDbInput): {
  caucaoParcelas?: CaucaoParcelas;
  caucaoSemanalParcelado?: CaucaoSemanalParcelado;
  semanaParcelas?: SemanaParcelas;
} {
  const out: {
    caucaoParcelas?: CaucaoParcelas;
    caucaoSemanalParcelado?: CaucaoSemanalParcelado;
    semanaParcelas?: SemanaParcelas;
  } = {};

  if (input.caucaoParcelas) {
    out.caucaoParcelas = input.caucaoParcelas;
  } else if (input.caucaoSemanalParcelado) {
    out.caucaoSemanalParcelado = input.caucaoSemanalParcelado;
  } else if (
    input.caucaoParcelasN != null ||
    input.caucaoValorParcela != null ||
    input.caucaoSaldoAberto != null ||
    input.caucaoDatas
  ) {
    if (input.caucaoParcelasN == null || input.caucaoValorParcela == null) {
      throw new Error(
        "Parcelamento de caução requer --caucao-parcelas e --caucao-valor-parcela.",
      );
    }
    const parcelas = input.caucaoParcelasN;
    const valorParcela = input.caucaoValorParcela;
    const totalParc = round2(parcelas * valorParcela);

    if (input.caucaoSaldoAberto != null || input.caucaoDatas) {
      if (input.caucaoSaldoAberto == null) {
        throw new Error(
          "Saldo de caução em aberto requer --caucao-saldo-aberto.",
        );
      }
      const datas = input.caucaoDatas
        ? parseDatasLista(input.caucaoDatas)
        : gerarDatasParcelasPorTipo(
            input.inicio?.trim() || fmtDataBr(new Date()),
            parcelas,
            {
              tipoContrato: input.tipoContrato,
              diaPagamento: input.diaPagamento,
            },
          );
      if (datas.length !== parcelas) {
        throw new Error(
          `--caucao-datas (${datas.length}) deve ter ${parcelas} data(s), igual a --caucao-parcelas.`,
        );
      }
      for (const d of datas) validarDataBr(d);
      if (Math.abs(input.caucaoSaldoAberto - totalParc) > 0.01) {
        throw new Error(
          `--caucao-saldo-aberto (${input.caucaoSaldoAberto}) difere de parcelas × valor (${totalParc}).`,
        );
      }
      out.caucaoParcelas = {
        aberto: input.caucaoSaldoAberto,
        parcelas,
        valorParcela,
        datas,
      };
    } else {
      if (Math.abs(input.caucao - totalParc) > 0.01) {
        throw new Error(
          `--caucao (${input.caucao}) difere de parcelas × valor (${totalParc}) — confira o parcelamento semanal da caução.`,
        );
      }
      out.caucaoSemanalParcelado = { parcelas, valorParcela };
    }
  }

  if (input.semanaParcelas) {
    out.semanaParcelas = input.semanaParcelas;
  } else if (
    input.semanaEntrada != null ||
    input.semanaParcelasN != null ||
    input.semanaValorParcela != null ||
    input.semanaDatas
  ) {
    if (
      input.semanaEntrada == null ||
      input.semanaParcelasN == null ||
      input.semanaValorParcela == null
    ) {
      throw new Error(
        "Parcelamento da semana requer --semana-entrada, --semana-parcelas e --semana-valor-parcela.",
      );
    }
    const restante = round2(input.semanaParcelasN * input.semanaValorParcela);
    const total = round2(input.semanaEntrada + restante);
    const valorBase =
      input.tipoContrato === "mensal"
        ? (input.mensal ?? input.semana)
        : input.tipoContrato === "diaria"
          ? (input.diaria ?? input.semana)
          : input.semana;
    if (Math.abs(total - valorBase) > 0.01) {
      throw new Error(
        `Parcelamento do período: entrada + parcelas (${total}) difere do valor base (${valorBase}).`,
      );
    }
    const datas = input.semanaDatas
      ? parseDatasLista(input.semanaDatas)
      : gerarDatasParcelasPorTipo(
          input.inicio?.trim() || fmtDataBr(new Date()),
          input.semanaParcelasN,
          {
            tipoContrato: input.tipoContrato,
            diaPagamento: input.diaPagamento,
          },
        );
    if (datas.length !== input.semanaParcelasN) {
      throw new Error(
        `semanaDatas (${datas.length}) deve ter ${input.semanaParcelasN} data(s), igual a semanaParcelasN.`,
      );
    }
    for (const d of datas) validarDataBr(d);
    out.semanaParcelas = {
      valorEntrada: input.semanaEntrada,
      parcelas: input.semanaParcelasN,
      valorParcela: input.semanaValorParcela,
      datas,
    };
  }

  return out;
}

function montarDadosContratoCore(
  input: MontarContratoDbInput,
  cliente: ClienteDb,
  veiculo: VeiculoDb,
): GerarContratoDados {
  validarEnderecoCliente(cliente);

  const end = enderecoCliente(cliente);
  const inicio = input.inicio?.trim() || fmtDataBr(new Date());
  const fim = input.fim?.trim();
  const dias = periodoParaDias(input.periodo, input.dias);
  const parcelamento = resolverParcelamentoContrato(input);

  const tipoContrato = input.tipoContrato ?? TipoContrato.Semanal;

  return {
    template: input.template ?? DEFAULT_TEMPLATE,
    contratosDir: resolverContratosDir(veiculo, input.contratosDir),
    cnhArquivo: input.cnhArquivo,
    diaPagamento: input.diaPagamento ?? "todos os sábados",
    tipoContrato,
    cliente: {
      id: cliente.id,
      nome: cliente.nome,
      cpf: cliente.cpf ?? "",
      endereco: {
        logradouro: strField(end.logradouro),
        numero: strField(end.numero),
        complemento: strField(end.complemento),
        bairro: strField(end.bairro),
        cidade: strField(end.cidade),
        uf: strField(end.uf),
        cep: strField(end.cep),
      },
    },
    veiculo: mapVeiculo(veiculo),
    prazo: {
      dias,
      inicio,
      hora: input.hora ?? "18:00",
      ...(fim ? { fim } : {}),
    },
    valores: {
      semana: input.semana,
      caucao: input.caucao,
      diaria: input.diaria ?? 120,
      ...(input.mensal != null ? { mensal: input.mensal } : {}),
    },
    cnhCategoria:
    strField(
      cliente.cnh && typeof cliente.cnh === "object" && !Array.isArray(cliente.cnh)
        ? (cliente.cnh as { categoria?: string }).categoria
        : undefined,
    ) || "B",
    ...parcelamento,
    assinatura: input.assinatura ?? {
      cidade: "Tubarão",
      estado: "Santa Catarina",
      data: "auto",
    },
  };
}

export function montarDadosContratoFromDb(input: MontarContratoDbInput): GerarContratoDados {
  const cliente = findClienteDb(input.cpf, input.clienteNome, input.clienteId);
  const veiculo = findVeiculoDb(input.placa, input.veiculoId);
  return montarDadosContratoCore(input, cliente, veiculo);
}

export async function montarDadosContratoFromDbAsync(
  input: MontarContratoDbInput,
): Promise<GerarContratoDados> {
  const cliente = await findClienteDbAsync(input.cpf, input.clienteNome, input.clienteId);
  const veiculo = await findVeiculoFromInputAsync(input);
  return montarDadosContratoCore(input, cliente, veiculo);
}

/** Monta campos do contrato a partir dos dados do formulário (sem ler .docx). */
function parseDiaPagamentoMesTexto(texto: string): number | null {
  const m = texto.trim().match(/(?:^|\b)dia\s+(\d{1,2})\b/i) ?? texto.trim().match(/^(\d{1,2})$/);
  if (!m) return null;
  const n = Number.parseInt(m[1]!, 10);
  return Number.isFinite(n) && n >= 1 && n <= 31 ? n : null;
}

export function dadosParaContratoExtraido(
  dados: GerarContratoDados,
  pastaContrato?: string,
): ContratoExtraido {
  const pasta = pastaContrato ?? resolverPastaContratoFromDados(dados);
  const dini = parseDataBr(dados.prazo.inicio);
  if (!dini) throw new Error(`Data de início inválida: ${dados.prazo.inicio}`);
  const horaStr = dados.prazo.hora?.trim() || "18:00";
  const [hhRaw, mmRaw] = horaStr.split(":");
  const hh = Number.parseInt(hhRaw ?? "18", 10);
  const mm = Number.parseInt(mmRaw ?? "0", 10);
  const diniComHora = new Date(
    dini.getFullYear(),
    dini.getMonth(),
    dini.getDate(),
    Number.isFinite(hh) ? hh : 18,
    Number.isFinite(mm) ? mm : 0,
    0,
  );
  const dfimExplicit = dados.prazo.fim?.trim() ? parseDataBr(dados.prazo.fim.trim()) : null;
  const dfim = dfimExplicit ?? addDays(diniComHora, dados.prazo.dias);
  const nomeArq = resolverNomeArquivoContrato(dados.cliente.nome);
  const tipoContrato = dados.tipoContrato ?? TipoContrato.Semanal;
  const diaPag = dados.diaPagamento ?? "todos os sábados";
  const diaMes =
    tipoContrato === TipoContrato.Mensal ? parseDiaPagamentoMesTexto(diaPag) : null;
  const semana = dados.valores.semana;
  const mensal = dados.valores.mensal;
  return {
    pastaContrato: pasta,
    docx: path.join(pasta, `${nomeArq}.docx`),
    versaoDocumento: 0,
    totalDocumentosContrato: 1,
    clienteNome: dados.cliente.nome,
    placa: dados.veiculo.placa,
    cpf: dados.cliente.cpf?.trim() || null,
    inicio: diniComHora,
    fim: dfim,
    horaInicio: fmtHoraBr(diniComHora),
    prazoDias: dados.prazo.dias,
    tipoContrato,
    diaPagamentoSemana: tipoContrato === TipoContrato.Mensal ? null : diaPag,
    diaPagamentoMes: diaMes,
    diaPagamentoTexto: diaPag,
    valorSemanal: semana > 0 ? semana : null,
    valorMensal: mensal != null && mensal > 0 ? mensal : null,
    valorDiaria: dados.valores.diaria ?? null,
    valorCaucao: dados.valores.caucao,
  };
}
