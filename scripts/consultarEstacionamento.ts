/**
 * Consulta os ACT/avisos de estacionamento em aberto no SigaPay (sigapay.com.br)
 * e grava pela API Lanza (`POST /api/sync/estacionamento`).
 *
 * Fluxo padrão (SMS, placa a placa):
 *   1. frota ativa ← API Lanza (GET /api/veiculos); só se a API falhar, usa os contratos
 *      ativos de "Contratos - frota.xlsx". Parceiros e modelos das mensagens e da planilha
 *      também vêm da API, com a planilha de contratos como fallback;
 *   2. para cada placa: pede o SMS, lê o código digitado no terminal e verifica
 *      (os avisos em aberto vêm na própria verificação);
 *   3. envia os avisos da placa à API, que grava em cliente-despesas
 *      (categoria Estacionamento), e segue para a próxima placa.
 *
 * Sem --placa percorre a frota ativa: um SMS por veículo. Exige terminal
 * interativo. Enter sem código pula a placa. O SMS é enviado mesmo com --dry-run.
 *
 * Modos:
 *   - Dry-run (--dry-run): consulta o SigaPay de verdade (em simulação), gera e mostra as duas
 *     mensagens (resumo e detalhes) e NÃO grava na planilha nem na API Lanza (a API nem é
 *     chamada para gravar; só a frota ativa é lida).
 *   - Modo normal: grava na API Lanza, atualiza a planilha de débitos e gera as mensagens
 *     (mostra no terminal e salva em .txt ao lado dos dados da planilha).
 *
 * Este script não abre Postgres.
 *
 * Telefone: --phone ou SIGAPAY_PIX_PHONE (variável do usuário).
 * Se o Node reclamar do certificado (fetch failed), defina NODE_EXTRA_CA_CERTS
 * antes de rodar.
 *
 * Modo antigo, sem SMS, com a sessão SIGAPAY_COOKIE/SIGAPAY_TOKEN do usuário
 * (npx tsx scripts/login-sigapay.ps1 ou o bridge): use --sessao.
 *
 * Uso, a partir de lanza-locacoes-services:
 *   npx tsx scripts/consultarEstacionamento.ts [--placa PLACA] [--phone TELEFONE] [--dry-run]
 *   npx tsx scripts/consultarEstacionamento.ts --sessao [--placa PLACA] [--dry-run]
 */
import fs from "node:fs";
import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";

import { ENV_API, carregarEnvDoUsuario } from "./lib/carregarEnvUsuario.js";
import type { AvisoMensagem, LinhaDebito } from "./lib/planilhaEstacionamento.js";

const ENV_SIGAPAY = [
  "SIGAPAY_COOKIE",
  "SIGAPAY_TOKEN",
  "SIGAPAY_API_BASE",
  "SIGAPAY_ORIGIN",
  "SIGAPAY_PATH_AVISOS",
  "SIGAPAY_TLS_INSECURE",
  "SIGAPAY_EXTRA_HEADERS",
  "SIGAPAY_PIX_PHONE",
  "SIGAPAY_PIX_ORIGIN",
  "SIGAPAY_PIX_API_BASE",
];

const args = process.argv.slice(2);

function valorDe(flag: string): string | undefined {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1]?.trim() : undefined;
}

if (args.includes("-h") || args.includes("--help")) {
  console.log(`consultarEstacionamento [--placa PLACA] [--phone TELEFONE] [--dry-run] [--sessao]

ACT/avisos em aberto no SigaPay → API Lanza (cliente-despesas, Estacionamento).
Padrão: SMS placa a placa, com o código digitado no terminal. Sem --placa: frota ativa.
--phone: telefone do SMS (ou SIGAPAY_PIX_PHONE). Enter sem código pula a placa.
--dry-run: consulta o SigaPay (o SMS ainda é enviado), mostra as duas mensagens (resumo e
          detalhes) e não grava na planilha nem na API Lanza.
Modo normal (sem --dry-run): grava na API Lanza, atualiza a planilha e gera as mensagens.
--sem-planilha: no modo normal, não atualiza a planilha (API e mensagens continuam).
--sessao: modo antigo, sem SMS, com SIGAPAY_COOKIE/SIGAPAY_TOKEN.
--codigo-arquivo CAMINHO: lê o código SMS desse arquivo em vez do teclado (PULAR pula a placa).
`);
  process.exit(0);
}

/**
 * Fonte de código por arquivo (--codigo-arquivo): em vez de ler o teclado, espera
 * um arquivo com os dígitos do SMS, lê e apaga. O texto PULAR pula a placa.
 * Serve para quando outro processo (ou pessoa) fornece o código fora do terminal.
 */
