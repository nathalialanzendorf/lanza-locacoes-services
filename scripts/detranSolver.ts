/**
 * LOGIN + SOLVER DE CAPTCHA do DETRAN SC, num Chrome REAL controlado por CDP.
 *
 * Por que funciona: o Cloudflare Turnstile recusa navegadores AUTOMATIZADOS
 * (Playwright/Selenium → navigator.webdriver=true). Aqui o Chrome é nativo — só
 * o "ouvimos"/dirigimos pela porta de depuração (CDP). Como a página é real e na
 * origem correta, o Turnstile emite tokens válidos que o backend aceita.
 *
 * Fluxo:
 *   1. Abre o Chrome (perfil dedicado) no portal. Você faz o login gov.br (cert
 *      A1 do repositório do Windows é apresentado quase automaticamente) e abre
 *      UMA vez a tela de consulta de veículo — assim o portal renderiza o widget
 *      Turnstile e capturamos o sitekey. A partir daí é automático.
 *   2. Capturamos da rede o JWT (Authorization), X-Empresa e X-App-Version.
 *   3. Para cada veículo ATIVO/SC da frota (API Lanza; planilha de contratos só se a API falhar):
 *      minamos um token Turnstile fresco no
 *      próprio browser e chamamos requisitar-consulta?...&c=<token> +
 *      resposta-consulta, gravando o payload.
 *   4. Fecha o Chrome assim que o login (JWT) é capturado e grava DETRAN_SC_* no env.
 *   5. Consulta a frota via API Node (sem browser) e ingere INFRAÇÕES + IPVA/LIC.
 *      Modo --so-token: mina um captcha antes de fechar o Chrome.
 *
 * Uso:
 *   npx tsx scripts/detranSolver.ts [--placa PLACA] [--dry-run] [--so-token]
 *     --placa PLACA   processa só essa placa
 *     --dry-run       consulta o DETRAN, mostra as mensagens e não grava
 *                     planilha, API, PDFs nem JSON
 *     --so-token      só mina e imprime metadados de um token (para usar com
 *                     `sync-infracoes --captcha <c> --placa PLACA`)
 *
 * Env opcionais:
 *   DETRAN_SC_TURNSTILE_SITEKEY  crava o sitekey (pula a auto-descoberta)
 *   CHROME_USER_DATA_DIR         perfil do Chrome (default: tmp dedicado)
 *   DETRAN_SC_DEBUG=1            loga respostas cruas
 */
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import WebSocket from "ws";

import { DETRAN_SC_API_BASE } from "../src/lib/detranSc/auth.js";
import {
  espelharPdfMultasPorPlaca,
  nomeArquivoPdfInfracao,
} from "../src/lib/infracaoPdfStorage.js";
import { PlanilhaMultasExcel } from "../src/lib/planilhaMultasExcel.js";
import { compactPlaca } from "../src/lib/placa.js";
import { DETRAN_BROWSER_HOOK } from "./detranBrowserHook.js";
import { carregarEnvDoUsuario, ENV_API } from "./lib/carregarEnvUsuario.js";
import { cadastroDaFrota, carregarFrotaLanza } from "./lib/frotaLanza.js";
import { montarMensagensInfracoes, type ConsultaInfracao } from "./lib/mensagemInfracoesDetran.js";

const PORT = 9222;
const PORTAL = "https://servicos.detran.sc.gov.br/";
const API_HOST = "backend.detran.sc.gov.br";
const OUT_DIR = path.resolve("relatorios/_tmp/detran");
// Sitekey do Turnstile do portal DETRAN SC (extraído do bundle index-*.js;
// estático para o site). Serve de default; pode ser sobreposto por env
// (DETRAN_SC_TURNSTILE_SITEKEY) ou pela captura de rede, se o portal o trocar.
const DETRAN_SC_SITEKEY = "0x4AAAAAACHoBaRqG-bgkhK1";
// Action que o portal usa no Turnstile para o dossiê de veículo (infrações +
// débitos). Extraído do chunk ConsultaDossieVeiculo-*.js: $turnstile("consulta_dossie_veiculo").
// O backend valida o action; minar sem ele dava "Captcha inválido".
const DETRAN_SC_ACTION = process.env.DETRAN_SC_TURNSTILE_ACTION?.trim() || "consulta_dossie_veiculo";
const USER_DATA_DIR =
  process.env.CHROME_USER_DATA_DIR ?? path.join(os.tmpdir(), "lanza_chrome_detran");
const DEBUG = process.env.DETRAN_SC_DEBUG === "1";

const CHROME_CANDS = [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  path.join(os.homedir(), "AppData/Local/Google/Chrome/Application/chrome.exe"),
];

type Cred = { auth?: string; empresa?: string; appVersion?: string };

function acharChrome(): string {
  for (const c of CHROME_CANDS) if (fs.existsSync(c)) return c;
  return "chrome";
}

/**
 * Setup gratuito do login por certificado A1: importa o .pfx em
 * Cert:\CurrentUser\My e define a política do Chrome AutoSelectCertificateForUrls
 * (HKCU, sem admin), para o Chrome apresentar o certificado sozinho no gov.br.
 */
