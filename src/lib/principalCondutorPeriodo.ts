/**
 * Cruza o histórico do SENATRAN (o mesmo da Carteira Digital de Trânsito)
 * com o período de um contrato. O texto é o principal indicado naquele
 * período, não o condutor vigente hoje.
 */

export type IndicacaoPc = {
  nome: string | null;
  estado: string | null;
  motivo: string | null;
  ativacao: string | null;
  exclusao: string | null;
};

export type SolicitacaoPc = {
  nome: string | null;
  situacao: string | null;
  ocorreu: string | null;
  autorizado: string | null;
  prazo: string | null;
  cancelado: string | null;
};

export type ConsultaPc = {
  inds: IndicacaoPc[];
  sols: SolicitacaoPc[];
};

export type PeriodoContrato = {
  cliente: string;
  inicio: string;
  termino: string | null;
};

export type TextoPeriodo = {
  indicado: string;
  aceito: "Sim, ativo" | "Sim, depois excluido" | "Nao";
};

type Instante = { ms: number; rotulo: string };

type TipoEvento = "ativa" | "excluida" | "aberta" | "sem-aceite";

type Evento = {
  quando: number;
  fim: number;
  texto: string;
  tipo: TipoEvento;
};

const PARTICULAS = new Set(["de", "da", "do", "dos", "das", "e"]);
const DIA = 24 * 60 * 60 * 1000;

export function parseTituloVeiculo(
  texto: string,
): { placa: string; renavam: string; marca: string } | null {
  const m = texto
    .trim()
    .match(/^([A-Za-z]{3}[0-9][A-Za-z0-9][0-9]{2})\s*-\s*(\d{6,11})\s*-\s*(.+)$/);
  if (!m) return null;
  return {
    placa: m[1]!.toUpperCase(),
    renavam: m[2]!.padStart(11, "0"),
    marca: m[3]!.trim(),
  };
}

export function nomesIguais(a: string | null | undefined, b: string | null | undefined): boolean {
  return normNome(a) === normNome(b) && normNome(a).length > 0;
}

export function nomeProprio(s: string): string {
  return s
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .map((w, i) => {
      if (i > 0 && PARTICULAS.has(w)) return w;
      return w.charAt(0).toUpperCase() + w.slice(1);
    })
    .join(" ");
}

