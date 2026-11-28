/**
 * Lê os avisos de estacionamento direto no app SigaPay, pelo celular (ADB via Wi-Fi).
 *
 *   npx tsx scripts/sigapayAppAvisos.ts [--dry-run] [--sem-planilha] [--out CAMINHO.json] [--payload-out CAMINHO.json]
 *
 * Modos:
 *   - Dry-run (--dry-run): lê o app, gera e mostra as duas mensagens (resumo e detalhes) e NÃO
 *     grava na planilha, na API Lanza nem em arquivos.
 *   - Modo normal: grava na API Lanza, atualiza a planilha de débitos e gera as mensagens
 *     (mostra no terminal e salva em .txt ao lado dos dados da planilha).
 *   Parceiros e modelos vêm da API Lanza, com "Contratos - frota.xlsx" como fallback.
 *
 * Pré-requisitos:
 *   - celular com depuração sem fio conectada (`adb devices` lista o aparelho);
 *   - app SigaPay já logado e desbloqueado.
 *
 * O que faz:
 *   1. Se estiver na tela inicial, tenta abrir o menu (canto superior direito).
 *   2. Para cada card de aviso da lista, abre o detalhe e lê valor, data, prazo, status e motivo.
 *   3. Volta com o botão voltar do Android.
 *
 * Segurança: só toca em cards "Cidade: ..." e em "Ok" de diálogos de erro.
 * Nunca toca em botões de pagamento ("Regularizar", "Pagar", "Adicionar crédito").
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  emitirMensagensEstacionamento,
  gravarDebitosEstacionamento,
  parseDataBr,
  type AvisoMensagem,
  type LinhaDebito,
} from "./lib/planilhaEstacionamento.js";

const XML_REMOTO = "/sdcard/sigapay_ui.xml";
const PACOTE = "com.zonaazulbrasil.sigapay";
const PAUSA_MS = 2500;
const MAX_RODADAS = 60;

type No = { text: string; desc: string; x1: number; y1: number; x2: number; y2: number };

type AvisoApp = {
  placa: string;
  cidade: string;
  notificadoEm: string;
  valor: string;
  dataNotificacao: string;
  prazoRegularizacao: string;
  status: string;
  motivo: string;
  veiculo: string;
  erro?: string;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function decodificar(s: string): string {
  return s
    .replace(/&#10;/g, "\n")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function adb(args: string[]): string {
  try {
    return execFileSync("adb", args, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new Error(`adb falhou (${args.join(" ")}): ${msg}. Confira com "adb devices".`);
  }
}

/** Lê a hierarquia atual da tela, na ordem em que aparece. */
function dump(): No[] {
  adb(["shell", "uiautomator", "dump", XML_REMOTO]);
  const xml = adb(["shell", "cat", XML_REMOTO]);
  const nos: No[] = [];
  for (const m of xml.matchAll(/<node\b([^>]*?)\/?>/g)) {
    const attrs: Record<string, string> = {};
    for (const a of m[1].matchAll(/([\w-]+)="([^"]*)"/g)) attrs[a[1]] = decodificar(a[2]);
    const b = attrs.bounds?.match(/\[(\d+),(\d+)\]\[(\d+),(\d+)\]/);
    if (!b) continue;
    nos.push({
      text: attrs.text ?? "",
      desc: attrs["content-desc"] ?? "",
      x1: Number(b[1]),
      y1: Number(b[2]),
      x2: Number(b[3]),
      y2: Number(b[4]),
    });
  }
  return nos;
}

function centro(n: No): [number, number] {
  return [Math.round((n.x1 + n.x2) / 2), Math.round((n.y1 + n.y2) / 2)];
}

function tocar(n: No): void {
  const [x, y] = centro(n);
  adb(["shell", "input", "tap", String(x), String(y)]);
}

function voltar(): void {
  adb(["shell", "input", "keyevent", "4"]);
}

function rolarParaBaixo(): void {
  // Desliza de baixo para cima dentro da lista (coordenadas para tela 1220x2712).
  adb(["shell", "input", "swipe", "600", "1700", "600", "900", "400"]);
}

function temTexto(nos: No[], trecho: string): boolean {
  // Normaliza espaços e quebras de linha (o app usa "&#10;" dentro dos textos).
  return nos.some((n) => n.text.replace(/\s+/g, " ").includes(trecho));
}

function estaNaLista(nos: No[]): boolean {
  return temTexto(nos, "Regularização e conveniência") || nos.some((n) => /^Placa: /.test(n.text));
}