function runCertSetup(): void {
  const ps1 = path.resolve("scripts/detranCertSetup.ps1");
  if (process.platform !== "win32") {
    console.log("(setup de certificado é específico do Windows — pulado)");
    return;
  }
  try {
    const out = execFileSync(
      "powershell",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", ps1],
      { encoding: "utf8" },
    );
    process.stdout.write(out);
  } catch (e) {
    console.error(
      "AVISO: setup de certificado falhou:",
      e instanceof Error ? e.message : String(e),
    );
  }
}

// Padrões de texto para dirigir o login gov.br (Entrar → certificado digital) e,
// depois, abrir a tela de consulta de veículo. Best-effort e idempotente.
const LOGIN_PATTERNS = [
  "entrar com gov",
  "acessar o portal via gov",
  "acessar.*gov\\.br",
  "via gov\\.br",
  "seu certificado digital",
  "login com certificado",
  "certificado digital",
  "certificado",
  "outras opc",
  "outras op\\u00e7",
];
const CONSULTA_PATTERNS = [
  "consulta de ve",
  "consultar ve",
  "consulta.*ve\\u00edculo",
  "ve\\u00edculos?",
  "consultar",
];

function lerHeader(h: Record<string, string>, nome: string): string | undefined {
  const alvo = nome.toLowerCase();
  for (const [k, v] of Object.entries(h)) if (k.toLowerCase() === alvo) return v;
  return undefined;
}

/** Cliente CDP mínimo com correlação id↔resposta e despacho de eventos. */
class Cdp {
  private id = 1;
  private pending = new Map<
    number,
    { resolve: (v: any) => void; reject: (e: Error) => void }
  >();
  private handlers: ((m: any) => void)[] = [];

  constructor(private ws: WebSocket) {
    ws.on("message", (data: WebSocket.RawData) => {
      let m: any;
      try {
        m = JSON.parse(data.toString());
      } catch {
        return;
      }
      if (typeof m.id === "number" && this.pending.has(m.id)) {
        const p = this.pending.get(m.id)!;
        this.pending.delete(m.id);
        if (m.error) p.reject(new Error(m.error.message ?? "CDP error"));
        else p.resolve(m.result);
        return;
      }
      // Um handler que lança NÃO pode derrubar o processo (ws 'message' relança).
      for (const h of this.handlers) {
        try {
          h(m);
        } catch {
          /* handler resiliente */
        }
      }
    });
  }

  onEvent(fn: (m: any) => void): void {
    this.handlers.push(fn);
  }

  // Timeout em TODA chamada: se um diálogo nativo bloquear o renderizador, o
  // Runtime.evaluate nunca responderia e travaria o laço. Aqui rejeitamos.
  send(
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string,
    timeoutMs = 12000,
  ): Promise<any> {
    return new Promise((resolve, reject) => {
      const id = this.id++;
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`CDP timeout: ${method}`));
        }
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      try {
        this.ws.send(JSON.stringify({ id, method, params, sessionId }));
      } catch (e) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(e as Error);
      }
    });
  }

  /** Avalia JS na página e devolve o valor por cópia (com await de Promise). */
  async evaluate<T = unknown>(
    expression: string,
    sessionId: string,
    timeoutMs = 12000,
  ): Promise<T> {
    const r = await this.send(
      "Runtime.evaluate",
      { expression, awaitPromise: true, returnByValue: true },
      sessionId,
      timeoutMs,
    );
    if (r?.exceptionDetails) {
      const ex = r.exceptionDetails;
      const msg =
        ex.exception?.description ?? ex.exception?.value ?? ex.text ?? "erro JS";
      throw new Error(String(msg));
    }
    return r?.result?.value as T;
  }
}

const DEVTOOLS_HOSTS = ["127.0.0.1", "[::1]"];

/** Edge também ocupa 9222 em 127.0.0.1; o Chrome deste perfil escuta em ::1. */
async function lerDevtools(): Promise<string | null> {
  for (const host of DEVTOOLS_HOSTS) {
    try {
      const r = await fetch(`http://${host}:${PORT}/json/version`);
      if (!r.ok) continue;
      const j = (await r.json()) as { webSocketDebuggerUrl?: string; Browser?: string };
      if (!j.webSocketDebuggerUrl) continue;
      if (j.Browser && !/chrome/i.test(j.Browser)) continue;
      return j.webSocketDebuggerUrl;
    } catch {
      /* próximo host */
    }
  }
  return null;
}

async function esperarDevtools(): Promise<string> {
  for (let i = 0; i < 60; i++) {
    const ws = await lerDevtools();
    if (ws) return ws;
    await new Promise((res) => setTimeout(res, 500));
  }
  throw new Error("DevTools não respondeu na porta de depuração.");
}

async function chromeVivo(): Promise<boolean> {
  return (await lerDevtools()) !== null;
}

/**
 * Encerra só o Chrome do perfil do DETRAN (user-data-dir dedicado).
 * Não mexe nas outras janelas do Chrome do usuário.
 */
