/**
 * Cadastra ou atualiza veículos de venda na API Lanza (POST /api/veiculos).
 * A API grava no banco. Este script não lê nem grava database/veiculos.json.
 *
 *   npx tsx scripts/cadastrar-veiculos-venda.ts
 */
import { compactPlaca, formatPlacaHyphen } from "../src/lib/placa.js";
import { ENV_API, carregarEnvDoUsuario } from "./lib/carregarEnvUsuario.js";
import { apiRequest } from "./lib/apiLanza.js";

type VeiculoVendaInput = {
  dono: string;
  placa: string;
  marca: string;
  modelo: string;
  anoModelo: string;
  renavam: string;
  documento: string;
  cor?: string;
};

const VEICULOS: VeiculoVendaInput[] = [
  {
    dono: "Ramon",
    placa: "IOK3H21",
    marca: "Chevrolet",
    modelo: "Montana 1.4",
    cor: "Vermelha",
    anoModelo: "2008/2008",
    renavam: "00948255250",
    documento: "43051371000105",
  },
  {
    dono: "Ricardo",
    placa: "MKB8D01",
    marca: "Volkswagen",
    modelo: "Gol 1.0 GIV",
    cor: "Branca",
    anoModelo: "2012/2013",
    renavam: "454027109",
    documento: "04062432552",
  },
  {
    dono: "Venezuelano",
    placa: "MBI0664",
    marca: "GM",
    modelo: "CORSA MILENIUM",
    anoModelo: "2001/2001",
    renavam: "762434040",
    documento: "06598411939",
  },
  {
    dono: "Elton",
    placa: "AJZ1G60",
    marca: "FIAT",
    modelo: "PALIO WEEKEND ELX",
    anoModelo: "2001/2002",
    renavam: "762122676",
    documento: "68283440900",
  },
  {
    dono: "Bruno",
    placa: "NRH5E75",
    marca: "HYUNDAI",
    modelo: "i30 2.0",
    anoModelo: "2011/2012",
    renavam: "373630310",
    documento: "10562102906",
  },
  {
    dono: "Felipe",
    placa: "OWN3C59",
    marca: "Renault",
    modelo: "Sandero Exp 1.0",
    anoModelo: "2013/2014",
    renavam: "00597756635",
    documento: "52318451915",
  },
];

function anoDeAnoModelo(anoModelo: string): number | undefined {
  const m = anoModelo.match(/\/(\d{4})$/);
  return m ? Number(m[1]) : undefined;
}

function corpo(input: VeiculoVendaInput): Record<string, unknown> {
  const ano = anoDeAnoModelo(input.anoModelo);
  const corpoApi: Record<string, unknown> = {
    placa: formatPlacaHyphen(input.placa),
    marca: input.marca,
    modelo: input.modelo,
    marcaModelo: `${input.marca}/${input.modelo}`.replace(/\s+/g, " ").trim(),
    anoModelo: input.anoModelo,
    ano,
    renavam: input.renavam,
    tipoFrota: "venda",
    particular: false,
    ativo: true,
    origem: "import-venda-estoque",
    proprietarioNome: input.dono,
    proprietarioDocumento: input.documento,
    rastreameLabel: `${input.dono} — ${input.documento}`,
    clienteVinculadoId: null,
    inicioLocacoes: null,
    valorSemanal: null,
    valorMensal: null,
    valorDiaria: null,
    valorCaucao: null,
  };
  if (input.cor?.trim()) corpoApi.cor = input.cor.trim();
  return corpoApi;
}

async function main() {
  carregarEnvDoUsuario([...ENV_API]);
  const resultados: Array<{ placa: string; acao: string; id: string; dono: string }> = [];

  for (const v of VEICULOS) {
    const resp = await apiRequest<{
      data?: { id?: string; placa?: string };
      acao?: string;
    }>("POST", "/api/veiculos", corpo(v));
    resultados.push({
      placa: String(resp.data?.placa ?? formatPlacaHyphen(v.placa)),
      acao: resp.acao ?? "enviado",
      id: String(resp.data?.id ?? ""),
      dono: v.dono,
    });
  }

  resultados.sort((a, b) => compactPlaca(a.placa).localeCompare(compactPlaca(b.placa)));
  console.log(JSON.stringify({ total: resultados.length, veiculos: resultados }, null, 2));
}

main().catch((err) => {
  console.error("ERRO:", err instanceof Error ? err.message : err);
  process.exit(1);
});