function perguntaPorArquivo(caminho: string) {
  return {
    async question(prompt: string): Promise<string> {
      console.log(`${prompt}(aguardando o arquivo ${caminho})`);
      fs.rmSync(caminho, { force: true });
      const limite = Date.now() + 10 * 60 * 1000;
      while (Date.now() < limite) {
        if (fs.existsSync(caminho)) {
          const txt = fs.readFileSync(caminho, "utf8").trim();
          if (txt) {
            fs.rmSync(caminho, { force: true });
            return txt.toUpperCase() === "PULAR" ? "" : txt;
          }
        }
        await new Promise((r) => setTimeout(r, 1000));
      }
      return "";
    },
    close(): void {},
  };
}

const brl = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });

function quando(raw: string, iso: string | null): string {
  const m = raw.trim().match(/^(\d{2}\/\d{2}\/\d{4})(?:[ T](\d{2}:\d{2}))?/);
  if (m) return `${m[1]} ${m[2] ?? ""}`.trim();
  if (!iso) return raw.trim() || "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return raw.trim() || "—";
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(d);
}

type AvisoWeb = {
  id: string;
  valor: number;
  local?: string | null;
  dataHoraRaw: string;
  dataHoraIso: string | null;
};

/** Linhas da planilha de débitos (origem Web). Valor 0 vira "não informado". */
function linhasPlanilhaWeb(rotulo: string, avisos: AvisoWeb[]): LinhaDebito[] {
  return avisos.map((a) => ({
    placa: rotulo,
    cidade: a.local ?? "",
    dataNotificacao: a.dataHoraIso ? new Date(a.dataHoraIso) : null,
    dataTexto: a.dataHoraRaw,
    valor: a.valor > 0 ? a.valor : null,
    status: "Em aberto",
    prazo: "",
    motivo: "",
    veiculo: "",
    origem: "Web" as const,
    id: `EST-${a.id}`,
  }));
}

/** Avisos no formato das mensagens (resumo e detalhes). */
function avisosParaMensagem(rotulo: string, avisos: AvisoWeb[]): AvisoMensagem[] {
  return avisos.map((a) => ({
    placa: rotulo,
    cidade: a.local ?? "",
    dataNotificacao: a.dataHoraIso ? new Date(a.dataHoraIso) : null,
    dataTexto: a.dataHoraRaw,
    valor: a.valor > 0 ? a.valor : null,
    status: "Em aberto",
  }));
}

/**
 * Gera e mostra as duas mensagens. No modo normal também salva em .txt;
 * no dry-run só mostra (nada é gravado).
 */
async function emitirMensagens(avisos: AvisoMensagem[], dryRun: boolean): Promise<void> {
  const { gerarMensagensEstacionamento, salvarMensagensEstacionamento } = await import(
    "./lib/planilhaEstacionamento.js"
  );
  const { resumo, detalhes } = await gerarMensagensEstacionamento(avisos);
  console.log("\n===== MENSAGEM 1: RESUMO =====");
  console.log(resumo);
  console.log("\n===== MENSAGEM 2: DETALHES =====");
  console.log(detalhes);
  if (dryRun) {
    console.log("\nDry-run: mensagens só mostradas, nada gravado.");
    return;
  }
  try {
    const caminhos = salvarMensagensEstacionamento(resumo, detalhes);
    console.log(`\nMensagens salvas em:\n  ${caminhos.resumo}\n  ${caminhos.detalhes}`);
  } catch (e) {
    console.log(`\nNão consegui salvar as mensagens: ${e instanceof Error ? e.message : String(e)}`);
  }
}