function matarChromeDoPerfil(): void {
  const alvo = USER_DATA_DIR;
  try {
    if (process.platform === "win32") {
      const script = [
        `$alvo = ${JSON.stringify(alvo)}.ToLower()`,
        `Get-CimInstance Win32_Process -Filter "Name = 'chrome.exe'" |`,
        `  Where-Object { $_.CommandLine -and $_.CommandLine.ToLower().Contains($alvo) } |`,
        `  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`,
      ].join(" ");
      execFileSync("powershell", ["-NoProfile", "-Command", script], { stdio: "ignore" });
      return;
    }
    execFileSync("pkill", ["-f", alvo], { stdio: "ignore" });
  } catch {
    /* já não está rodando */
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function jwtSemBearer(auth: string): string {
  return auth.replace(/^Bearer\s+/i, "").trim();
}

/** JWT plausível — evita aceitar lixo do storage e gravar token inválido no env. */
function isLikelyJwt(auth: string): boolean {
  const jwt = jwtSemBearer(auth);
  const parts = jwt.split(".");
  return (
    parts.length === 3 &&
    jwt.startsWith("eyJ") &&
    jwt.length >= 80 &&
    jwt.length <= 2000
  );
}

/** Grava JWT/empresa/appVersion capturados no env da sessão e no utilizador (Windows). */
function persistDetranScAuth(cred: Cred): void {
  if (!cred.auth || !isLikelyJwt(cred.auth)) return;
  const jwt = jwtSemBearer(cred.auth);
  process.env.DETRAN_SC_AUTH = jwt;
  if (cred.empresa) process.env.DETRAN_SC_EMPRESA = cred.empresa;
  if (cred.appVersion) process.env.DETRAN_SC_APP_VERSION = cred.appVersion;

  if (process.platform !== "win32") {
    console.log("✓ DETRAN_SC_* atualizado nesta sessão (persistência só em Windows).");
    return;
  }

  const pairs: [string, string][] = [["DETRAN_SC_AUTH", jwt]];
  if (cred.empresa) pairs.push(["DETRAN_SC_EMPRESA", cred.empresa]);
  if (cred.appVersion) pairs.push(["DETRAN_SC_APP_VERSION", cred.appVersion]);

  for (const [name, value] of pairs) {
    const r = spawnSync(
      "powershell",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `[Environment]::SetEnvironmentVariable('${name}', $env:LANZA_DETRAN_V, 'User')`,
      ],
      { env: { ...process.env, LANZA_DETRAN_V: value }, stdio: "pipe" },
    );
    if (r.status !== 0) {
      console.warn(`AVISO: não gravei ${name} no env do utilizador.`);
    }
  }
  console.log("✓ Credenciais gravadas em DETRAN_SC_* (utilizador).");
}

/** .env.local não sobrescreve variáveis já definidas no ambiente. */
function loadEnvLocal(): void {
  const envLocal = path.resolve(".env.local");
  if (!fs.existsSync(envLocal)) return;
  for (const line of fs.readFileSync(envLocal, "utf8").split(/\r?\n/)) {
    const m = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
    if (!m || process.env[m[1]!]) continue;
    let v = m[2]!.trim();
    if (
      (v.startsWith('"') && v.endsWith('"')) ||
      (v.startsWith("'") && v.endsWith("'"))
    ) {
      v = v.slice(1, -1);
    }
    process.env[m[1]!] = v;
  }
}

const API_BASE = (process.env.LANZA_API_BASE?.trim() || "https://api.lanzalocacoes.vercel.app").replace(
  /\/+$/,
  "",
);
let apiBearer = process.env.LANZA_BEARER_TOKEN?.trim() || "";

async function apiHeaders(): Promise<Record<string, string>> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    "Content-Type": "application/json",
  };
  const key = process.env.LANZA_API_KEY?.trim();
  if (key) {
    headers["X-API-Key"] = key;
    return headers;
  }
  if (!apiBearer) {
    const email = process.env.LANZA_API_EMAIL?.trim();
    const password = process.env.LANZA_API_PASSWORD?.trim();
    if (!email || !password) {
      throw new Error(
        "API sem autenticação. Defina LANZA_API_KEY, LANZA_BEARER_TOKEN ou LANZA_API_EMAIL e LANZA_API_PASSWORD.",
      );
    }
    const res = await fetch(`${API_BASE}/api/auth/login`, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    const body = (await res.json().catch(() => ({}))) as { token?: string; error?: string };
    if (!res.ok || !body.token) {
      throw new Error(`Login da API falhou (HTTP ${res.status}): ${body.error ?? "sem token"}`);
    }
    apiBearer = body.token;
  }
  headers.Authorization = `Bearer ${apiBearer}`;
  return headers;
}

/** Envia o dossiê já consultado. A API grava infrações e IPVA/licenciamento no banco. */
async function gravarPlacaViaApi(placa: string, payload: unknown, ticket?: string): Promise<void> {
  const headers = await apiHeaders();
  const body = JSON.stringify({ placa, payload, ticket, noRs: true });
  for (const nome of ["infracoes", "ipva-licenciamento"] as const) {
    const res = await fetch(`${API_BASE}/api/sync/${nome}`, { method: "POST", headers, body });
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`API ${nome} HTTP ${res.status}: ${text.slice(0, 280)}`);
    }
    console.log(`    API ${nome}: HTTP ${res.status}`);
  }
}

