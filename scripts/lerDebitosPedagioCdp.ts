/**
 * Lê a resposta de `/v1/debitos` do Pedágio Digital a partir do Chrome que o
 * operador já abriu e logou (porta de depuração). O script só observa a rede
 * da aba: não gera token, não resolve reCAPTCHA e não repete a requisição.
 *
 * Uso, a partir de lanza-locacoes-services:
 *   npx tsx scripts/lerDebitosPedagioCdp.ts
 * Quando aparecer "aguardando", clique em consultar na página do portal.
 * A resposta vai para .cache/pedagio-digital/debitos-<data>.json (sem tokens).
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import WebSocket from "ws";

import { REPO_ROOT } from "../src/lib/repoRoot.js";
import { apiRequest } from "./lib/apiLanza.js";
import { ENV_API, carregarEnvDoUsuario } from "./lib/carregarEnvUsuario.js";

/** --dry-run: envia o JSON à API em modo simulação e não grava a planilha. */
const DRY_RUN = process.argv.includes("--dry-run");
/** --recarregar: recarrega a aba do portal; a própria página dispara a consulta de débitos. */
const RECARREGAR = process.argv.includes("--recarregar");

const PORT = Number(process.env.PEDAGIO_CDP_PORT ?? "9225");
const CACHE_DIR = path.join(REPO_ROOT, ".cache", "pedagio-digital");
const TIMEOUT_MS = 10 * 60 * 1000;
const ALVO = /app\.n\.pedagiodigital\.com\/v1\/debitos/i;

const brl = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });

type Aba = { id: string; type: string; url: string; webSocketDebuggerUrl?: string };

type Item = { placa?: string; valor?: number; status?: string };

type Resultado = { ok: true; arquivo: string; json: unknown } | { ok: false; motivo: string };

async function listarAbas(): Promise<Aba[]> {
  const r = await fetch(`http://127.0.0.1:${PORT}/json/list`);
  if (!r.ok) throw new Error(`DevTools respondeu HTTP ${r.status}`);
  return (await r.json()) as Aba[];
}

function resumir(json: unknown): void {
  const debitos = (json as { debitos?: Array<{ itens?: Item[] }> }).debitos ?? [];
  const porPlaca = new Map<string, { qtd: number; valor: number; status: Set<string> }>();
  for (const grupo of debitos) {
    for (const it of grupo.itens ?? []) {
      const placa = it.placa ?? "?";
      const acc = porPlaca.get(placa) ?? { qtd: 0, valor: 0, status: new Set<string>() };
      acc.qtd++;
      acc.valor += it.valor ?? 0;
      if (it.status) acc.status.add(it.status);
      porPlaca.set(placa, acc);
    }
  }
  let total = 0;
  let qtdTotal = 0;
  for (const [placa, acc] of porPlaca) {
    total += acc.valor;
    qtdTotal += acc.qtd;
    console.log(`  ${placa} | ${acc.qtd} passagem(ns) | ${brl.format(acc.valor)} | ${[...acc.status].join(", ")}`);
  }
  console.log(`\nTotal: ${qtdTotal} passagem(ns) | ${brl.format(total)}`);
}

/**
 * Observa a rede de uma aba. Quando a resposta de /v1/debitos termina, lê o corpo
 * via CDP e devolve. Erros HTTP mostram só title/detail (sem cabeçalhos).
 */
