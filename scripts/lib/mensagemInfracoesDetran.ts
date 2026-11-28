/**
 * Mensagens de WhatsApp das infrações consultadas no DETRAN SC.
 * Parceiro e modelo vêm do cadastro da API Lanza (scripts/lib/frotaLanza.ts).
 * Modelos: scripts/modelos/mensagem-resumo-infracoes.md e mensagem-detalhes-infracoes.md.
 */
import { compactPlaca, formatPlacaHyphen } from "../../src/lib/placa.js";
import type { CadastroPlaca } from "../../src/lib/planilhaMultasExcel.js";

const CORTE = "2024-01-01";

const PONTOS: [number, number][] = [
  [88.38, 3],
  [130.16, 4],
  [195.23, 5],
  [293.47, 7],
];

type Status = "Paga" | "Em aberto" | "Em recurso" | "Justificada" | "Advertida" | "Cancelada";

const SECOES: { status: Status; titulo: string; icone: string }[] = [
  { status: "Paga", titulo: "*Pagas:*", icone: "✅" },
  { status: "Em aberto", titulo: "*Em aberto:*", icone: "⚠️" },
  { status: "Em recurso", titulo: "*Em recurso (em aberto):*", icone: "🔄" },
  { status: "Justificada", titulo: "*Justificada:*", icone: "📝" },
  { status: "Advertida", titulo: "*Advertida:*", icone: "📢" },
  { status: "Cancelada", titulo: "*Cancelada:*", icone: "❌" },
];

type Item = {
  numeroAuto?: string;
  descricao?: string;
  dataHoraAutuacao?: string;
  localInfracao?: string;
  valor?: number;
  status?: string;
};

type Recurso = { numeroAuto?: string; resultadoIndicacao?: string };

type Payload = {
  placa?: string;
  marcaModelo?: string;
  infracoes?: Item[];
  historicoInfracoes?: Item[];
  recursosInfracao?: Recurso[];
};

export type ConsultaInfracao = { placa: string; payload: unknown };

type Linha = {
  parceiro: string;
  placa: string;
  modelo: string;
  auto: string;
  descricao: string;
  local: string;
  dataIso: string;
  valor: number;
  status: Status;
};

function reais(n: number): string {
  const [inteiro, decimal] = n.toFixed(2).split(".");
  return `${inteiro!.replace(/\B(?=(\d{3})+(?!\d))/g, ".")},${decimal}`;
}

function pontosDe(valor: number): number | null {
  const hit = PONTOS.find(([v]) => Math.abs(v - valor) < 0.02);
  return hit ? hit[1] : null;
}

function valorTexto(valor: number): string {
  const pontos = pontosDe(valor);
  const base = `R$ ${reais(valor)}`;
  if (pontos == null) return base;
  return `${base} (${pontos} ${pontos === 1 ? "ponto" : "pontos"})`;
}

function dataTitulo(quando: Date): string {
  const d = String(quando.getDate()).padStart(2, "0");
  const m = String(quando.getMonth() + 1).padStart(2, "0");
  return `${d}/${m}/${quando.getFullYear()}`;
}

function dataInfracao(iso: string): string {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (!m) return iso;
  return `${m[3]}/${m[2]}/${m[1]} ${m[4]}:${m[5]}`;
}

function qtd(n: number): string {
  return n === 1 ? "1 infração" : `${n} infrações`;
}

function deferido(auto: string, recursos: Recurso[]): boolean {
  const a = auto.replace(/\s/g, "").toUpperCase();
  return recursos.some((r) => {
    if (!/^DEFERIDO/i.test(String(r.resultadoIndicacao ?? ""))) return false;
    const n = String(r.numeroAuto ?? "").replace(/\s/g, "").toUpperCase();
    return n.length >= 6 && (a.includes(n) || n.includes(a));
  });
}

/** Cadastro da API por placa. Sem cadastro, a mensagem usa "Sem parceiro" e o modelo do payload. */
export type CadastroFrota = Map<string, CadastroPlaca>;