function estaNaInicial(nos: No[]): boolean {
  return nos.some((n) => n.text.startsWith("Olá,"));
}

function sessaoExpirada(nos: No[]): boolean {
  return temTexto(nos, "Sessão Expirada") || temTexto(nos, "Faça login novamente");
}

/** Cards de aviso visíveis, com a placa do cabeçalho em que estão. */
function cardsVisiveis(nos: No[]): { placa: string; cidade: string; notificadoEm: string; no: No }[] {
  const cards: { placa: string; cidade: string; notificadoEm: string; no: No }[] = [];
  let placaAtual = "";
  for (const n of nos) {
    const h = n.text.match(/^Placa: (\S+)/);
    if (h) {
      placaAtual = h[1];
      continue;
    }
    const c = n.desc.match(/^Cidade: (.+?), Notificado em: (.+)$/);
    if (c && placaAtual) {
      cards.push({ placa: placaAtual, cidade: c[1].trim(), notificadoEm: c[2].trim(), no: n });
    }
  }
  return cards;
}

/** Pega o valor que vem logo depois de um rótulo na tela de detalhe. */
function valorDoRotulo(nos: No[], rotulo: string): string {
  const i = nos.findIndex((n) => n.text === rotulo);
  if (i < 0) return "";
  for (let j = i + 1; j < nos.length; j++) {
    const t = nos[j].text.trim();
    if (t) return t;
  }
  return "";
}

function lerDetalhe(placa: string, cidade: string, notificadoEm: string, nos: No[]): AvisoApp {
  return {
    placa,
    cidade,
    notificadoEm,
    valor: valorDoRotulo(nos, "Valor da notificação"),
    dataNotificacao: valorDoRotulo(nos, "Data da notificação"),
    prazoRegularizacao: valorDoRotulo(nos, "Prazo para regularização"),
    status: valorDoRotulo(nos, "Status"),
    motivo: valorDoRotulo(nos, "Motivo"),
    veiculo: valorDoRotulo(nos, "Veículo"),
  };
}