/**
 * Baixa o AIT de cada multa DENTRO da página do DETRAN (mesma sessão/TLS do navegador)
 * e grava em `Multas por placa\<PLACA>\` (a pasta é criada se não existir).
 * Não desliga verificação TLS.
 */
async function baixarPdfsNoChrome(
  cdp: Cdp,
  sid: string,
  placa: string,
  payload: unknown,
  cred: Cred,
): Promise<{ salvos: number; falhas: number; avisos: string[] }> {
  const p = payload as {
    token?: string;
    infracoes?: { idAutoInfracao?: number | null; numeroAuto?: string }[];
    historicoInfracoes?: { idAutoInfracao?: number | null; numeroAuto?: string }[];
  };
  const ticket = String(p.token ?? "").trim();
  const placaKey = compactPlaca(placa);
  const itens = [...(p.infracoes ?? []), ...(p.historicoInfracoes ?? [])].filter(
    (i) => i && i.numeroAuto && i.idAutoInfracao != null,
  );
  const avisos: string[] = [];
  let salvos = 0;
  let falhas = 0;

  for (const it of itens) {
    const auto = String(it.numeroAuto);
    const url = `${DETRAN_SC_API_BASE}/veiculo/ait-pdf?p=${encodeURIComponent(placaKey)}&t=${encodeURIComponent(ticket)}&a=${encodeURIComponent(String(it.idAutoInfracao))}`;
    const res: { status: number; b64?: string; erro?: string } = await cdp.evaluate<{ status: number; b64?: string; erro?: string }>(
      `(async () => {
        const c = new AbortController();
        const t = setTimeout(() => c.abort(), 30000);
        try {
          const r = await fetch(${JSON.stringify(url)}, {
            headers: {
              Authorization: ${JSON.stringify(cred.auth ?? "")},
              "X-Empresa": ${JSON.stringify(cred.empresa ?? "")},
              "X-App-Version": ${JSON.stringify(cred.appVersion ?? "")},
              Accept: "application/pdf, application/octet-stream, */*",
            },
            signal: c.signal,
          });
          if (!r.ok) {
            const corpo = (await r.text().catch(() => "")).slice(0, 300);
            return { status: r.status, erro: \`HTTP \${r.status}: \${corpo}\` };
          }
          const buf = new Uint8Array(await r.arrayBuffer());
          let s = "";
          for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode.apply(null, buf.subarray(i, i + 8192));
          return { status: r.status, b64: btoa(s) };
        } catch (e) {
          return { status: 0, erro: String(e) };
        } finally {
          clearTimeout(t);
        }
      })()`,
      sid,
      45_000,
    ).catch((e: unknown) => ({ status: 0, erro: e instanceof Error ? e.message : String(e) }));

    if (!res.b64) {
      falhas++;
      avisos.push(`${auto} [AIT]: ${res.erro ?? `HTTP ${res.status}`}`);
      continue;
    }
    const buf = Buffer.from(res.b64, "base64");
    if (buf.length < 64 || buf.subarray(0, 4).toString("ascii") !== "%PDF") {
      falhas++;
      avisos.push(`${auto} [AIT]: resposta não é PDF (${buf.length} bytes)`);
      continue;
    }
    const r = espelharPdfMultasPorPlaca(buf, placa, nomeArquivoPdfInfracao(auto, placa, "ait"));
    avisos.push(`${auto} [AIT]: ${r.aviso}`);
    salvos++;
  }
  return { salvos, falhas, avisos };
}

/**
 * Veículos a consultar no DETRAN (frota da API Lanza) e o cadastro para planilha e mensagens.
 * Sem API, a planilha de contratos entra como fallback (com RENAVAM na coluna 14). Se nenhum
 * veículo tiver RENAVAM, o erro sai antes de abrir o Chrome.
 */