function normNome(s: string | null | undefined): string {
  return String(s ?? "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toUpperCase()
    .replace(/[^A-Z ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function dois(n: number): string {
  return String(n).padStart(2, "0");
}

function rotuloDe(d: Date, temHora: boolean): string {
  const data = `${dois(d.getDate())}/${dois(d.getMonth() + 1)}/${d.getFullYear()}`;
  if (!temHora) return data;
  return `${data} as ${dois(d.getHours())}:${dois(d.getMinutes())}`;
}

export function parseInstante(v: unknown): Instante | null {
  if (v == null || v === "") return null;
  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) return null;
    const temHora = v.getHours() !== 0 || v.getMinutes() !== 0 || v.getSeconds() !== 0;
    return { ms: v.getTime(), rotulo: rotuloDe(v, temHora) };
  }
  const s = String(v).trim();
  if (!s || s === "-" || s.toLowerCase() === "null") return null;
  const br = s.match(/^(\d{2})\/(\d{2})\/(\d{4})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/);
  if (br) {
    const temHora = br[4] != null;
    const d = new Date(
      Number(br[3]),
      Number(br[2]) - 1,
      Number(br[1]),
      Number(br[4] ?? 0),
      Number(br[5] ?? 0),
      Number(br[6] ?? 0),
    );
    if (Number.isNaN(d.getTime())) return null;
    return { ms: d.getTime(), rotulo: rotuloDe(d, temHora) };
  }
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
    const temHora = /[T ]\d{2}:\d{2}/.test(s);
    const d = new Date(s);
    if (Number.isNaN(d.getTime())) return null;
    return { ms: d.getTime(), rotulo: rotuloDe(d, temHora) };
  }
  return null;
}

function sufixoMotivo(motivo: string | null): string {
  const m = (motivo ?? "").toLowerCase();
  if (m.includes("condutor")) return ", a pedido do condutor";
  if (m.includes("possuidor")) return ", a pedido do possuidor";
  return "";
}

function sobrepoe(a0: number, a1: number, b0: number, b1: number): boolean {
  return a0 <= b1 && b0 <= a1;
}

function solicitacaoCoberta(sol: SolicitacaoPc, inds: IndicacaoPc[]): boolean {
  const sit = (sol.situacao ?? "").toUpperCase();
  if (sit.includes("AGUARD") || !sit.includes("AUTORIZ")) return false;
  const ref = parseInstante(sol.autorizado) ?? parseInstante(sol.ocorreu);
  if (!ref) return false;
  return inds.some((ind) => {
    if (!nomesIguais(ind.nome, sol.nome)) return false;
    const a = parseInstante(ind.ativacao);
    if (!a) return false;
    return Math.abs(a.ms - ref.ms) <= 2 * DIA;
  });
}

function eventoIndicacao(ind: IndicacaoPc, cliente: string, agora: number): Evento | null {
  const ini = parseInstante(ind.ativacao);
  if (!ini) return null;
  const fim = parseInstante(ind.exclusao);
  const estado = ind.estado ?? "";
  const ativa = !fim && /ATIVA/i.test(estado);
  const mesmo = nomesIguais(ind.nome, cliente);
  const motivo = sufixoMotivo(ind.motivo);
  let texto: string;
  let tipo: TipoEvento;
  if (mesmo) {
    texto = `Indicada no periodo. Aceita em ${ini.rotulo}`;
    if (fim) texto += ` e excluida em ${fim.rotulo}${motivo}.`;
    else if (ativa) texto += ". Segue ativa.";
    else texto += ".";
  } else {
    const nome = nomeProprio(ind.nome || "Condutor");
    texto = `${nome} aceito em ${ini.rotulo}`;
    if (fim) texto += ` e excluido em ${fim.rotulo}${motivo}.`;
    else if (ativa) texto += ". Segue ativo.";
    else texto += ".";
  }
  if (ativa) tipo = "ativa";
  else if (fim || /EXCLU/i.test(estado)) tipo = "excluida";
  else tipo = "sem-aceite";
  return { quando: ini.ms, fim: fim?.ms ?? (ativa ? agora : ini.ms), texto, tipo };
}

function eventoSolicitacao(sol: SolicitacaoPc, cliente: string, agora: number): Evento | null {
  const ini = parseInstante(sol.ocorreu);
  if (!ini) return null;
  const sit = (sol.situacao ?? "").toUpperCase();
  const mesmo = nomesIguais(sol.nome, cliente);
  const nome = nomeProprio(sol.nome || "Condutor");
  const quem = mesmo ? "Indicado" : `${nome} indicado`;
  const prazo = parseInstante(sol.prazo);
  const autorizado = parseInstante(sol.autorizado);
  const cancelado = parseInstante(sol.cancelado);

  if (sit.includes("AGUARD")) {
    const ate = prazo ? ` ate ${prazo.rotulo}` : "";
    return {
      quando: ini.ms,
      fim: prazo?.ms ?? agora,
      texto: `${quem} em ${ini.rotulo}. Aguardando autorizacao${ate}.`,
      tipo: "aberta",
    };
  }
  if (sit.includes("EXPIR")) {
    const em = prazo ? ` em ${prazo.rotulo}` : "";
    return {
      quando: ini.ms,
      fim: prazo?.ms ?? ini.ms,
      texto: `${quem} em ${ini.rotulo}. Expirou${em} sem aceite.`,
      tipo: "sem-aceite",
    };
  }
  if (sit.includes("CANCEL")) {
    const em = cancelado ? ` em ${cancelado.rotulo}` : "";
    return {
      quando: ini.ms,
      fim: cancelado?.ms ?? ini.ms,
      texto: `${quem} em ${ini.rotulo}. Cancelada${em}.`,
      tipo: "sem-aceite",
    };
  }
  if (sit.includes("AUTORIZ")) {
    const quandoAceite = autorizado ?? ini;
    const texto = mesmo
      ? `Indicada no periodo. Aceita em ${quandoAceite.rotulo}.`
      : `${nome} aceito em ${quandoAceite.rotulo}.`;
    return { quando: ini.ms, fim: quandoAceite.ms, texto, tipo: "excluida" };
  }
  return null;
}

function comNovamente(eventos: Evento[]): Evento[] {
  return eventos.map((e, i) => {
    if (i === 0 || (e.tipo !== "aberta" && e.tipo !== "sem-aceite")) return e;
    return {
      ...e,
      texto: e.texto
        .replace("Indicado em ", "Indicado novamente em ")
        .replace(" indicado em ", " indicado novamente em "),
    };
  });
}

function aceitoDe(eventos: Evento[]): TextoPeriodo["aceito"] {
  if (eventos.some((e) => e.tipo === "ativa")) return "Sim, ativo";
  const ultimo = eventos[eventos.length - 1];
  if (ultimo?.tipo === "aberta") return "Nao";
  if (eventos.some((e) => e.tipo === "excluida")) return "Sim, depois excluido";
  return "Nao";
}

/** Texto das colunas Principal indicado e Aceito para um contrato. */
export function textoPrincipalNoPeriodo(
  consulta: ConsultaPc,
  periodo: PeriodoContrato,
  agora: Date = new Date(),
): TextoPeriodo {
  const inicio = parseInstante(periodo.inicio);
  if (!inicio) return { indicado: "Nao indicado neste periodo", aceito: "Nao" };
  const inicioMs = new Date(inicio.ms).setHours(0, 0, 0, 0);
  const termino = periodo.termino ? parseInstante(periodo.termino) : null;
  const fimMs = termino
    ? new Date(termino.ms).setHours(23, 59, 59, 999)
    : new Date(agora).setHours(23, 59, 59, 999);
  const agoraMs = agora.getTime();

  const eventos: Evento[] = [];
  for (const ind of consulta.inds) {
    const ev = eventoIndicacao(ind, periodo.cliente, agoraMs);
    if (ev && sobrepoe(ev.quando, ev.fim, inicioMs, fimMs)) eventos.push(ev);
  }
  for (const sol of consulta.sols) {
    if (solicitacaoCoberta(sol, consulta.inds)) continue;
    const ev = eventoSolicitacao(sol, periodo.cliente, agoraMs);
    if (ev && sobrepoe(ev.quando, ev.fim, inicioMs, fimMs)) eventos.push(ev);
  }
  eventos.sort((a, b) => a.quando - b.quando || a.fim - b.fim);
  if (eventos.length === 0) {
    return { indicado: "Nao indicado neste periodo", aceito: "Nao" };
  }
  const prontos = comNovamente(eventos);
  return {
    indicado: prontos.map((e) => e.texto).join(" "),
    aceito: aceitoDe(prontos),
  };
}
