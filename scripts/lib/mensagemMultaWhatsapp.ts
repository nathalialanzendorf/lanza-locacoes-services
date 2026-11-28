/**
 * Mensagem de multa para o WhatsApp, no padrão combinado:
 *
 *   *Multas - FHG0B73 - Ford/Fiesta Sedan 1.6 GNV*
 *   Auto J011406288 (Felipe)
 *   Infração: Transitar em velocidade superior à máxima permitida em até 20%
 *   Data e hora da infração: 30/09/2026 às 16:49
 *   Local: SC - BR 101 - KM 373 - Crescente - Icara/SC
 *   Valor: R$ 130,16 (4 pontos)
 *   Real infrator: *Juliano Foizer Silveira*
 *   Situação: *Indicado, confirmado* ✅
 *
 * Ícones da situação: ✅ confirmado, ⚠️ pendente (ou sem indicação ainda no prazo),
 * 🚫 expirado / não permite indicação.
 * O limite só aparece quando a situação não está confirmada.
 * Sem dependências: usado por scripts/atualizarRealInfrator.ts.
 */

export type DadosMultaMensagem = {
  placa: string;
  /** Título da planilha, ex.: "FORD/FIESTA SEDAN 1.6 GNV 2012/2013". */
  marcaModelo: string;
  /** Nome da aba (parceiro), ex.: "Felipe". */
  parceiro: string;
  auto: string;
  descricao: string;
  /** dd/mm/aaaa, como na planilha. */
  dataOcorrencia: string;
  /** Data e hora do DETRAN em ISO, ex.: "2026-09-30T16:49:00". */
  dataHoraDetran?: string | null;
  local: string;
  /** Valor como na planilha, ex.: "130.16". */
  valor: string;
  pontos?: number | null;
  /** Nome do real infrator (já formatado) ou "Sem indicação". */
  realInfrator: string;
  /** Situação calculada pelo script, ex.: "Indicado, confirmado". */
  situacao: string | null;
  /** dd/mm/aaaa. Só aparece se a situação não estiver confirmada. */
  limiteIndicacao?: string | null;
};

/** Valor de real infrator quando nenhum condutor foi indicado (ganha ⛔ na mensagem). */
export const SEM_INDICACAO = "Sem indicação";

/** Siglas que ficam em maiúsculas dentro do local. */
const SIGLAS_LOCAL = new Set([
  "SC", "PR", "RS", "SP", "RJ", "MG", "BA", "GO", "DF", "ES", "PE", "CE", "PA", "MA",
  "MT", "MS", "TO", "AM", "AC", "AL", "AP", "PB", "PI", "RN", "RO", "RR", "SE", "BR", "KM",
]);

export function iconeSituacao(situacao: string | null): string {
  const s = (situacao ?? "").toLowerCase();
  if (!s) return "";
  if (/expirad|não permite/.test(s)) return "🚫";
  if (/confirmado/.test(s) && !/pendente/.test(s)) return "✅";
  if (/pendente|sem indicação|prazo até/.test(s)) return "⚠️";
  return "";
}

/** "FORD/FIESTA SEDAN 1.6 GNV 2012/2013" -> "Ford/Fiesta Sedan 1.6 GNV". */
export function formatarMarcaModelo(titulo: string): string {
  const semAno = titulo.trim().replace(/\s+\d{4}(\/\d{4})?$/, "");
  const cap = (p: string) =>
    p.length <= 3 || /\d/.test(p) ? p.toUpperCase() : p.charAt(0).toUpperCase() + p.slice(1).toLowerCase();
  return semAno
    .split(/\s+/)
    .map((palavra) => palavra.split("/").map(cap).join("/"))
    .join(" ");
}

/** "TRANSITAR EM VEL SUPERIOR ..." -> "Transitar em velocidade superior ...". */
export function descricaoLegivel(texto: string): string {
  const s = texto.trim().toLowerCase().replace(/\bvel\b/g, "velocidade");
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** "SC - BR 101 - KM 373.00 - CRESCENTE - ICARA/SC" -> "SC - BR 101 - KM 373 - Crescente - Icara/SC". */
export function formatarLocal(texto: string): string {
  return texto
    .trim()
    .replace(/(\d+)\.00\b/g, "$1")
    .split(/(\s+|\/|-)/)
    .map((tok) => {
      if (!/[A-Za-zÀ-ÿ]/.test(tok)) return tok;
      const up = tok.toUpperCase();
      if (SIGLAS_LOCAL.has(up)) return up;
      return tok.charAt(0).toUpperCase() + tok.slice(1).toLowerCase();
    })
    .join("");
}

/** "2026-09-30T16:49:00" -> "30/09/2026 às 16:49". */
export function formatarDataHora(iso: string): string {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (!m) return iso;
  return `${m[3]}/${m[2]}/${m[1]} às ${m[4]}:${m[5]}`;
}

/** "130.16" -> "R$ 130,16". */
export function formatarValor(valor: string): string {
  const bruto = valor.trim();
  const n = /^\d+\.\d{1,2}$/.test(bruto)
    ? Number(bruto)
    : Number(bruto.replace(/\./g, "").replace(",", "."));
  if (!Number.isFinite(n)) return bruto;
  return `R$ ${n.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function montarMensagemMulta(d: DadosMultaMensagem): string {
  const icone = iconeSituacao(d.situacao);
  const pontos = d.pontos != null ? ` (${d.pontos} pontos)` : "";
  const data = d.dataHoraDetran
    ? `Data e hora da infração: ${formatarDataHora(d.dataHoraDetran)}`
    : `Data da infração: ${d.dataOcorrencia}`;
  const linhas = [
    `*Multas - ${d.placa} - ${formatarMarcaModelo(d.marcaModelo)}*`,
    `Auto ${d.auto} (${d.parceiro})`,
    `Infração: ${descricaoLegivel(d.descricao)}`,
    data,
    `Local: ${formatarLocal(d.local)}`,
    `Valor: ${formatarValor(d.valor)}${pontos}`,
    d.realInfrator === SEM_INDICACAO
      ? `Real infrator: *${SEM_INDICACAO}* ⛔`
      : `Real infrator: *${d.realInfrator}*`,
    `Situação: *${d.situacao ?? "—"}*${icone ? ` ${icone}` : ""}`,
  ];
  if (icone !== "✅" && d.limiteIndicacao) {
    linhas.push(`Limite para indicação: ${d.limiteIndicacao}`);
  }
  return linhas.join("\n");
}