async function carregarFrotaParaConsulta(placaFiltro?: string) {
  const frota = await carregarFrotaLanza({ placa: placaFiltro });
  if (frota.origem === "contratos") {
    console.log(`AVISO: API Lanza indisponível (${frota.motivoFallback}). Frota lida da planilha de contratos.\n`);
  }
  const veiculos = frota.veiculos
    .filter((v) => v.renavam)
    .map((v) => ({ placa: v.placa, renavam: v.renavam! }));
  if (veiculos.length === 0) {
    throw new Error(
      `Nenhum veículo com RENAVAM para consultar (${frota.veiculos.length} na frota, origem: ${frota.origem}). Verifique a API Lanza.`,
    );
  }
  return {
    origem: frota.origem,
    veiculos,
    cadastro: cadastroDaFrota(frota),
  };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  // Diagnóstico: só baixa os AITs (sem API, sem planilha, sem JSON).
  const soPdfs = args.includes("--so-pdfs");
  const soToken = args.includes("--so-token");
  const setupOnly = args.includes("--setup-cert");
  // Login MANUAL por padrão (como no RS): você conduz o gov.br na janela; o
  // solver só captura credenciais/sitekey e mina o captcha. --auto-login ativa
  // os cliques automáticos no portal (experimental).
  const autoLogin = args.includes("--auto-login");
  const placaIdx = args.indexOf("--placa");
  const placaFiltro = placaIdx >= 0 ? args[placaIdx + 1] : undefined;

  fs.mkdirSync(OUT_DIR, { recursive: true });
  carregarEnvDoUsuario([...ENV_API]);
  loadEnvLocal();
  // Fora do dry-run, a gravação é sempre pela API: falha de autenticação aborta agora,
  // antes de abrir o Chrome, em vez de no meio da frota.
  if (!dryRun && !soPdfs) {
    await apiHeaders();
    console.log("API autenticada. Gravando pela API.\n");
  }

  // Setup do login por certificado A1 (import do .pfx + política do Chrome).
  // Roda ANTES de abrir o Chrome para a política valer já no arranque.
  if (setupOnly || autoLogin) {
    console.log("== Setup do certificado digital (A1) ==");
    runCertSetup();
    console.log("");
    if (setupOnly) {
      console.log("Setup concluído. Rode o solver sem --setup-cert para consultar.");
      return;
    }
  }

  // Frota antes do Chrome: se não houver veículo consultável, o erro sai sem abrir o navegador.
  // O --so-token só mina captcha e não precisa da frota.
  const frotaConsulta = soToken ? null : await carregarFrotaParaConsulta(placaFiltro);

  // 1) Chrome + CDP. Fecha no finally: sucesso, erro ou dry-run.
  let fecharChrome: (() => Promise<void>) | null = null;
  const aoInterromper = () => {
    matarChromeDoPerfil();
    process.exit(130);
  };
  process.once("SIGINT", aoInterromper);
  process.once("SIGTERM", aoInterromper);
  try {
    // Já registra o fechamento antes do DevTools responder, para um timeout
    // não deixar o Chrome do perfil do DETRAN aberto.
    fecharChrome = async () => {
      matarChromeDoPerfil();
    };
    let wsUrl: string;
    if (await chromeVivo()) {
      wsUrl = await esperarDevtools();
    } else {
      const chrome = acharChrome();
      const child = spawn(
        chrome,
        [
          `--remote-debugging-port=${PORT}`,
          "--remote-allow-origins=*",
          `--user-data-dir=${USER_DATA_DIR}`,
          "--no-first-run",
          "--no-default-browser-check",
          "--disable-popup-blocking",
          PORTAL,
        ],
        { detached: true, stdio: "ignore" },
      );
      child.unref();
      wsUrl = await esperarDevtools();
    }

    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    let wsFechado = false;
    ws.on("error", (e) => console.error(`[ws] erro: ${(e as Error)?.message ?? e}`));
    ws.on("close", () => {
      wsFechado = true;
    });
    const cdp = new Cdp(ws);

    let navegadorFechado = false;
    async function fecharNavegador(): Promise<void> {
      if (navegadorFechado) return;
      navegadorFechado = true;
      try {
        await cdp.send("Browser.close", {}, undefined, 5000);
      } catch {
        /* best-effort */
      }
      try {
        ws.close();
      } catch {
        /* já fechado */
      }
      // Browser.close às vezes não derruba o Chrome detached. Mata o perfil do DETRAN.
      matarChromeDoPerfil();
    }
    fecharChrome = fecharNavegador;

  const cred: Cred = {};
  // Sitekey eventualmente capturado da rede (fallback; o default é a constante).
  let sitekeyNet: string | null = null;
  const sessions = new Map<string, { type: string; url: string; targetId: string }>();

  cdp.onEvent((m) => {
    if (m.method === "Target.attachedToTarget") {
      const sid = m.params?.sessionId as string;
      const info = m.params?.targetInfo ?? {};
      sessions.set(sid, {
        type: info.type ?? "",
        url: info.url ?? "",
        targetId: info.targetId ?? "",
      });
      // O alvo nasce PAUSADO (waitForDebuggerOnStart). Configuramos tudo —
      // crucialmente Debugger.setSkipAllPauses — ANTES de liberar, para que o
      // trap anti-debug (`debugger;` da Cloudflare/gov.br) nunca congele a aba.
      void (async () => {
        try {
          await cdp.send("Network.enable", {}, sid);
          await cdp.send("Page.enable", {}, sid);
          await cdp.send("Runtime.enable", {}, sid);
          await cdp.send("Debugger.enable", {}, sid);
          await cdp.send("Debugger.setSkipAllPauses", { skip: true }, sid);
          await cdp.send(
            "Page.addScriptToEvaluateOnNewDocument",
            { source: DETRAN_BROWSER_HOOK },
            sid,
          );
        } catch {
          /* segue mesmo se algum enable falhar */
        } finally {
          // Libera o alvo para começar a executar (sai do estado pausado).
          cdp.send("Runtime.runIfWaitingForDebugger", {}, sid).catch(() => {});
        }
      })();
    } else if (m.method === "Debugger.paused") {
      // Rede de segurança: se algo pausou mesmo assim, retoma na hora.
      const psid = m.sessionId as string | undefined;
      if (psid) cdp.send("Debugger.resume", {}, psid).catch(() => {});
    } else if (m.method === "Target.targetInfoChanged") {
      const info = m.params?.targetInfo;
      if (info?.targetId) {
        for (const s of sessions.values()) {
          if (s.targetId === info.targetId) s.url = info.url ?? s.url;
        }
      }
    } else if (m.method === "Target.detachedFromTarget") {
      const sid = m.params?.sessionId as string | undefined;
      if (sid) sessions.delete(sid);
    } else if (m.method === "Network.requestWillBeSent") {
      const req = m.params?.request;
      const url: string = req?.url ?? "";
      // Sitekey do Turnstile aparece na URL do iframe da Cloudflare (0x...).
      if (!sitekeyNet && url.includes("challenges.cloudflare.com")) {
        const mm = url.match(/0x[0-9A-Za-z_-]{15,}/);
        if (mm) {
          // Apenas FALLBACK/diagnóstico — NÃO cacheamos: pode ser o sitekey do
          // desafio gerenciado da home, não o do widget de consulta. O bom vem
          // do hook (turnstile.render do portal) e é esse que cacheamos.
          sitekeyNet = mm[0];
          console.log(`  • sitekey visto na rede (fallback): ${sitekeyNet.slice(0, 10)}…`);
        }
      }
      if (!url.includes(API_HOST)) return;
      const h = (req?.headers ?? {}) as Record<string, string>;
      const auth = lerHeader(h, "authorization");
      if (auth && /^Bearer\s/i.test(auth)) {
        cred.auth = auth;
        const emp = lerHeader(h, "x-empresa");
        const ver = lerHeader(h, "x-app-version");
        if (emp) cred.empresa = emp;
        if (ver) cred.appVersion = ver;
      }
    }
  });

  await cdp.send("Target.setAutoAttach", {
    autoAttach: true,
    waitForDebuggerOnStart: true,
    flatten: true,
  });

  function sessaoPortal(): string | undefined {
    // Aba ativa durante o portal OU durante o login gov.br/acesso.gov.br.
    for (const [sid, s] of sessions) {
      if (s.type === "page" && /(detran\.sc\.gov\.br|acesso\.gov\.br)/.test(s.url)) {
        return sid;
      }
    }
    for (const [sid, s] of sessions) if (s.type === "page") return sid;
    return undefined;
  }

  function pageSessions(): string[] {
    const out: string[] = [];
    for (const [sid, s] of sessions) if (s.type === "page") out.push(sid);
    return out;
  }

  async function hostDe(sid: string): Promise<string> {
    try {
      return (await cdp.evaluate<string>("location.host", sid)) || "";
    } catch {
      return "";
    }
  }

  if (autoLogin) {
    console.log("Chrome aberto. Login AUTOMÁTICO (experimental) em andamento...");
  } else {
    console.log("Chrome aberto. Na janela: basta fazer o LOGIN gov.br (o certificado A1");
    console.log("é apresentado sozinho pela política). Depois o solver consulta a frota");
    console.log("automaticamente (captcha Turnstile por placa) e fecha o navegador.");
  }
  console.log("Aguardando login (JWT) (timeout 8 min)...\n");

  // 2) Espera credenciais + sitekey, dirigindo o login gov.br quando autoLogin.
  // Itera TODAS as abas (o gov.br pode abrir em outra aba/janela) e loga o host
  // de cada uma para diagnóstico.
  const TIMEOUT_MIN = 8;
  const deadline = Date.now() + TIMEOUT_MIN * 60 * 1000;
  let sid: string | undefined;
  let sitekey: string | null = null;
  let ultimoClique = "";
  let proximoHeartbeat = Date.now() + 30_000;
  const hostsVistos = new Set<string>();
  while (Date.now() < deadline) {
    if (!(await chromeVivo())) {
      throw new Error("Janela do Chrome fechada antes de capturar credenciais. Abortado.");
    }
    if (wsFechado) {
      console.error(
        "[ws] socket de depuração fechado — não consigo mais dirigir o browser. Reinicie o solver.",
      );
      break;
    }

    if (Date.now() >= proximoHeartbeat) {
      proximoHeartbeat = Date.now() + 30_000;
      const restante = Math.max(0, Math.round((deadline - Date.now()) / 1000));
      console.log(
        `  … aguardando login gov.br (login=${cred.auth ? "ok" : "-"}, ${restante}s restantes)`,
      );
    }

    for (const ps of pageSessions()) {
      // reinjeta o hook (caso a SPA tenha navegado/recarregado)
      await cdp.evaluate(DETRAN_BROWSER_HOOK, ps).catch(() => {});

      const host = await hostDe(ps);
      if (host && !hostsVistos.has(host)) {
        hostsVistos.add(host);
        console.log(`  • aba em: ${host}`);
      }

      // Só dirigimos cliques no PORTAL do DETRAN (iniciar gov.br / abrir
      // consulta). NUNCA clicamos na modal do gov.br (acesso.gov.br) — isso a
      // travava; o login lá é conduzido por você (com o cert auto-selecionado).
      const noDetran = /detran\.sc\.gov\.br/.test(host);
      if (autoLogin && noDetran) {
        const padroes = [...LOGIN_PATTERNS, ...CONSULTA_PATTERNS];
        const clicado = await cdp
          .evaluate<string | null>(
            `window.__lanzaClick ? window.__lanzaClick(${JSON.stringify(padroes)}) : null`,
            ps,
          )
          .catch(() => null);
        if (clicado && clicado !== ultimoClique) {
          ultimoClique = clicado;
          console.log(`  → cliquei: "${clicado}" (${host || "?"})`);
        }
      }

      // Basta uma aba do DETRAN (origem correta) — o mint CARREGA o Turnstile
      // sozinho (injeta o api.js) e usa o sitekey + action conhecidos. Não é
      // preciso o utilizador abrir/fazer consulta manual.
      if (noDetran) {
        const env = process.env.DETRAN_SC_TURNSTILE_SITEKEY?.trim();
        sitekey = env || sitekeyNet || DETRAN_SC_SITEKEY;
        sid = ps;
      }

      // Fallback: storage só se ainda não temos JWT da rede (rede é autoritativa).
      if (!cred.auth) {
        const tok = await cdp
          .evaluate<string | null>(
            "window.__lanzaScanToken ? window.__lanzaScanToken() : null",
            ps,
          )
          .catch(() => null);
        if (tok && isLikelyJwt(tok)) {
          cred.auth = `Bearer ${tok}`;
          console.log(`  • JWT encontrado no storage (${host || "?"})`);
        }
      }
    }

    if (!sid) sid = sessaoPortal();
    if (!cred.empresa) cred.empresa = process.env.DETRAN_SC_EMPRESA?.trim();
    const loginPronto =
      cred.auth &&
      isLikelyJwt(cred.auth) &&
      !!cred.empresa &&
      (soToken ? !!(sid && sitekey) : true);
    if (loginPronto) break;
    await sleep(2500);
  }

  if (!cred.auth || !isLikelyJwt(cred.auth)) {
    throw new Error(
      "✗ Não capturei um JWT válido (Authorization). Faça o login gov.br no portal, abra a consulta de veículo e tente de novo.",
    );
  }
  if (!cred.empresa) {
    throw new Error(
      "✗ Não capturei X-Empresa. Abra a tela de consulta de veículo no portal (dispara a API) e tente de novo.",
    );
  }
  if (soToken && !sid) {
    throw new Error("✗ Não encontrei a aba do portal DETRAN SC.");
  }
  if (soToken && !sitekey) {
    throw new Error(
      "✗ Não descobri o sitekey do Turnstile. Defina DETRAN_SC_TURNSTILE_SITEKEY ou abra o portal e tente de novo.",
    );
  }
  console.log(
    `✓ Login OK (token ${cred.auth.length}c, empresa=${cred.empresa ?? "?"}) | sitekey=${sitekey?.slice(0, 10) ?? "?"}…\n`,
  );

  persistDetranScAuth(cred);

  // Modo "só token": mina um captcha antes de fechar (uso único).
  if (soToken) {
    const token = await cdp.evaluate<string>(
      `window.__lanzaMint(${JSON.stringify(sitekey)}, ${JSON.stringify(DETRAN_SC_ACTION)})`,
      sid!,
      45_000,
    );
    console.log(`TOKEN_OK len=${token.length}`);
    console.log('Use: npx tsx src/run.ts sync-infracoes --captcha "<TOKEN>" --placa <PLACA>');
    console.log("(token de uso único e validade curta — gere e use imediatamente)");
    const f = path.join(os.tmpdir(), "detran_turnstile_token.txt");
    fs.writeFileSync(f, token, "utf8");
    console.log(`Token salvo em: ${f}`);
    return;
  }

  const resolvedSitekey =
    process.env.DETRAN_SC_TURNSTILE_SITEKEY?.trim() || sitekey || sitekeyNet || DETRAN_SC_SITEKEY;
  if (!sid) sid = sessaoPortal();
  if (!sid) {
    throw new Error("✗ Não encontrei aba do portal DETRAN SC para minerar captcha.");
  }

  console.log("Consultando frota (captcha Turnstile fresco por placa)…\n");

  // 3) Loop da frota — browser aberto; um token Turnstile por consulta.
  const { origem, veiculos, cadastro } = frotaConsulta!;
  console.log(
    `Frota SC ativa (${origem === "api" ? "API Lanza" : "planilha de contratos"}): ${veiculos.length} veículo(s)${placaFiltro ? ` (filtro ${placaFiltro})` : ""}${dryRun ? " | DRY-RUN" : ""}\n`,
  );

  let ok = 0;
  let falhas = 0;
  const consultas: ConsultaInfracao[] = [];
  const planilha = dryRun || soPdfs ? null : new PlanilhaMultasExcel();
  if (planilha) {
    planilha.definirCadastro(cadastro);
    console.log(`Excel (cópia extra): ${planilha.caminho}\n`);
  }
  for (let i = 0; i < veiculos.length; i++) {
    const v = veiculos[i]!;
    // O portal DETRAN aceita o RENAVAM sem zeros à esquerda (ex.: 480715769, não 00480715769).
    const renavam = String(v.renavam).replace(/\D/g, "").replace(/^0+/, "");
    const placaApi = compactPlaca(v.placa);
    try {
      const portalSid = sessaoPortal();
      const activeSid: string | undefined = portalSid ?? sid;
      if (!activeSid) throw new Error("aba do portal DETRAN SC não encontrada");
      sid = activeSid;
      await cdp.evaluate(DETRAN_BROWSER_HOOK, activeSid).catch(() => {});

      const browserRes = await cdp.evaluate<{
        status: string;
        payload?: unknown;
        ticket?: string;
        message?: string;
      }>(
        `(async () => {
          const captcha = await window.__lanzaMint(${JSON.stringify(resolvedSitekey)}, ${JSON.stringify(DETRAN_SC_ACTION)});
          return await window.__lanzaConsulta({
            placa: ${JSON.stringify(placaApi)},
            renavam: ${JSON.stringify(renavam)},
            captcha,
            auth: ${JSON.stringify(cred.auth)},
            empresa: ${JSON.stringify(cred.empresa ?? "")},
            appVersion: ${JSON.stringify(cred.appVersion ?? "")},
          });
        })()`,
        activeSid,
        90_000,
      );

      if (browserRes?.status !== "ok" || !browserRes.payload) {
        throw new Error(browserRes?.message ?? "consulta no browser falhou");
      }
      const payload = browserRes.payload;
      consultas.push({ placa: v.placa, payload });

      if (DEBUG) console.error(`[debug] ${v.placa} →`, JSON.stringify(payload).slice(0, 300));

      // Dry-run não salva o payload em disco.
      if (!dryRun && !soPdfs) {
        fs.writeFileSync(
          path.join(OUT_DIR, `${placaApi}.json`),
          JSON.stringify(payload, null, 2),
          "utf8",
        );
      }

      if (DEBUG && !browserRes.ticket) {
        console.error(`[debug] ${v.placa}: consulta sem ticket — ait-pdf indisponível`);
      }

      if (planilha) {
        const ex = await planilha.aplicarPlaca(v.placa, payload);
        console.log(`    excel novas:${ex.novas} atu:${ex.atualizadas}`);
      }

      // Dry-run não baixa nem salva PDFs.
      let pdfs = 0;
      if (dryRun) {
        console.log(`    PDFs: pulado (dry-run)`);
      } else {
        try {
          const pdfRes = await baixarPdfsNoChrome(cdp, activeSid, v.placa, payload, cred);
          pdfs = pdfRes.salvos;
          console.log(`    PDFs: ${pdfRes.salvos} salvo(s), ${pdfRes.falhas} falha(s)`);
          for (const a of pdfRes.avisos.filter((x) => /falha|não é PDF|HTTP|erro|timeout|abort/i.test(x))) {
            console.log(`    pdf: ${a}`);
          }
        } catch (e) {
          console.log(`    PDFs: ${e instanceof Error ? e.message : String(e)}`);
        }
      }

      if (dryRun) {
        console.log(`✓ ${v.placa} | DRY-RUN, nada gravado (banco, planilha, PDFs ou JSON)`);
      } else if (soPdfs) {
        console.log(`✓ ${v.placa} | só PDFs (sem API, planilha ou JSON) | salvos: ${pdfs}`);
      } else {
        await gravarPlacaViaApi(v.placa, payload, browserRes.ticket);
        console.log(`✓ ${v.placa} | gravado pela API | PDFs locais: ${pdfs}`);
      }
      ok++;
    } catch (e) {
      falhas++;
      console.log(`✗ ${v.placa} | erro: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (i < veiculos.length - 1) await sleep(1500);
  }

  if (planilha) {
    const salvo = await planilha.salvar();
    if (salvo) console.log(`Excel atualizado: ${salvo}`);
    else console.log("Excel: nenhuma linha nova ou alterada.");
  }

  if (!soPdfs && !soToken && consultas.length) {
    const { resumo, detalhes } = montarMensagensInfracoes(consultas, new Date(), cadastro);
    console.log("\n----- mensagem resumo -----\n");
    console.log(resumo);
    console.log("\n----- mensagem detalhes -----\n");
    console.log(detalhes);
    console.log("");
  }

  console.log(`\nConcluído: ${ok} OK, ${falhas} falha(s).${dryRun ? " DRY-RUN: planilha e API não gravadas." : ` Payloads em ${OUT_DIR}`}`);
  } finally {
    process.off("SIGINT", aoInterromper);
    process.off("SIGTERM", aoInterromper);
    if (fecharChrome) {
      await fecharChrome();
      fecharChrome = null;
      console.log("Navegador do DETRAN fechado.");
    }
  }
}

// Não deixar o processo morrer em silêncio por um erro assíncrono solto
// (ex.: evento do ws). Logamos e seguimos vivos; o laço cuida do fluxo.
process.on("unhandledRejection", (e) => {
  console.error("[unhandledRejection]", e instanceof Error ? e.message : e);
});
process.on("uncaughtException", (e) => {
  console.error("[uncaughtException]", e instanceof Error ? e.message : e);
  matarChromeDoPerfil();
});

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
