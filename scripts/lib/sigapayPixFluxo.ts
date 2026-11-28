/**
 * Ciclo de uma placa no SigaPay PIX: pede o SMS, lê o código no terminal,
 * verifica e devolve os avisos/ACT em aberto que vêm na própria verificação.
 *
 * Mesmos passos dos scripts sigapayPixSolicitarCodigo.ts e sigapayPixVerificarCodigo.ts,
 * mas no mesmo processo, para o consultarEstacionamento.ts chamar placa a placa.
 */
import { formatPlacaHyphen } from "../../src/lib/placa.js";
import {
  extrairAvisos,
  filtrarStatusAviso,
  type AvisoEstacionamento,
} from "../../src/lib/sigapay/avisos.js";
import { pickArray } from "../../src/lib/sigapay/client.js";
import {
  solicitarCodigoPixRegularizacao,
  verificarCodigoPixRegularizacao,
} from "../../src/lib/sigapay/pixRegularizacao.js";

/** Fonte do código SMS: o `readline` do terminal ou a leitura de um arquivo. */
export type PerguntaCodigo = { question(prompt: string): Promise<string> };

export type ResultadoPlacaPix = {
  avisos: AvisoEstacionamento[];
  /** Itens da verificação com o campo `placa` preenchido: vai no `payload` de POST /api/sync/estacionamento. */
  payload: unknown[];
  /** true se o usuário pulou a placa ou o SMS não pôde ser pedido/verificado. */
  pulada: boolean;
  erro?: string;
};

const TENTATIVAS_CODIGO = 3;

function msg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export async function consultarPlacaPorOtp(
  rl: PerguntaCodigo,
  phone: string,
  placa: string,
): Promise<ResultadoPlacaPix> {
  const rotulo = formatPlacaHyphen(placa);

  console.log(`[${rotulo}] Solicitando SMS…`);
  let id: string;
  try {
    id = (await solicitarCodigoPixRegularizacao(phone, placa)).id;
  } catch (e) {
    return { avisos: [], payload: [], pulada: true, erro: `solicitar SMS: ${msg(e)}` };
  }

  let raw: Record<string, unknown> | null = null;
  for (let t = 1; t <= TENTATIVAS_CODIGO; t++) {
    const code = (await rl.question(`[${rotulo}] Código SMS (Enter pula a placa): `)).trim();
    if (!code) return { avisos: [], payload: [], pulada: true, erro: "placa pulada" };
    try {
      raw = (await verificarCodigoPixRegularizacao(id, code)).raw;
      break;
    } catch (e) {
      console.log(`[${rotulo}] ${msg(e)}`);
      if (t === TENTATIVAS_CODIGO) {
        return { avisos: [], payload: [], pulada: true, erro: `verificar código: ${msg(e)}` };
      }
    }
  }
  if (!raw) return { avisos: [], payload: [], pulada: true, erro: "sem resposta da verificação" };

  const itens = pickArray(raw, ["itens", "avisos", "acts", "debitos", "debts", "data"]);
  // A resposta é de uma placa só; garante o campo placa caso os itens não tragam.
  const comPlaca = itens.map((it) =>
    it && typeof it === "object" ? { placa: rotulo, ...(it as Record<string, unknown>) } : it,
  );
  const avisos = filtrarStatusAviso(extrairAvisos(comPlaca), "aberto");

  if (itens.length > 0 && avisos.length < itens.length) {
    const primeiro = itens[0];
    const chaves =
      primeiro && typeof primeiro === "object" ? Object.keys(primeiro as object).join(", ") : "?";
    console.log(
      `[${rotulo}] ${itens.length} item(ns) na resposta, ${avisos.length} reconhecido(s) como em aberto. Campos do 1º item: ${chaves}`,
    );
  }
  return { avisos, payload: comPlaca, pulada: false };
}
