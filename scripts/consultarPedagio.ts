/**
 * Consulta as passagens de pedágio em aberto no Pedágio Digital
 * (pedagiodigital.com) e grava pela API Lanza (`POST /api/sync/pedagios`).
 *
 * Fluxo:
 *   1. frota ativa ← API Lanza (GET /api/veiculos);
 *   2. passagens ← portal, com a sessão capturada no navegador;
 *   3. JSON do portal → API, que grava em cliente-despesas (categoria Pedágio).
 *
 * Este script não abre Postgres. Com --dry-run a API só simula.
 *
 * Sessão do portal: .cache/pedagio-digital/session.json. Se não houver (ou
 * expirar), abre o Chrome, preenche CPF e senha (PEDAGIO_DIGITAL_LOGIN/SENHA)
 * e espera você resolver o reCAPTCHA e clicar em Sign. Depois segue sozinho.
 *
 * Uso, a partir de lanza-locacoes-services:
 *   npx tsx scripts/consultarPedagio.ts [--placa PLACA] [--dry-run]
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { ENV_API, carregarEnvDoUsuario } from "./lib/carregarEnvUsuario.js";

const args = process.argv.slice(2);

function valorDe(flag: string): string | undefined {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1]?.trim() : undefined;
}

if (args.includes("-h") || args.includes("--help")) {
  console.log(`consultarPedagio [--placa PLACA] [--dry-run]

Passagens em aberto no Pedágio Digital → API Lanza (cliente-despesas, Pedágio).
Sem --placa: frota ativa. --dry-run: a API só simula, não grava.
Sessão: .cache/pedagio-digital/session.json (capturarPedagioCdp.ts).
`);
  process.exit(0);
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

/**
 * Usa a sessão capturada pelo navegador (arquivo) em vez da variável do usuário,
 * que pode estar antiga. Devolve a data da captura, se houver.
 */
function usarSessaoCapturada(): string | null {
  const f = path.resolve(".cache", "pedagio-digital", "session.json");
  if (!fs.existsSync(f)) return null;
  const s = JSON.parse(fs.readFileSync(f, "utf8")) as {
    cookie?: string;
    csrf?: string;
    savedAt?: string;
  };
  if (!s.cookie || !s.csrf) return null;
  process.env.PEDAGIO_DIGITAL_COOKIE = s.cookie;
  process.env.PEDAGIO_DIGITAL_CSRF = s.csrf;
  return s.savedAt ?? "data desconhecida";
}

/**
 * Abre o Chrome, preenche CPF e senha (variáveis do usuário) e espera o operador
 * resolver o reCAPTCHA e clicar em Sign. Quando a sessão cai no cache, grava
 * .cache/pedagio-digital/session.json. Devolve true se capturou.
 */
function capturarSessaoComLogin(): boolean {
  console.log("Sessão do Pedágio Digital ausente ou expirada: abrindo o Chrome para login assistido.");
  console.log("Resolva o reCAPTCHA e clique em Sign; a consulta segue sozinha.\n");
  const r = spawnSync("npx", ["tsx", "scripts/capturarPedagioCdp.ts", "--preencher"], {
    stdio: "inherit",
    shell: true,
  });
  return r.status === 0;
}

async function main(): Promise<void> {
  // Este script não usa Postgres: a leitura da frota e a gravação passam pela API.
  process.env.LANZA_DB_BACKEND = "file";
  carregarEnvDoUsuario([...ENV_API, "PEDAGIO_DIGITAL_LOGIN", "PEDAGIO_DIGITAL_SENHA"]);

  const placaArg = valorDe("--placa");
  const dryRun = args.includes("--dry-run");

  let capturadaEm = usarSessaoCapturada();
  if (!capturadaEm) {
    if (!capturarSessaoComLogin()) {
      throw new Error("Não consegui capturar a sessão do Pedágio Digital. Tente de novo.");
    }
    capturadaEm = usarSessaoCapturada();
    if (!capturadaEm) throw new Error("Sessão não foi gravada após o login.");
  }

  const { apiRequest, carregarFrotaApi } = await import("./lib/apiLanza.js");
  const { bffFetchJson, PedagioAuthError } = await import("../src/lib/pedagioDigital/client.js");
  const { PEDAGIO_DIGITAL_ORIGIN, clearPedagioSession } = await import(
    "../src/lib/pedagioDigital/auth.js"
  );
  const { extrairPassagens, filtrarStatus } = await import("../src/lib/pedagioDigital/passagens.js");
  const { compactPlaca, formatPlacaHyphen } = await import("../src/lib/placa.js");

  const frota = await carregarFrotaApi(placaArg);
  if (frota.length === 0) {
    throw new Error(`Nenhum veículo ativo na API${placaArg ? ` para ${formatPlacaHyphen(placaArg)}` : ""}.`);
  }
  console.log(
    `Frota ativa (API): ${frota.length} veículo(s)${placaArg ? ` (filtro ${formatPlacaHyphen(placaArg)})` : ""}${dryRun ? " | DRY-RUN" : ""}`,
  );
  console.log(`Sessão do portal capturada em: ${capturadaEm}\n`);

  const buscarPassagens = () =>
    bffFetchJson<unknown>("/Passagem/list-logado", {
      query: { placas: frota.map(compactPlaca).join(",") },
      referer: `${PEDAGIO_DIGITAL_ORIGIN}/home.html?auth=1`,
    });

  let raw: unknown;
  try {
    raw = await buscarPassagens();
  } catch (e) {
    if (!(e instanceof PedagioAuthError)) throw e;
    // Sessão expirou no meio: login assistido de novo e uma nova tentativa.
    if (!capturarSessaoComLogin()) {
      throw new Error("Sessão do Pedágio Digital expirou e não foi recapturada.");
    }
    usarSessaoCapturada();
    clearPedagioSession();
    raw = await buscarPassagens();
  }

  const abertas = filtrarStatus(extrairPassagens(raw), "aberto");
  let total = 0;
  for (const p of abertas) {
    total += p.valor;
    const local = [p.praca, p.rodovia].filter(Boolean).join(" · ") || "—";
    console.log(
      `  ${formatPlacaHyphen(p.placa)} | ${quando(p.dataHoraRaw, p.dataHoraIso)} | ${brl.format(p.valor)} | ${local} | PED-${p.id}`,
    );
  }
  console.log(`\nPedágio Digital: ${abertas.length} passagem(ns) em aberto | ${brl.format(total)}\n`);

  const resp = await apiRequest<Record<string, unknown>>("POST", "/api/sync/pedagios", {
    payload: raw,
    placa: placaArg ? formatPlacaHyphen(placaArg) : undefined,
    dryRun,
  });

  console.log(
    `API (${String(resp.modo ?? "pedagios")}): novos ${resp.novos ?? 0} | atualizados ${resp.atualizados ?? 0} | sem alteração ${resp.semAlteracao ?? 0} | ignorados ${resp.ignorados ?? 0}${dryRun ? " | simulação, nada gravado" : ""}`,
  );
  const avisos = (resp.avisos as string[] | undefined) ?? [];
  for (const a of avisos) console.log(`  aviso: ${a}`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
});