function observar(aba: Aba, concluir: (r: Resultado) => void): WebSocket {
  const ws = new WebSocket(aba.webSocketDebuggerUrl!);
  let seq = 1;
  const statusPorReq = new Map<string, number>();
  const pedidosCorpo = new Map<number, string>();
  const tentativas = new Map<string, number>();

  const pedirCorpo = (requestId: string) => {
    const id = seq++;
    pedidosCorpo.set(id, requestId);
    ws.send(JSON.stringify({ id, method: "Network.getResponseBody", params: { requestId } }));
  };

  ws.on("open", () => {
    ws.send(JSON.stringify({ id: seq++, method: "Network.enable", params: {} }));
    if (RECARREGAR) {
      // Espera o Network.enable antes de recarregar, para não perder a requisição.
      setTimeout(() => {
        ws.send(JSON.stringify({ id: seq++, method: "Page.reload", params: {} }));
        console.log("recarregando a aba do portal...");
      }, 1500);
    }
  });

  ws.on("message", (data: WebSocket.RawData) => {
    let msg: {
      id?: number;
      method?: string;
      params?: Record<string, unknown>;
      result?: { body?: string; base64Encoded?: boolean };
      error?: { message?: string };
    };
    try {
      msg = JSON.parse(data.toString());
    } catch {
      return;
    }

    if (msg.method === "Network.responseReceived") {
      const resp = msg.params?.response as { url?: string; status?: number } | undefined;
      const requestId = msg.params?.requestId as string | undefined;
      if (resp?.url && requestId && ALVO.test(resp.url)) {
        statusPorReq.set(requestId, resp.status ?? 0);
        console.log(`resposta /v1/debitos detectada: HTTP ${resp.status}`);
      }
      return;
    }

    if (msg.method === "Network.loadingFinished") {
      const requestId = msg.params?.requestId as string | undefined;
      if (!requestId || !statusPorReq.has(requestId)) return;
      pedirCorpo(requestId);
      return;
    }

    if (msg.id != null && pedidosCorpo.has(msg.id)) {
      const requestId = pedidosCorpo.get(msg.id)!;
      pedidosCorpo.delete(msg.id);
      const status = statusPorReq.get(requestId) ?? 0;
      if (msg.error) {
        // O corpo pode ainda não estar disponível logo após loadingFinished: tenta de novo.
        const n = (tentativas.get(requestId) ?? 0) + 1;
        tentativas.set(requestId, n);
        if (n < 6) {
          setTimeout(() => pedirCorpo(requestId), 800);
          return;
        }
        concluir({ ok: false, motivo: `CDP não devolveu o corpo após ${n} tentativas: ${msg.error.message ?? "erro"}` });
        return;
      }
      const bruto = msg.result?.body ?? "";
      const texto = msg.result?.base64Encoded ? Buffer.from(bruto, "base64").toString("utf8") : bruto;
      if (status !== 200) {
        let detalhe = "";
        try {
          const err = JSON.parse(texto) as { title?: string; detail?: string };
          detalhe = [err.title, err.detail].filter(Boolean).join(" - ");
        } catch {
          /* corpo não é JSON */
        }
        concluir({ ok: false, motivo: `/v1/debitos respondeu HTTP ${status}${detalhe ? `: ${detalhe}` : ""}` });
        return;
      }
      try {
        const json = JSON.parse(texto) as unknown;
        fs.mkdirSync(CACHE_DIR, { recursive: true });
        const arquivo = path.join(
          CACHE_DIR,
          `debitos-${new Date().toISOString().replace(/[:.]/g, "-")}.json`,
        );
        fs.writeFileSync(arquivo, JSON.stringify({ capturadoEm: new Date().toISOString(), json }, null, 2) + "\n", "utf8");
        concluir({ ok: true, arquivo, json });
      } catch {
        concluir({ ok: false, motivo: "corpo de /v1/debitos não é JSON" });
      }
    }
  });

  ws.on("error", () => {
    /* outra aba pode ter caído; as demais seguem */
  });

  return ws;
}

async function main(): Promise<void> {
  carregarEnvDoUsuario(ENV_API);
  let abas: Aba[];
  try {
    abas = await listarAbas();
  } catch {
    throw new Error(
      `Chrome não responde na porta ${PORT}. Abra o Chrome de depuração (capturarPedagioCdp.ts) e logue no portal.`,
    );
  }
  const alvos = abas.filter(
    (a) => a.type === "page" && a.webSocketDebuggerUrl && /pedagiodigital\.com/i.test(a.url ?? ""),
  );
  if (alvos.length === 0) {
    throw new Error("Nenhuma aba do pedagiodigital.com aberta no Chrome de depuração.");
  }

  console.log(`Aguardando: clique em consultar no portal (${alvos.length} aba(s) observada(s)). Limite de 10 min.`);

  const resultado = await new Promise<Resultado>((resolve) => {
    const sockets: WebSocket[] = [];
    let feito = false;
    const concluir = (r: Resultado) => {
      if (feito) return;
      feito = true;
      clearTimeout(timer);
      for (const s of sockets) {
        try {
          s.close();
        } catch {
          /* ignore */
        }
      }
      resolve(r);
    };
    const timer = setTimeout(
      () => concluir({ ok: false, motivo: "tempo esgotado sem resposta de /v1/debitos" }),
      TIMEOUT_MS,
    );
    for (const aba of alvos) sockets.push(observar(aba, concluir));
  });

  if (resultado.ok === false) {
    throw new Error(resultado.motivo);
  }
  console.log(`\nDEBITOS_OK arquivo=${resultado.arquivo}\n`);
  resumir(resultado.json);

  if (DRY_RUN) {
    // Simulação na API: o servidor calcula o que gravaria, sem gravar nada.
    const resp = await apiRequest<Record<string, unknown>>("POST", "/api/sync/pedagios", {
      payload: resultado.json,
      dryRun: true,
    });
    console.log(
      `API (${String(resp.modo ?? "pedagios")}) DRY-RUN: novos ${resp.novos ?? 0} | atualizados ${resp.atualizados ?? 0} | sem alteração ${resp.semAlteracao ?? 0} | ignorados ${resp.ignorados ?? 0} | nada gravado`,
    );
    for (const a of (resp.avisos as string[] | undefined) ?? []) console.log(`  aviso: ${a}`);
    return;
  }

  // Atualiza a planilha no Drive com esta consulta.
  const r = spawnSync("npx", ["tsx", "scripts/planilhaDebitosPedagio.ts", resultado.arquivo], {
    stdio: "inherit",
    shell: true,
  });
  if (r.status !== 0) throw new Error("Consulta capturada, mas a planilha não foi gravada.");
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  });