async function main(): Promise<void> {
  // Este script não usa Postgres: a leitura da frota e a gravação passam pela API.
  process.env.LANZA_DB_BACKEND = "file";
  carregarEnvDoUsuario([...ENV_API, ...ENV_SIGAPAY]);

  const placaArg = valorDe("--placa");
  const dryRun = args.includes("--dry-run");
  const usarSessao = args.includes("--sessao");

  const { apiRequest, carregarFrotaApi } = await import("./lib/apiLanza.js");
  const { compactPlaca, formatPlacaHyphen } = await import("../src/lib/placa.js");

  if (usarSessao) {
    if (!process.env.SIGAPAY_COOKIE?.trim() && !process.env.SIGAPAY_TOKEN?.trim()) {
      throw new Error("Sem sessão SigaPay. Rode o login/captura do SigaPay para definir SIGAPAY_COOKIE e SIGAPAY_TOKEN.");
    }
  }

  // Frota sempre da API Lanza. Só se a API falhar, usa os contratos ativos da planilha.
  let frota: string[];
  try {
    frota = await carregarFrotaApi(placaArg);
  } catch (e) {
    console.log(
      `Aviso: não consegui ler a frota da API Lanza (${e instanceof Error ? e.message : String(e)}). Usando os contratos ativos da planilha de contratos.`,
    );
    const { frotaAtivaDosContratos } = await import("./lib/planilhaEstacionamento.js");
    const alvo = placaArg ? compactPlaca(placaArg) : null;
    frota = (await frotaAtivaDosContratos()).filter((p) => !alvo || compactPlaca(p) === alvo);
  }
  if (frota.length === 0) {
    throw new Error(`Nenhum veículo ativo na API${placaArg ? ` para ${formatPlacaHyphen(placaArg)}` : ""}.`);
  }
  console.log(
    `Frota ativa (API): ${frota.length} veículo(s)${placaArg ? ` (filtro ${formatPlacaHyphen(placaArg)})` : ""}${dryRun ? " | DRY-RUN" : ""}${usarSessao ? " | sessão" : " | SMS por placa"}\n`,
  );

  if (usarSessao) {
    const { apiFetchJson, SigapayAuthError } = await import("../src/lib/sigapay/client.js");
    const { SIGAPAY_ORIGIN } = await import("../src/lib/sigapay/auth.js");
    const { extrairAvisos, filtrarStatusAviso } = await import("../src/lib/sigapay/avisos.js");

    let raw: unknown;
    try {
      raw = await apiFetchJson<unknown>(process.env.SIGAPAY_PATH_AVISOS?.trim() || "/Aviso/list-logado", {
        query: { placas: frota.map(compactPlaca).join(",") },
        referer: `${SIGAPAY_ORIGIN}/`,
      });
    } catch (e) {
      if (e instanceof SigapayAuthError) {
        throw new Error("Sessão do SigaPay expirou. Refaça a captura/login do SigaPay.");
      }
      throw e;
    }

    const abertos = filtrarStatusAviso(extrairAvisos(raw), "aberto");
    let total = 0;
    for (const a of abertos) {
      total += a.valor;
      console.log(
        `  ${formatPlacaHyphen(a.placa)} | ${quando(a.dataHoraRaw, a.dataHoraIso)} | ${brl.format(a.valor)} | ${a.local ?? "—"} | EST-${a.id}`,
      );
    }
    console.log(`\nSigaPay: ${abertos.length} aviso(s) em aberto | ${brl.format(total)}\n`);

    const avisosMsg: AvisoMensagem[] = [];
    const porPlacaSessao = new Map<string, AvisoWeb[]>();
    for (const a of abertos) {
      const rotulo = formatPlacaHyphen(a.placa);
      porPlacaSessao.set(rotulo, [...(porPlacaSessao.get(rotulo) ?? []), a]);
    }
    for (const [rotulo, lista] of porPlacaSessao) avisosMsg.push(...avisosParaMensagem(rotulo, lista));

    if (dryRun) {
      console.log("Dry-run: planilha e API Lanza não foram gravadas.");
    } else {
      if (!process.argv.includes("--sem-planilha")) {
        try {
          const { gravarDebitosEstacionamento } = await import("./lib/planilhaEstacionamento.js");
          const linhas = [...porPlacaSessao].flatMap(([rotulo, lista]) => linhasPlanilhaWeb(rotulo, lista));
          const r = await gravarDebitosEstacionamento(linhas);
          console.log(`Planilha: novos ${r.novos} | atualizados ${r.atualizados}`);
        } catch (e) {
          console.log(`Falha ao gravar na planilha: ${e instanceof Error ? e.message : String(e)}`);
        }
      }

      const resp = await apiRequest<Record<string, unknown>>("POST", "/api/sync/estacionamento", {
        payload: raw,
        placa: placaArg ? formatPlacaHyphen(placaArg) : undefined,
        dryRun: false,
      });

      console.log(
        `API (${String(resp.modo ?? "estacionamento")}): novos ${resp.novos ?? 0} | atualizados ${resp.atualizados ?? 0} | sem alteração ${resp.semAlteracao ?? 0} | ignorados ${resp.ignorados ?? 0}`,
      );
      const avisos = (resp.avisos as string[] | undefined) ?? [];
      for (const a of avisos) console.log(`  aviso: ${a}`);
    }

    await emitirMensagens(avisosMsg, dryRun);
    return;
  }

  // ── Fluxo por SMS, placa a placa ────────────────────────────────────────────
  const phone = valorDe("--phone") ?? process.env.SIGAPAY_PIX_PHONE?.trim();
  if (!phone) {
    throw new Error("Informe o telefone do SMS: --phone 48999999999 ou SIGAPAY_PIX_PHONE.");
  }
  const codigoArquivo = valorDe("--codigo-arquivo");
  if (!codigoArquivo && !input.isTTY) {
    throw new Error(
      "O código SMS é digitado no terminal: rode em um terminal interativo (ou use --codigo-arquivo ou --sessao).",
    );
  }
  const { consultarPlacaPorOtp } = await import("./lib/sigapayPixFluxo.js");

  let qtdAvisos = 0;
  let total = 0;
  let novos = 0;
  let atualizados = 0;
  let semAlteracao = 0;
  let ignorados = 0;
  const avisosApi: string[] = [];
  const pendencias: string[] = [];
  const avisosMsg: AvisoMensagem[] = [];

  const rl = codigoArquivo
    ? perguntaPorArquivo(codigoArquivo)
    : readline.createInterface({ input, output });
  try {
    for (let i = 0; i < frota.length; i++) {
      const placa = frota[i]!;
      const rotulo = formatPlacaHyphen(placa);
      console.log(`\n=== ${i + 1}/${frota.length} ${rotulo} ===`);

      const res = await consultarPlacaPorOtp(rl, phone, placa);
      if (res.pulada) {
        console.log(`  ${res.erro ?? "placa pulada"}`);
        pendencias.push(`${rotulo}: ${res.erro ?? "placa pulada"}`);
        continue;
      }
      if (res.avisos.length === 0) {
        console.log("  Sem ACT em aberto.");
        continue;
      }

      for (const a of res.avisos) {
        qtdAvisos++;
        total += a.valor;
        console.log(
          `  ${rotulo} | ${quando(a.dataHoraRaw, a.dataHoraIso)} | ${brl.format(a.valor)} | ${a.local ?? "—"} | EST-${a.id}`,
        );
      }

      avisosMsg.push(...avisosParaMensagem(rotulo, res.avisos));

      // Dry-run: só consulta o SigaPay. Não grava na planilha nem na API Lanza.
      if (dryRun) {
        console.log("  Dry-run: planilha e API Lanza não gravadas.");
        continue;
      }

      // Planilha de débitos (G:\My Drive\Lanza Locações). Não grava com --sem-planilha.
      if (!process.argv.includes("--sem-planilha")) {
        try {
          const { gravarDebitosEstacionamento } = await import("./lib/planilhaEstacionamento.js");
          const r = await gravarDebitosEstacionamento(linhasPlanilhaWeb(rotulo, res.avisos));
          console.log(`  Planilha: novos ${r.novos} | atualizados ${r.atualizados}`);
        } catch (e) {
          const m = e instanceof Error ? e.message : String(e);
          console.log(`  Falha ao gravar na planilha: ${m}`);
          pendencias.push(`${rotulo}: falha na planilha (${m})`);
        }
      }

      try {
        const resp = await apiRequest<Record<string, unknown>>("POST", "/api/sync/estacionamento", {
          payload: res.payload,
          placa: rotulo,
          dryRun: false,
        });
        novos += Number(resp.novos ?? 0);
        atualizados += Number(resp.atualizados ?? 0);
        semAlteracao += Number(resp.semAlteracao ?? 0);
        ignorados += Number(resp.ignorados ?? 0);
        for (const a of (resp.avisos as string[] | undefined) ?? []) avisosApi.push(`${rotulo}: ${a}`);
        console.log(
          `  API: novos ${resp.novos ?? 0} | atualizados ${resp.atualizados ?? 0} | sem alteração ${resp.semAlteracao ?? 0} | ignorados ${resp.ignorados ?? 0}`,
        );
      } catch (e) {
        const m = e instanceof Error ? e.message : String(e);
        console.log(`  Falha ao gravar na API: ${m}`);
        pendencias.push(`${rotulo}: falha ao gravar (${m})`);
      }
    }
  } finally {
    rl.close();
  }

  console.log(`\nSigaPay: ${qtdAvisos} aviso(s) em aberto | ${brl.format(total)}`);
  if (dryRun) {
    console.log("Dry-run: planilha e API Lanza não foram gravadas.");
  } else {
    console.log(
      `API: novos ${novos} | atualizados ${atualizados} | sem alteração ${semAlteracao} | ignorados ${ignorados}`,
    );
  }
  for (const a of avisosApi) console.log(`  aviso: ${a}`);
  if (pendencias.length > 0) {
    console.log(`\nPlacas sem consulta ou sem gravação (${pendencias.length}):`);
    for (const p of pendencias) console.log(`  ${p}`);
    if (pendencias.some((p) => p.includes("fetch failed"))) {
      console.log(
        "  Dica: 'fetch failed' costuma ser o certificado TLS. Defina NODE_EXTRA_CA_CERTS antes de rodar.",
      );
    }
  }

  await emitirMensagens(avisosMsg, dryRun);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
});