/** Converte "03/11/2025 - 16:21:10" (horário de Brasília) para ISO 8601. */
function paraIso(dataBr: string): string | null {
  const m = dataBr.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})\s*-?\s*(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return null;
  const [, dd, mm, yyyy, hh, mi, ss = "00"] = m;
  const d = new Date(
    `${yyyy}-${mm.padStart(2, "0")}-${dd.padStart(2, "0")}T${hh.padStart(2, "0")}:${mi}:${ss}-03:00`,
  );
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** Monta um payload no formato que a API já aceita (mesmo do PIX web). */
function montarPayload(avisos: AvisoApp[]): { data: Record<string, unknown>[] } {
  return {
    data: avisos
      .filter((a) => !a.erro)
      .map((a) => {
        const iso = paraIso(a.dataNotificacao || a.notificadoEm) ?? "";
        return {
          id: `APP-${a.placa}-${iso.replace(/\D/g, "").slice(0, 14)}`,
          plate: a.placa,
          operation: a.cidade,
          notified_at: iso,
          valor: a.valor,
          status: a.status,
          motivo: a.motivo,
          prazo: a.prazoRegularizacao,
        };
      }),
  };
}

function argValor(nome: string): string | undefined {
  const i = process.argv.indexOf(nome);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main(): Promise<void> {
  // Só veículos ativos na API Lanza entram na consulta. Se a API falhar, lê todos os do app.
  let permitidas: Set<string> | null = null;
  try {
    const { ENV_API, carregarEnvDoUsuario } = await import("./lib/carregarEnvUsuario.js");
    carregarEnvDoUsuario([...ENV_API]);
    const { carregarPlacasAtivasApi } = await import("./lib/apiLanza.js");
    permitidas = await carregarPlacasAtivasApi();
    console.log(`Veículos ativos na API Lanza: ${permitidas.size}. Inativos e placas fora da API não são consultados.`);
  } catch (e) {
    console.log(
      `Aviso: não consegui ler os veículos ativos da API Lanza (${e instanceof Error ? e.message : String(e)}). Consultando todos os veículos do app.`,
    );
  }
  const ignoradas = new Set<string>();
  const consultavel = (placa: string): boolean => {
    if (!permitidas) return true;
    const ok = permitidas.has(placa.replace(/[^A-Za-z0-9]/g, "").toUpperCase());
    if (!ok) ignoradas.add(placa);
    return ok;
  };

  let nos = dump();

  if (sessaoExpirada(nos)) {
    throw new Error("O app pediu login (sessão expirada). Entre no app no celular e rode de novo.");
  }

  // Recupera a navegação: menu lateral -> "Regularização"; inicial -> abre o menu; outra tela -> voltar.
  for (let i = 0; i < 5 && !estaNaLista(nos); i++) {
    const regularizacao = nos.find((n) => n.text.trim() === "Regularização");
    const altura = Math.max(...nos.map((n) => n.y2));
    const largura = Math.max(...nos.map((n) => n.x2));
    if (regularizacao && temTexto(nos, "Meus veículos")) {
      tocar(regularizacao);
    } else if (estaNaInicial(nos)) {
      // Ícone do menu: canto superior direito (aprox. 76% da largura, 10% da altura).
      adb(["shell", "input", "tap", String(Math.round(largura * 0.76)), String(Math.round(altura * 0.1))]);
    } else {
      voltar();
    }
    await sleep(PAUSA_MS);
    nos = dump();
  }

  if (!estaNaLista(nos)) {
    throw new Error(
      'Não estou na lista de avisos. Abra no app o menu (topo, à direita) até a lista de "Placa:" e rode de novo.',
    );
  }

  // Sobe a lista até o topo para não pular cards acima da área visível.
  for (let i = 0; i < 8; i++) {
    const antes = nos.map((n) => n.text + n.desc).join("|");
    adb(["shell", "input", "swipe", "600", "900", "600", "1700", "400"]);
    await sleep(PAUSA_MS);
    nos = dump();
    if (nos.map((n) => n.text + n.desc).join("|") === antes) break;
  }

  const feitos = new Set<string>();
  const tentativas = new Map<string, number>();
  const avisos: AvisoApp[] = [];
  let rodadaSemNovidade = 0;

  for (let rodada = 0; rodada < MAX_RODADAS; rodada++) {
    nos = dump();

    // Fecha diálogo de erro que sobrou de um card anterior.
    const ok = nos.find((n) => n.text === "Ok" && n.desc === "Ok");
    if (ok && temTexto(nos, "não pode ser regularizado")) {
      tocar(ok);
      await sleep(PAUSA_MS);
      continue;
    }

    // Só toca em card inteiramente visível (evita tocar em card cortado pela borda).
    const pendentes = cardsVisiveis(nos).filter(
      (c) =>
        consultavel(c.placa) &&
        !feitos.has(`${c.placa}|${c.notificadoEm}`) &&
        c.no.y1 >= 600 &&
        c.no.y2 <= 2450,
    );

    if (pendentes.length === 0) {
      const antes = nos.map((n) => n.text + n.desc).join("|");
      rolarParaBaixo();
      await sleep(PAUSA_MS);
      const depois = dump().map((n) => n.text + n.desc).join("|");
      if (antes === depois) {
        rodadaSemNovidade++;
        if (rodadaSemNovidade >= 2) break;
      } else {
        rodadaSemNovidade = 0;
      }
      continue;
    }

    const alvo = pendentes[0];
    const chave = `${alvo.placa}|${alvo.notificadoEm}`;
    tentativas.set(chave, (tentativas.get(chave) ?? 0) + 1);
    console.log(`Lendo ${alvo.placa} - ${alvo.notificadoEm}`);
    tocar(alvo.no);
    await sleep(PAUSA_MS + 1000);

    let det = dump();
    if (!temTexto(det, "Valor da notificação") && !temTexto(det, "não pode ser regularizado")) {
      await sleep(PAUSA_MS);
      det = dump();
    }

    if (temTexto(det, "não pode ser regularizado")) {
      feitos.add(chave);
      avisos.push({ ...lerDetalhe(alvo.placa, alvo.cidade, alvo.notificadoEm, []), erro: "ACT não pode ser regularizado" });
      const okDet = det.find((n) => n.text === "Ok");
      if (okDet) tocar(okDet);
      await sleep(PAUSA_MS);
      continue;
    }

    if (temTexto(det, "Valor da notificação")) {
      feitos.add(chave);
      avisos.push(lerDetalhe(alvo.placa, alvo.cidade, alvo.notificadoEm, det));
      voltar();
      await sleep(PAUSA_MS);
      continue;
    }

    // Tela inesperada: volta para a lista e tenta o card de novo (até 2 vezes).
    voltar();
    await sleep(PAUSA_MS);
    if ((tentativas.get(chave) ?? 0) >= 2) {
      feitos.add(chave);
      avisos.push({ ...lerDetalhe(alvo.placa, alvo.cidade, alvo.notificadoEm, []), erro: "detalhe não reconhecido" });
    }
  }

  const dryRun = process.argv.includes("--dry-run");

  if (ignoradas.size > 0) {
    console.log(`\nPlacas ignoradas (inativas ou fora da API Lanza): ${[...ignoradas].join(", ")}`);
  }
  console.log(`\nAvisos lidos: ${avisos.length} (com erro: ${avisos.filter((a) => a.erro).length})`);
  for (const a of avisos) {
    console.log(
      `  ${a.placa} | ${a.dataNotificacao} | ${a.cidade} | valor ${a.valor || "-"} | ${a.status || "-"}${a.erro ? ` | ERRO: ${a.erro}` : ""}`,
    );
  }

  const linhas: LinhaDebito[] = avisos.map((a) => {
    const texto = a.dataNotificacao || a.notificadoEm;
    const iso = parseDataBr(texto)?.toISOString().replace(/\D/g, "").slice(0, 14) ?? "";
    return {
      placa: a.placa,
      cidade: a.cidade,
      dataNotificacao: parseDataBr(texto),
      dataTexto: texto,
      valor: parseValorBr(a.valor),
      status: a.erro ? a.erro : a.status,
      prazo: a.prazoRegularizacao,
      motivo: a.motivo,
      veiculo: a.veiculo,
      origem: "App",
      id: `APP-${a.placa}-${iso}`,
    };
  });
  const avisosMsg: AvisoMensagem[] = linhas.map((l) => ({
    placa: l.placa,
    cidade: l.cidade,
    dataNotificacao: l.dataNotificacao,
    dataTexto: l.dataTexto,
    valor: l.valor,
    status: l.status,
  }));

  if (dryRun) {
    // Dry-run: lê o app e mostra as mensagens. Não grava planilha, API nem arquivos.
    console.log("\nDry-run: planilha e API Lanza não foram gravadas.");
  } else {
    const pasta = os.tmpdir();
    const saida = argValor("--out") ?? path.join(pasta, "sigapay_app_avisos.json");
    const payloadSaida = argValor("--payload-out") ?? path.join(pasta, "sigapay_app_payload.json");
    const payload = montarPayload(avisos);
    fs.writeFileSync(saida, JSON.stringify(avisos, null, 2), "utf8");
    fs.writeFileSync(payloadSaida, JSON.stringify(payload, null, 2), "utf8");
    console.log(`\nJSON: ${saida}`);
    console.log(`Payload para a API: ${payloadSaida}`);

    if (!process.argv.includes("--sem-planilha")) {
      try {
        const r = await gravarDebitosEstacionamento(linhas);
        console.log(`\nPlanilha: ${r.caminho}`);
        console.log(`  novos: ${r.novos} | atualizados: ${r.atualizados}`);
      } catch (e) {
        console.log(`\nFalha ao gravar na planilha: ${e instanceof Error ? e.message : String(e)}`);
      }
    }

    // Grava na API Lanza (POST /api/sync/estacionamento).
    try {
      const { ENV_API, carregarEnvDoUsuario } = await import("./lib/carregarEnvUsuario.js");
      carregarEnvDoUsuario([...ENV_API]);
      const { apiRequest } = await import("./lib/apiLanza.js");
      const resp = await apiRequest<Record<string, unknown>>("POST", "/api/sync/estacionamento", {
        payload,
        dryRun: false,
      });
      console.log(
        `\nAPI: novos ${resp.novos ?? 0} | atualizados ${resp.atualizados ?? 0} | sem alteração ${resp.semAlteracao ?? 0} | ignorados ${resp.ignorados ?? 0}`,
      );
      for (const a of (resp.avisos as string[] | undefined) ?? []) console.log(`  aviso: ${a}`);
    } catch (e) {
      console.log(`\nFalha ao gravar na API: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  await emitirMensagensEstacionamento(avisosMsg, dryRun);
}

/** "R$ 12,50" -> 12.5; devolve null se não for valor. */
function parseValorBr(s: string): number | null {
  const n = parseFloat(s.replace(/R\$|\s/g, "").replace(/\./g, "").replace(",", "."));
  return Number.isFinite(n) ? n : null;
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
});