function classificar(consultas: ConsultaInfracao[], cadastro: CadastroFrota): Linha[] {
  const linhas: Linha[] = [];
  for (const c of consultas) {
    const p = (c.payload ?? {}) as Payload;
    const placa = compactPlaca(p.placa || c.placa);
    const da = cadastro.get(placa);
    const parceiro = da?.parceiro || "Sem parceiro";
    const modelo = da?.modelo || String(p.marcaModelo ?? "").trim();
    const recursos = p.recursosInfracao ?? [];
    const vistos = new Set<string>();
    const considerar = (item: Item, aberto: boolean) => {
      const auto = String(item.numeroAuto ?? "").trim();
      const data = String(item.dataHoraAutuacao ?? "");
      if (!auto || !data || vistos.has(auto.toUpperCase())) return;
      const statusBruto = String(item.status ?? "").trim();
      let status: Status | null = null;
      if (aberto && /^em aberto$/i.test(statusBruto)) {
        status = deferido(auto, recursos) ? "Em recurso" : "Em aberto";
      } else if (!aberto && data >= CORTE) {
        if (/^paga$/i.test(statusBruto)) status = "Paga";
        else if (/^justificada$/i.test(statusBruto)) status = "Justificada";
        else if (/^advertida$/i.test(statusBruto)) status = "Advertida";
        else if (/^cancelada$/i.test(statusBruto)) status = "Cancelada";
      }
      if (!status) return;
      vistos.add(auto.toUpperCase());
      linhas.push({
        parceiro,
        placa,
        modelo,
        auto,
        descricao: String(item.descricao ?? "").trim(),
        local: String(item.localInfracao ?? "").trim(),
        dataIso: data,
        valor: Number(item.valor) || 0,
        status,
      });
    };
    for (const item of p.infracoes ?? []) considerar(item, true);
    for (const item of p.historicoInfracoes ?? []) considerar(item, false);
  }
  return linhas;
}

function ordenarParceiro(a: Linha, b: Linha): number {
  return a.parceiro.localeCompare(b.parceiro, "pt-BR") || a.placa.localeCompare(b.placa);
}

export function montarMensagensInfracoes(
  consultas: ConsultaInfracao[],
  quando = new Date(),
  cadastro: CadastroFrota = new Map(),
): { resumo: string; detalhes: string } {
  const data = dataTitulo(quando);
  const linhas = classificar(consultas, cadastro);

  const resumoPartes = [`*Resumo Infrações - consulta ${data}*`];
  for (const secao of SECOES) {
    const doStatus = linhas.filter((l) => l.status === secao.status);
    if (!doStatus.length) continue;
    const porVeiculo = new Map<string, { linha: Linha; n: number; valor: number }>();
    for (const l of doStatus) {
      const atual = porVeiculo.get(l.placa) ?? { linha: l, n: 0, valor: 0 };
      atual.n++;
      atual.valor += l.valor;
      porVeiculo.set(l.placa, atual);
    }
    const veiculos = [...porVeiculo.values()].sort((a, b) => ordenarParceiro(a.linha, b.linha));
    resumoPartes.push(
      "",
      secao.titulo,
      ...veiculos.map(
        (v) => `${secao.icone} ${v.linha.parceiro} - ${v.linha.placa} - ${qtd(v.n)} - R$ ${reais(v.valor)}`,
      ),
    );
  }

  const detalhesPartes = [`*Detalhes Infrações  - consulta ${data}*`];
  const placas = [...new Set(linhas.map((l) => l.placa))].sort((a, b) => {
    const la = linhas.find((l) => l.placa === a)!;
    const lb = linhas.find((l) => l.placa === b)!;
    return ordenarParceiro(la, lb);
  });
  for (const placa of placas) {
    const doVeiculo = linhas
      .filter((l) => l.placa === placa)
      .sort((a, b) => a.dataIso.localeCompare(b.dataIso) || a.auto.localeCompare(b.auto));
    const primeiro = doVeiculo[0]!;
    const icone = (s: Status) => SECOES.find((x) => x.status === s)!.icone;
    detalhesPartes.push("", `*Multas - ${primeiro.parceiro}*`, `*${formatPlacaHyphen(placa)} - ${primeiro.modelo}*`);
    for (const l of doVeiculo) {
      detalhesPartes.push(
        `Auto: ${l.auto}`,
        `Descrição: ${l.descricao}`,
        `Local: ${l.local}`,
        `Data infração: ${dataInfracao(l.dataIso)}`,
        `Valor: ${valorTexto(l.valor)}`,
        `Status infração: ${icone(l.status)} ${l.status}`,
        "",
      );
    }
  }

  return {
    resumo: resumoPartes.join("\n").trimEnd(),
    detalhes: detalhesPartes.join("\n").trimEnd(),
  };
}
