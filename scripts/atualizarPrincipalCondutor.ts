/**
 * Atualiza a planilha de principal condutor com o que está no SENATRAN.
 *
 * A Carteira Digital de Trânsito e o portal SENATRAN mostram o mesmo cadastro.
 * A consulta usa o portal, na conta gov.br do possuidor (Ana, Regiane, Maicon,
 * Felipe, …). Cada login só enxerga os veículos daquela conta. No início de
 * cada conta, e de novo ao terminar, o script mata a sessão e o cookie
 * CERTIFICADO do SENATRAN para o próximo gov.br não cair em "Sessão Expirada".
 *
 * O texto gravado é o principal indicado no período do contrato, não o
 * condutor vigente hoje. Não envia indicação nova.
 *
 * Uso, a partir de lanza-locacoes-services:
 *   npx tsx scripts/atualizarPrincipalCondutor.ts [--placa PLACA] [--dry-run]
 *   npx tsx scripts/atualizarPrincipalCondutor.ts --planilha "G:\My Drive\Lanza Locações\Principal condutor.xlsx"
 *   npx tsx scripts/atualizarPrincipalCondutor.ts --de-cache
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import ExcelJS from "exceljs";
import WebSocket from "ws";

import { apiRequest } from "./lib/apiLanza.js";
import { compactPlaca } from "../src/lib/placa.js";

import {
  parseTituloVeiculo,
  textoPrincipalNoPeriodo,
  type ConsultaPc,
  type IndicacaoPc,
  type SolicitacaoPc,
} from "../src/lib/principalCondutorPeriodo.js";

const PORT = 9333;
// Conta 1 entra sozinha com o certificado A1. As demais são sempre manuais.
// Use --manual para pedir o login manual também na conta 1.
const CERT_MODO = !process.argv.includes("--manual");
const PORTAL = "https://portalservicos.senatran.serpro.gov.br/";
// #/login é a rota que dispara o gov.br depois de apagar o cookie CERTIFICADO.
// #/home não mostra a tela de login.
const LOGIN = "https://portalservicos.senatran.serpro.gov.br/#/login";
const LOGOUT_SSO =
  "https://sso.acesso.gov.br/logout?post_logout_redirect_uri=https://portalservicos.senatran.serpro.gov.br/";
const USER_DATA_DIR = path.join(os.tmpdir(), "lanza_chrome_senatran");
const CACHE = path.resolve("relatorios/_tmp/principal-condutor-senatran.json");
const PLANILHA_REPO = path.resolve("relatorios/Principal condutor.xlsx");
const PLANILHA_DRIVE = "G:\\My Drive\\Lanza Locações\\Principal condutor.xlsx";

const CHROME_CANDS = [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  path.join(os.homedir(), "AppData/Local/Google/Chrome/Application/chrome.exe"),
];

type Linha = {
  sheet: string;
  row: number;
  placa: string;
  renavam: string;
  marca: string;
  cliente: string;
  inicio: string;
  termino: string | null;
  indicado: string;
  aceito: string;
};

type Atualizacao = {
  sheet: string;
  row: number;
  placa: string;
  marca: string;
  cliente: string;
  indicado: string;
  aceito: string;
  indicadoAntes: string;
  aceitoAntes: string;
};

type RespostaVeiculo = {
  placa: string;
  status: number;
  ok: boolean;
  consulta?: ConsultaPc;
};

class Cdp {
  private id = 1;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

  constructor(private ws: WebSocket) {
    ws.on("error", () => {});
    ws.on("message", (data: WebSocket.RawData) => {
      let m: { id?: number; result?: unknown; error?: { message?: string } };
      try {
        m = JSON.parse(data.toString()) as typeof m;
      } catch {
        return;
      }
      if (typeof m.id === "number" && this.pending.has(m.id)) {
        const p = this.pending.get(m.id)!;
        this.pending.delete(m.id);
        if (m.error) p.reject(new Error(m.error.message ?? "CDP error"));
        else p.resolve(m.result);
      }
    });
  }

  send(method: string, params: Record<string, unknown> = {}, timeoutMs = 20000): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const id = this.id++;
      const timer = setTimeout(() => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        reject(new Error(`CDP timeout: ${method}`));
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
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate<T>(expression: string, timeoutMs = 20000): Promise<T> {
    const r = (await this.send(
      "Runtime.evaluate",
      { expression, awaitPromise: true, returnByValue: true },
      timeoutMs,
    )) as {
      exceptionDetails?: { text?: string; exception?: { description?: string } };
      result?: { value?: T };
    };
    if (r.exceptionDetails) {
      throw new Error(
        r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? "erro JS",
      );
    }
    return r.result?.value as T;
  }

  close(): void {
    this.ws.close();
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function acharChrome(): string {
  for (const c of CHROME_CANDS) if (fs.existsSync(c)) return c;
  return "chrome";
}

function textoCelula(valor: unknown): string {
  if (valor == null) return "";
  if (valor instanceof Date) {
    const p = (n: number) => String(n).padStart(2, "0");
    return `${p(valor.getDate())}/${p(valor.getMonth() + 1)}/${valor.getFullYear()}`;
  }
  if (typeof valor === "object") {
    const o = valor as { richText?: { text?: string }[]; text?: unknown; result?: unknown };
    if (Array.isArray(o.richText)) return o.richText.map((t) => t.text ?? "").join("").trim();
    if (typeof o.text === "string") return o.text.trim();
    if ("result" in o) return textoCelula(o.result);
  }
  return String(valor).trim();
}

async function lerLinhas(arquivo: string): Promise<Linha[]> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(arquivo);
  const linhas: Linha[] = [];
  for (const ws of wb.worksheets) {
    let veiculo: { placa: string; renavam: string; marca: string } | null = null;
    ws.eachRow({ includeEmpty: false }, (row) => {
      const a = textoCelula(row.getCell(1).value);
      const titulo = parseTituloVeiculo(a);
      if (titulo) {
        veiculo = titulo;
        return;
      }
      if (!veiculo || /^cliente$/i.test(a) || !a) return;
      const inicio = textoCelula(row.getCell(2).value);
      if (!/^\d{2}\/\d{2}\/\d{4}$/.test(inicio)) return;
      const termino = textoCelula(row.getCell(3).value);
      linhas.push({
        sheet: ws.name,
        row: row.number,
        placa: veiculo.placa,
        renavam: veiculo.renavam,
        marca: veiculo.marca,
        cliente: a,
        inicio,
        termino: termino || null,
        indicado: textoCelula(row.getCell(5).value),
        aceito: textoCelula(row.getCell(6).value),
      });
    });
  }
  return linhas;
}

// Padrão: a planilha do Drive, que é a usada pelo time. Cópia do repo só se o Drive estiver desligado.
function planosDeGravacao(arg: string | undefined): string[] {
  if (arg) return [path.resolve(arg)];
  if (fs.existsSync(PLANILHA_DRIVE)) return [PLANILHA_DRIVE];
  return [PLANILHA_REPO];
}

async function devtoolsUp(): Promise<boolean> {
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/json/version`);
    return r.ok;
  } catch {
    return false;
  }
}

async function esperarDevtools(): Promise<void> {
  for (let i = 0; i < 60; i++) {
    if (await devtoolsUp()) return;
    await sleep(500);
  }
  throw new Error("O Chrome não abriu a porta de depuração.");
}

type Aba = { id: string; url: string; webSocketDebuggerUrl?: string; type: string };

async function listarAbas(): Promise<Aba[]> {
  const r = await fetch(`http://127.0.0.1:${PORT}/json/list`);
  const tabs = (await r.json()) as Aba[];
  return tabs.filter((t) => t.type === "page" && t.webSocketDebuggerUrl);
}

async function garantirChrome(): Promise<void> {
  if (await devtoolsUp()) return;
  const child = spawn(
    acharChrome(),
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
  await esperarDevtools();
}

async function garantirAba(): Promise<Aba | null> {
  const abas = await listarAbas();
  const achou = abas.find((t) => t.url.includes("portalservicos.senatran.serpro.gov.br"));
  if (achou) return achou;
  const url = `http://127.0.0.1:${PORT}/json/new?${PORTAL}`;
  let r = await fetch(url, { method: "PUT" });
  if (!r.ok) r = await fetch(url);
  if (!r.ok) return null;
  await sleep(800);
  const deNovo = await listarAbas();
  return deNovo.find((t) => t.url.includes("portalservicos.senatran.serpro.gov.br")) ?? null;
}

function conectar(aba: Aba): Promise<Cdp> {
  const ws = new WebSocket(aba.webSocketDebuggerUrl!);
  return new Promise((resolve, reject) => {
    ws.once("open", () => resolve(new Cdp(ws)));
    ws.once("error", reject);
  });
}

function expressaoConsulta(pares: [string, string][]): string {
  const lista = JSON.stringify(pares);
  return `(async () => {
    const pares = ${lista};
    function resumo(data) {
      const inds = (data.indicacoesPrincipalCondutor || []).map((i) => ({
        nome: (i.condutor && i.condutor.nome) || null,
        estado: i.descricaoEstado || i.estado || null,
        motivo: i.descricaoMotivoExclusao || null,
        ativacao: i.dataHoraAtivacao || null,
        exclusao: i.dataHoraExclusao || null,
      }));
      const sols = (data.solicitacoesIndicacaoPrincipalCondutor || []).map((s) => ({
        nome: (s.principalCondutor && s.principalCondutor.nome) || null,
        situacao: s.descricaoSituacao || null,
        ocorreu: s.ocorreuEm || null,
        autorizado: s.autorizadoEm || null,
        prazo: s.prazoMaximo || null,
        cancelado: s.dataHoraCancelamento || s.canceladoEm || s.dataCancelamento || null,
      }));
      return { inds, sols };
    }
    const out = [];
    for (const [placa, renavam] of pares) {
      try {
        const res = await fetch(
          "/portalservicos-ws/principalCondutor/placa/" + placa + "/renavam/" + renavam,
          { credentials: "include", headers: { Accept: "application/json" } },
        );
        const text = await res.text();
        let data = null;
        try { data = JSON.parse(text); } catch { data = null; }
        const valido = data && typeof data === "object" && (
          Array.isArray(data.indicacoesPrincipalCondutor) ||
          Array.isArray(data.solicitacoesIndicacaoPrincipalCondutor)
        );
        out.push(valido && res.ok
          ? { placa, status: res.status, ok: true, consulta: resumo(data) }
          : { placa, status: res.status, ok: false });
      } catch {
        out.push({ placa, status: 0, ok: false });
      }
      await new Promise((r) => setTimeout(r, 350));
    }
    return out;
  })()`;
}

const LIMPAR_PAGINA = `(() => {
  const host = location.hostname;
  const nomes = ["CERTIFICADO", "SESSION-ID", "SESSIONID"];
  const dominios = ["", host, "." + host];
  for (const nome of nomes) {
    for (const d of dominios) {
      document.cookie = nome + "=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/" + (d ? "; domain=" + d : "");
    }
  }
  try { localStorage.removeItem("LOGOUT"); } catch (e) {}
  try { sessionStorage.clear(); } catch (e) {}
  const nomesCookie = document.cookie.split(";").map((s) => s.trim().split("=")[0]);
  const texto = (document.body && document.body.innerText) || "";
  return {
    certificado: nomesCookie.indexOf("CERTIFICADO") >= 0,
    expirada: texto.indexOf("Sessão Expirada") >= 0 || texto.indexOf("Sessao Expirada") >= 0,
  };
})()`;

// Apaga, pela própria aba, todos os cookies do SENATRAN e do gov.br, inclusive
// os httpOnly (Govbrid, GovbrUid_…) que document.cookie não enxerga.
async function limparCookiesNaAba(aba: Aba | null): Promise<void> {
  if (!aba?.webSocketDebuggerUrl) return;
  let cdp: Cdp | null = null;
  try {
    cdp = await conectar(aba);
    const got = (await cdp.send("Network.getCookies", {
      urls: [PORTAL, "https://sso.acesso.gov.br/"],
    })) as { cookies?: { name: string; domain: string; path?: string }[] };
    for (const c of got.cookies ?? []) {
      await cdp.send("Network.deleteCookies", {
        name: c.name,
        domain: c.domain,
        path: c.path || "/",
      });
    }
  } catch {
    /* a página ainda apaga o que sobrar em LIMPAR_PAGINA */
  } finally {
    cdp?.close();
  }
}

// Clica em "Entrar com gov.br" (cabeçalho). Sem esse clique a tela de login
// fica vazia, e é esse clique que leva ao login do gov.br.
const CLICAR_ENTRAR = `(() => {
  const els = [...document.querySelectorAll("a,button,span,div")].filter((e) => {
    const t = (e.innerText || e.textContent || "").trim();
    return /^Entrar com/i.test(t) && t.length < 40 && e.offsetParent !== null;
  });
  const el = els[els.length - 1];
  if (!el) return false;
  el.click();
  return true;
})()`;

async function clicarEntrarGovbr(aba: Aba | null): Promise<boolean> {
  if (!aba?.webSocketDebuggerUrl) return false;
  let cdp: Cdp | null = null;
  try {
    cdp = await conectar(aba);
    return Boolean(await cdp.evaluate<boolean>(CLICAR_ENTRAR, 8000));
  } catch {
    return false;
  } finally {
    cdp?.close();
  }
}

async function abaPortal(): Promise<Aba | null> {
  const abas = await listarAbas();
  return (
    abas.find((t) => t.url.includes("portalservicos.senatran.serpro.gov.br")) ??
    abas.find((t) => t.url.includes("acesso.gov.br")) ??
    abas[0] ??
    null
  );
}

async function abaSenatran(): Promise<Aba | null> {
  const abas = await listarAbas();
  return abas.find((t) => t.url.includes("portalservicos.senatran.serpro.gov.br")) ?? null;
}

async function esperarUrl(trecho: string, ms: number): Promise<Aba | null> {
  const fim = Date.now() + ms;
  while (Date.now() < fim) {
    const achou = (await listarAbas()).find((t) => t.url.includes(trecho));
    if (achou) return achou;
    await sleep(400);
  }
  return null;
}

async function navegar(aba: Aba, url: string): Promise<void> {
  if (!aba.webSocketDebuggerUrl) return;
  let cdp: Cdp | null = null;
  try {
    cdp = await conectar(aba);
    await cdp.send("Page.navigate", { url }, 15000);
  } catch {
    /* navegar derruba o contexto da página */
  } finally {
    cdp?.close();
  }
}

async function limparNaPagina(aba: Aba): Promise<{ certificado: boolean; expirada: boolean } | null> {
  if (!aba.webSocketDebuggerUrl) return null;
  let cdp: Cdp | null = null;
  try {
    cdp = await conectar(aba);
    return await cdp.evaluate(LIMPAR_PAGINA, 8000);
  } catch {
    return null;
  } finally {
    cdp?.close();
  }
}

async function sessaoAindaAtiva(par: [string, string]): Promise<boolean> {
  const aba = await abaSenatran();
  if (!aba?.webSocketDebuggerUrl) return false;
  let cdp: Cdp | null = null;
  try {
    cdp = await conectar(aba);
    const sonda = await cdp.evaluate<RespostaVeiculo[]>(expressaoConsulta([par]), 20000);
    return Boolean(sonda[0]?.ok);
  } catch {
    return false;
  } finally {
    cdp?.close();
  }
}

/**
 * Mata a sessão gov.br deste Chrome e o cookie CERTIFICADO do SENATRAN.
 * Sem isso o portal mostra "Sessão Expirada" e não deixa entrar com outra conta.
 * Roda no início de cada conta e de novo no fim.
 */
async function encerrarSessaoSenatran(par?: [string, string]): Promise<void> {
  await garantirChrome();
  let aba = (await abaPortal()) ?? (await garantirAba());
  if (!aba) return;
  console.log("Encerrando a sessão do SENATRAN…");

  // 1. Sair no SSO do gov.br (derruba a sessão da conta anterior).
  await navegar(aba, LOGOUT_SSO);
  await sleep(1500);
  await esperarUrl("portalservicos.senatran.serpro.gov.br", 8000);

  // 2. Apagar cookies da aba + limpar LOGOUT/sessionStorage da página.
  aba = (await abaSenatran()) ?? aba;
  await limparCookiesNaAba(aba);
  await limparNaPagina(aba);

  // 3. Recarregar a raiz do portal do zero. Mudar só o #/login não recarrega
  //    o app, e a mensagem "Sessão Expirada" da execução anterior fica na tela.
  await navegar(aba, PORTAL);
  await sleep(4000);
  aba = (await abaSenatran()) ?? aba;
  await limparCookiesNaAba(aba);

  // 4. Ir para #/login e clicar em "Entrar com gov.br".
  await navegar(aba, LOGIN);
  await sleep(3000);
  aba = (await abaSenatran()) ?? aba;
  let estado = await limparNaPagina(aba);
  if (estado?.certificado || estado?.expirada) {
    await limparCookiesNaAba(aba);
    await navegar(aba, PORTAL);
    await sleep(4000);
    aba = (await abaSenatran()) ?? aba;
    await navegar(aba, LOGIN);
    await sleep(3000);
    aba = (await abaSenatran()) ?? aba;
    estado = await limparNaPagina(aba);
  }
  const clicou = await clicarEntrarGovbr(aba);
  await sleep(2500);

  if (estado?.expirada) {
    throw new Error("O SENATRAN ainda mostra 'Sessão Expirada'. Feche o Chrome desta sessão e rode de novo.");
  }
  if (par && (await sessaoAindaAtiva(par))) {
    throw new Error("A sessão do SENATRAN continuou ativa depois de apagar os cookies.");
  }
  console.log(
    clicou
      ? "Sessão e cookies apagados. Tela de login aberta: entre com a outra conta."
      : "Sessão e cookies apagados. Clique em 'Entrar com gov.br' na janela do Chrome.",
  );
}

// Clica na opção de certificado digital da tela de login do gov.br (SSO).
// Clica na opção "Seu certificado digital" do modal do gov.br (o certificado A1 salvo no Chrome).
// Pega o elemento mais interno com esse texto, para não clicar em outra opção de certificado.
const CLICAR_CERTIFICADO = `(() => {
  const alvo = "seu certificado digital";
  const candidatos = [...document.querySelectorAll("a,button,span,div,label,li,p,h3,h4")].filter((e) => {
    const t = (e.innerText || e.textContent || "").replace(/\\s+/g, " ").trim().toLowerCase();
    return e.offsetParent !== null && t.indexOf(alvo) === 0 && t.length < 120;
  });
  const folhas = candidatos.filter((e) => !candidatos.some((o) => o !== e && e.contains(o)));
  const el = folhas[0] || candidatos[0];
  if (!el) return false;
  (el.closest("a,button,[role=button]") || el).click();
  return true;
})()`;

async function clicarCertificado(aba: Aba): Promise<boolean> {
  if (!aba.webSocketDebuggerUrl) return false;
  let cdp: Cdp | null = null;
  try {
    cdp = await conectar(aba);
    return Boolean(await cdp.evaluate<boolean>(CLICAR_CERTIFICADO, 8000));
  } catch {
    return false;
  } finally {
    cdp?.close();
  }
}

/** Configura o Chrome para apresentar o A1 sozinho no gov.br (setup idempotente). */
function prepararCertificado(): void {
  const ps1 = path.resolve("scripts/detranCertSetup.ps1");
  if (process.platform !== "win32" || !fs.existsSync(ps1)) {
    console.log("Certificado A1: setup indisponível neste sistema. Vou pedir o clique manual.");
    return;
  }
  const r = spawnSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", ps1], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const linhas = (r.stdout ?? "").split(/\r?\n/).filter((l) => /CERT_|POLICY_|SETUP_OK|PFX_/.test(l));
  for (const l of linhas) console.log(`  ${l}`);
}

async function consultarSenatran(
  pares: [string, string][],
  usarCert = false,
): Promise<RespostaVeiculo[]> {
  const limite = Date.now() + 8 * 60 * 1000;
  let avisou = false;
  let ultimoClique = 0;
  while (Date.now() < limite) {
    if (usarCert && Date.now() - ultimoClique > 5000) {
      const sso = (await listarAbas()).find((t) => t.url.includes("sso.acesso.gov.br"));
      if (sso) {
        ultimoClique = Date.now();
        if (await clicarCertificado(sso)) console.log("Certificado A1 apresentado no gov.br.");
      }
    }
    const aba = await abaSenatran();
    if (!aba?.webSocketDebuggerUrl) {
      if (!avisou) {
        console.log("Aguardando o login no gov.br…");
        avisou = true;
      }
      await sleep(2000);
      continue;
    }
    let cdp: Cdp | null = null;
    try {
      cdp = await conectar(aba);
      // Só conta como logado quando alguma placa responde OK. 403/404 significa
      // "esta conta não é possuidora", não "sessão ativa".
      const respostas = await cdp.evaluate<RespostaVeiculo[]>(expressaoConsulta(pares), 180000);
      cdp.close();
      cdp = null;
      if (respostas.some((r) => r.ok)) {
        console.log("Sessão encontrada. Veículos desta conta lidos.");
        return respostas;
      }
      if (!avisou) {
        console.log("Aguardando o login no gov.br…");
        avisou = true;
      }
      await sleep(3000);
    } catch {
      cdp?.close();
      await sleep(2000);
    }
  }
  throw new Error("Login no SENATRAN não concluído em 8 minutos.");
}

async function consultarContas(
  pares: [string, string][],
  aoFecharConta?: (porPlaca: Map<string, ConsultaPc>) => void,
): Promise<{ porPlaca: Map<string, ConsultaPc>; fora: string[] }> {
  const porPlaca = new Map<string, ConsultaPc>();
  let pendentes = pares.slice();
  let conta = 1;
  while (pendentes.length) {
    console.log(`Conta ${conta}: limpando a sessão antes do login…`);
    await encerrarSessaoSenatran(pendentes[0]);
    const usarCert = CERT_MODO && conta === 1;
    if (usarCert) {
      console.log("Conta 1: login automático com o certificado A1 (gov.br).");
      prepararCertificado();
    } else {
      console.log("Entre com o gov.br desta conta — a mesma da Carteira Digital.");
    }
    let respostas: RespostaVeiculo[];
    try {
      respostas = await consultarSenatran(pares, usarCert);
    } catch (e) {
      console.error(e instanceof Error ? e.message : String(e));
      break;
    }
    // Cada conta é consultada com TODAS as placas: uma placa pode ser de mais de
    // um possuidor (ex.: AVU6740 aparece na Lanza e na Regiane).
    let novos = 0;
    for (const par of pares) {
      const r = respostas.find((x) => x.placa === par[0]);
      if (r?.ok && r.consulta) {
        porPlaca.set(par[0], unirConsultas(porPlaca.get(par[0]), r.consulta));
        novos++;
      }
    }
    gravarCache(porPlaca);
    try {
      aoFecharConta?.(porPlaca);
    } catch (e) {
      console.error(`Gravação parcial falhou: ${e instanceof Error ? e.message : String(e)}`);
    }
    console.log(`Conta ${conta}: ${novos} veículo(s) lido(s) nesta conta.`);
    pendentes = pares.filter(([placa]) => !porPlaca.has(placa));
    if (novos === 0) {
      console.log("Esta conta não tem veículos pendentes.");
      break;
    }
    conta++;
  }
  console.log("Encerrando a sessão do SENATRAN…");
  try {
    await encerrarSessaoSenatran(pendentes[0]);
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
  }
  return { porPlaca, fora: pendentes.map((p) => p[0]) };
}

// Une duas leituras da mesma placa (de contas diferentes), sem repetir registros iguais.
function unirConsultas(a: ConsultaPc | undefined, b: ConsultaPc): ConsultaPc {
  if (!a) return b;
  const unir = <T,>(x: T[], y: T[]): T[] => {
    const vistos = new Set<string>();
    const out: T[] = [];
    for (const item of [...x, ...y]) {
      const k = JSON.stringify(item);
      if (!vistos.has(k)) {
        vistos.add(k);
        out.push(item);
      }
    }
    return out;
  };
  return { inds: unir(a.inds, b.inds), sols: unir(a.sols, b.sols) };
}

// Junta com o cache existente: cada execução lê uma conta e não pode apagar as
// placas lidas nas anteriores. Cada placa guarda a data da sua leitura.
function gravarCache(porPlaca: Map<string, ConsultaPc>): void {
  fs.mkdirSync(path.dirname(CACHE), { recursive: true });
  const agora = new Date().toISOString();
  let veiculos: Record<string, unknown> = {};
  if (fs.existsSync(CACHE)) {
    try {
      const cru = JSON.parse(fs.readFileSync(CACHE, "utf8")) as { veiculos?: Record<string, unknown> };
      veiculos = { ...(cru.veiculos ?? {}) };
    } catch {
      veiculos = {};
    }
  }
  for (const [placa, consulta] of porPlaca) {
    const antes = veiculos[placa] as ConsultaPc | undefined;
    const unido = unirConsultas(
      antes ? { inds: antes.inds ?? [], sols: antes.sols ?? [] } : undefined,
      consulta,
    );
    veiculos[placa] = { ...unido, lidoEm: agora };
  }
  fs.writeFileSync(
    CACHE,
    JSON.stringify({ atualizadoEm: agora, veiculos }, null, 2),
    "utf8",
  );
}

function lerCache(): Map<string, ConsultaPc> {
  const cru = JSON.parse(fs.readFileSync(CACHE, "utf8")) as {
    veiculos?: Record<string, ConsultaPc>;
  };
  const map = new Map<string, ConsultaPc>();
  for (const [placa, consulta] of Object.entries(cru.veiculos ?? {})) {
    map.set(placa, {
      inds: (consulta.inds ?? []) as IndicacaoPc[],
      sols: (consulta.sols ?? []) as SolicitacaoPc[],
    });
  }
  return map;
}

function montarAtualizacoes(linhas: Linha[], porPlaca: Map<string, ConsultaPc>): Atualizacao[] {
  const agora = new Date();
  const out: Atualizacao[] = [];
  for (const linha of linhas) {
    const consulta = porPlaca.get(linha.placa);
    if (!consulta) continue;
    const texto = textoPrincipalNoPeriodo(
      consulta,
      { cliente: linha.cliente, inicio: linha.inicio, termino: linha.termino },
      agora,
    );
    if (texto.indicado === linha.indicado && texto.aceito === linha.aceito) continue;
    out.push({
      sheet: linha.sheet,
      row: linha.row,
      placa: linha.placa,
      marca: linha.marca,
      cliente: linha.cliente,
      indicado: texto.indicado,
      aceito: texto.aceito,
      indicadoAntes: linha.indicado,
      aceitoAntes: linha.aceito,
    });
  }
  return out;
}

const PS1 = `
$ErrorActionPreference = 'Stop'
$updates = Get-Content -LiteralPath $args[0] -Encoding UTF8 -Raw | ConvertFrom-Json
$path = $args[1]
$xl = New-Object -ComObject Excel.Application
$xl.Visible = $false
$xl.DisplayAlerts = $false
$xl.AskToUpdateLinks = $false
$wb = $xl.Workbooks.Open($path, 0, $false)
try {
  foreach ($u in @($updates)) {
    $ws = $wb.Worksheets.Item([string]$u.sheet)
    $ws.Cells.Item([int]$u.row, 5).Value2 = [string]$u.indicado
    $ws.Cells.Item([int]$u.row, 6).Value2 = [string]$u.aceito
  }
  $wb.Save()
} finally {
  $wb.Close($true)
  $xl.Quit()
  [GC]::Collect()
  [GC]::WaitForPendingFinalizers()
}
Write-Output 'OK'
`.trim();

function gravarPlanilha(arquivo: string, atualizacoes: Atualizacao[]): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lanza-pc-"));
  const jsonPath = path.join(dir, "updates.json");
  const ps1Path = path.join(dir, "gravar.ps1");
  const payload = atualizacoes.map((u) => ({
    sheet: u.sheet,
    row: u.row,
    indicado: u.indicado,
    aceito: u.aceito,
  }));
  fs.writeFileSync(jsonPath, `\uFEFF${JSON.stringify(payload)}`, "utf8");
  fs.writeFileSync(ps1Path, `\uFEFF${PS1}`, "utf8");
  const r = spawnSync(
    "powershell",
    ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", ps1Path, jsonPath, arquivo],
    { encoding: "utf8" },
  );
  if (r.status !== 0) {
    const detalhe = (r.stderr || r.stdout || "").trim();
    throw new Error(
      `Não consegui gravar ${arquivo}. Feche o arquivo no Excel e rode de novo.\n${detalhe}`,
    );
  }
}

function imprimir(atualizacoes: Atualizacao[]): void {
  for (const u of atualizacoes) {
    console.log(`${u.sheet} | ${u.placa} - ${u.marca} | ${u.cliente}`);
    console.log(`  Aceito: ${u.aceitoAntes || "—"} -> ${u.aceito}`);
    console.log(`  ${u.indicado}`);
  }
}

function selfTest(): void {
  const agora = new Date(2026, 10, 25, 12, 0, 0);
  const juliano = textoPrincipalNoPeriodo(
    {
      inds: [
        {
          nome: "JULIANO FOIZER SILVEIRA",
          estado: "EXCLUIDA",
          motivo: "A pedido do principal condutor",
          ativacao: "25/10/2026 18:00:00",
          exclusao: "28/10/2026 21:00:00",
        },
      ],
      sols: [
        {
          nome: "JULIANO FOIZER SILVEIRA",
          situacao: "AGUARDANDO AUTORIZAÇÃO",
          ocorreu: "13/11/2026 18:24:00",
          autorizado: null,
          prazo: "13/12/2026 18:24:00",
          cancelado: null,
        },
      ],
    },
    { cliente: "Juliano Foizer Silveira", inicio: "12/10/2026", termino: "12/10/2027" },
    agora,
  );
  if (juliano.aceito !== "Nao") throw new Error(`Juliano aceito: ${juliano.aceito}`);
  if (!juliano.indicado.includes("excluida em 28/10/2026 as 21:00")) {
    throw new Error(juliano.indicado);
  }
  if (!juliano.indicado.includes("a pedido do condutor")) throw new Error(juliano.indicado);
  if (!juliano.indicado.includes("Indicado novamente em 13/11/2026 as 18:24")) {
    throw new Error(juliano.indicado);
  }
  if (!juliano.indicado.includes("Aguardando autorizacao ate 13/12/2026 as 18:24")) {
    throw new Error(juliano.indicado);
  }

  const karine = textoPrincipalNoPeriodo(
    {
      inds: [
        {
          nome: "KARINE DE OLIVEIRA ROLIM",
          estado: "ATIVA",
          motivo: null,
          ativacao: "27/10/2026 09:17:43",
          exclusao: null,
        },
      ],
      sols: [
        {
          nome: "KARINE DE OLIVEIRA ROLIM",
          situacao: "AUTORIZADA",
          ocorreu: "13/10/2026 13:05:51",
          autorizado: "27/10/2026 09:17:44",
          prazo: "12/11/2026 13:05:51",
          cancelado: null,
        },
      ],
    },
    {
      cliente: "KARINE DE OLIVEIRA RODRIGUES",
      inicio: "14/09/2026",
      termino: "13/12/2026",
    },
    agora,
  );
  if (karine.aceito !== "Sim, ativo") throw new Error(karine.aceito);
  if (!karine.indicado.includes("Karine de Oliveira Rolim aceito em 27/10/2026 as 09:17")) {
    throw new Error(karine.indicado);
  }
  if (!karine.indicado.includes("Segue ativo.")) throw new Error(karine.indicado);
  if (karine.indicado.includes("13/10/2026")) throw new Error(karine.indicado);

  const vazio = textoPrincipalNoPeriodo(
    {
      inds: [
        {
          nome: "ALGUEM",
          estado: "EXCLUIDA",
          motivo: null,
          ativacao: "01/01/2026 10:00:00",
          exclusao: "02/01/2026 10:00:00",
        },
      ],
      sols: [],
    },
    { cliente: "Cliente", inicio: "01/10/2026", termino: "01/11/2026" },
    agora,
  );
  if (vazio.indicado !== "Nao indicado neste periodo" || vazio.aceito !== "Nao") {
    throw new Error(JSON.stringify(vazio));
  }

  const titulo = parseTituloVeiculo("FHG0B73 - 00501855688 - FORD/FIESTA SEDAN 1.6 GNV");
  if (!titulo || titulo.placa !== "FHG0B73" || titulo.renavam !== "00501855688") {
    throw new Error(JSON.stringify(titulo));
  }
  console.log("self-test ok");
}

// Resumo para WhatsApp (flag --resumo). Conteúdo curado à mão: edite aqui e rode de novo.
// Parceiro = aba da planilha, ou o que foi corrigido na conversa.
const RESUMO_LEGENDA = "Legenda: ✅ aceito | ⚠️ pendente | 🚫 não aceito | ⛔ não indicado";
const RESUMO_ATIVOS: [string, string, string, string, string, string][] = [
  // [parceiro, placa, marca/modelo, condutor, situacao, nota]
  ["Felipe", "FHG0B73", "Ford/Fiesta", "Juliano Foizer Silveira", "aceito 24/11", ""],
  ["Felipe", "MLW7I09", "Hyundai/HB20", "Kleber D Lucas Barros Cabral", "aceito 18/11", ""],
  ["Felipe", "QJB0I83", "VW/Fox", "Leandro da Rosa Rodrigues", "aceito 23/11", ""],
  ["Maicon", "AVU6740", "VW/Gol", "Luis Sebastian Garcia Tabata", "aceito 19/11", "confirmar"],
  ["Regiane", "MKV6268", "Hyundai/HB20", "Karine de Oliveira Rolim", "aceito 27/10", "confirmar"],
  ["Ana", "QHD7A98", "Toyota/Etios", "Rafaela Matias Araujo", "aceito", ""],
  ["Ramon", "MLN0B87", "Ford/Fiesta", "Andre Pereira Fernandes Joao", "aceito", ""],
];
const RESUMO_PENDENTES: [string, string, string, string][] = [
  // [parceiro, placa, marca/modelo, detalhe]
  [
    "Maicon",
    "BBV6A91",
    "VW/Novo Gol",
    "Alexandre Domingues Cavalheiro indicado em 19/11, aguardando autorizacao ate 19/12",
  ],
];
const RESUMO_SEM_INDICACAO: [string, string, string][] = [
  // [parceiro, placa, marca/modelo]
  ["Baiano", "IYR8F19", "Peugeot/2008"],
  ["Baiano", "RLA1G81", "Peugeot/2008"],
  ["Felipe", "OZC0B50", "Ford/Focus"],
  ["Jonys", "IXT7I93", "Renault/Sandero"],
  ["Luiz Paulo", "IWP5G63", "Renault/Sandero"],
  ["Luiz Paulo", "IVP8D76", "Hyundai/HB20"],
  ["Luiz Paulo", "MLX2H34", "Hyundai/HB20"],
  ["Luiz Paulo", "RAH4F54", "Fiat/Mobi"],
];

/** Data de hoje no formato dd/mm/aaaa (usada nos títulos das mensagens). */
function dataHoje(): string {
  return new Date().toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric" });
}

// Frota: a API Lanza é a fonte (veículos de locação ativos, com parceiro e RENAVAM).
// Se a API falhar, a planilha vira fallback (placa/RENAVAM/marca do título e parceiro = aba).
type Veiculo = { placa: string; renavam: string; marca: string; parceiro: string };
type FrotaFonte = { origem: "API Lanza" | "planilha"; veiculos: Map<string, Veiculo>; aviso?: string };

type VeiculoApi = { id?: string; placa?: string; renavam?: string | number | null; marcaModelo?: string | null };

async function listaApi<T>(caminho: string): Promise<T[]> {
  const r = await apiRequest<unknown>("GET", caminho);
  return (Array.isArray(r) ? r : ((r as { items?: T[] } | null)?.items ?? [])) as T[];
}

async function frotaDaApi(): Promise<Map<string, Veiculo>> {
  const veiculos = await listaApi<VeiculoApi>("/api/veiculos?ativo=true&tipoFrota=locacao");
  const parceiros = await listaApi<{ id: string; nome: string }>("/api/parceiros");
  const vinculos = await listaApi<{ veiculoId: string; parceiroId: string }>("/api/parceiros/vinculos");
  const nomePorId = new Map(parceiros.map((p) => [p.id, p.nome]));
  const parceiroPorVeiculo = new Map<string, string>();
  for (const v of vinculos) {
    const nome = nomePorId.get(v.parceiroId);
    if (nome) parceiroPorVeiculo.set(v.veiculoId, nome);
  }
  const out = new Map<string, Veiculo>();
  for (const v of veiculos) {
    const placa = compactPlaca(v.placa ?? "");
    if (!placa) continue;
    const renavam = String(v.renavam ?? "").replace(/\D/g, "");
    out.set(placa, {
      placa,
      renavam: renavam ? renavam.padStart(11, "0") : "",
      marca: v.marcaModelo?.trim() ?? "",
      parceiro: parceiroPorVeiculo.get(v.id ?? "") ?? "Sem parceiro",
    });
  }
  if (out.size === 0) throw new Error("API Lanza devolveu 0 veículos de locação ativos");
  return out;
}

async function carregarFrota(linhas: Linha[]): Promise<FrotaFonte> {
  try {
    return { origem: "API Lanza", veiculos: await frotaDaApi() };
  } catch (e) {
    const aviso = e instanceof Error ? e.message : String(e);
    const veiculos = new Map<string, Veiculo>();
    for (const l of linhas) {
      if (!veiculos.has(l.placa)) {
        veiculos.set(l.placa, { placa: l.placa, renavam: l.renavam, marca: l.marca, parceiro: l.sheet });
      }
    }
    return { origem: "planilha", veiculos, aviso };
  }
}

/** Marca/modelo para a mensagem: "FORD/FIESTA FLEX" -> "Ford/Fiesta Flex" (palavras com até 3 letras ficam em maiúsculas). */
function formatarMarca(marcaModelo: string): string {
  return marcaModelo
    .split(/\s+/)
    .map((w) => {
      const partes = w.split("/").map((p) =>
        /\d/.test(p) || p.length <= 3 ? p.toUpperCase() : p.charAt(0).toUpperCase() + p.slice(1).toLowerCase(),
      );
      return partes.join("/");
    })
    .join(" ");
}

function montarResumoWhatsApp(frota?: FrotaFonte, porPlaca?: Map<string, ConsultaPc>): string {
  const naFrota = (placa: string) => !frota || frota.veiculos.has(placa);
  const info = (placa: string, parceiro: string, modelo: string) => {
    const v = frota?.veiculos.get(placa);
    return { parceiro: v?.parceiro ?? parceiro, modelo: v ? formatarMarca(v.marca) : modelo };
  };
  const lidas = frota && porPlaca ? [...frota.veiculos.keys()].filter((p) => porPlaca.has(p)).length : null;
  const linhas: string[] = [
    `*Resumo Indicação Principal condutor - consulta ${dataHoje()}*`,
    RESUMO_LEGENDA,
    lidas === null || !frota
      ? "Lidas no SENATRAN: 6 placas (Lanza, Felipe e Regiane)"
      : `Lidas no SENATRAN: ${lidas} de ${frota.veiculos.size} placas (frota: ${frota.origem})`,
    "Lidas no app CNH Digital (Ana): 2 placas",
    "*Condutor ativo:*",
  ];
  for (const [parceiro0, placa, modelo0, condutor, situacao, nota] of RESUMO_ATIVOS) {
    if (!naFrota(placa)) continue;
    const { parceiro, modelo } = info(placa, parceiro0, modelo0);
    linhas.push(`✅ ${parceiro} - ${placa} - ${modelo}: ${condutor} (${situacao})${nota ? ` - ${nota}` : ""}`);
  }
  linhas.push("*Pendente:*");
  for (const [parceiro0, placa, modelo0, detalhe] of RESUMO_PENDENTES) {
    if (!naFrota(placa)) continue;
    const { parceiro, modelo } = info(placa, parceiro0, modelo0);
    linhas.push(`⚠️ ${parceiro} - ${placa} - ${modelo}: ${detalhe}`);
  }
  linhas.push("*Sem indicacao (sem consulta no SENATRAN):*");
  for (const [parceiro0, placa, modelo0] of RESUMO_SEM_INDICACAO) {
    if (!naFrota(placa)) continue;
    const { parceiro, modelo } = info(placa, parceiro0, modelo0);
    linhas.push(`⛔ ${parceiro} - ${placa} - ${modelo}`);
  }
  return linhas.join("\n");
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.includes("--self-test")) {
    selfTest();
    return;
  }
  if (args.includes("--resumo")) {
    console.log(montarResumoWhatsApp());
    return;
  }
  const dryRun = args.includes("--dry-run");
  const deCache = args.includes("--de-cache");
  const placaIdx = args.indexOf("--placa");
  const placaFiltro = placaIdx >= 0 ? String(args[placaIdx + 1] ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "") : "";
  const planilhaIdx = args.indexOf("--planilha");
  const planilhaArg = planilhaIdx >= 0 ? args[planilhaIdx + 1] : undefined;
  const arquivos = planosDeGravacao(planilhaArg);
  const origem = arquivos[0];
  if (!origem || !fs.existsSync(origem)) {
    throw new Error(`Planilha não encontrada: ${origem ?? "(vazia)"}`);
  }

  // A planilha traz os contratos (cliente, período, indicado, aceito). Frota, RENAVAM e parceiro vêm da API.
  const todasLinhas = await lerLinhas(origem);
  const frota = await carregarFrota(todasLinhas);
  if (frota.origem === "planilha") {
    console.log(`API Lanza indisponível (${frota.aviso}). Frota lida da planilha (fallback).`);
  } else {
    console.log(`Frota da API Lanza: ${frota.veiculos.size} veículo(s) de locação ativos.`);
  }
  const veiculos = [...frota.veiculos.values()].filter((v) => !placaFiltro || v.placa === placaFiltro);
  const naFrota = new Set(veiculos.map((v) => v.placa));
  const linhas = todasLinhas.filter((l) => naFrota.has(l.placa));
  const foraDaFrota = [...new Set(todasLinhas.map((l) => l.placa))].filter(
    (p) => !frota.veiculos.has(p) && (!placaFiltro || p === placaFiltro),
  );
  if (foraDaFrota.length) {
    console.log(`Planilha com placa fora da frota (não consultada nem gravada): ${foraDaFrota.join(", ")}`);
  }
  const semRenavam = veiculos.filter((v) => !v.renavam).map((v) => v.placa);
  if (semRenavam.length) console.log(`Sem RENAVAM (não consultada): ${semRenavam.join(", ")}`);
  const pares = veiculos.filter((v) => v.renavam).map((v) => [v.placa, v.renavam] as [string, string]);
  if (pares.length === 0) throw new Error("Nenhum veículo de locação para consultar.");

  let porPlaca: Map<string, ConsultaPc>;
  let fora: string[] = [];
  if (deCache) {
    if (!fs.existsSync(CACHE)) throw new Error(`Sem cache em ${CACHE}`);
    porPlaca = lerCache();
    if (placaFiltro) {
      const so = porPlaca.get(placaFiltro);
      porPlaca = new Map(so ? [[placaFiltro, so]] : []);
    }
  } else {
    // Grava na planilha ao fim de cada conta, para não perder o que já foi lido
    // se a execução parar no meio (ex.: login que expira).
    const gravarAteAgora = (atual: Map<string, ConsultaPc>) => {
      const acumulado = fs.existsSync(CACHE) ? lerCache() : atual;
      const parcial = montarAtualizacoes(linhas, acumulado);
      if (parcial.length === 0) return;
      for (const arquivo of arquivos) {
        gravarPlanilha(arquivo, parcial);
        console.log(`Gravado (parcial, ${parcial.length} linha(s)): ${arquivo}`);
      }
    };
    const lido = await consultarContas(pares, dryRun ? undefined : gravarAteAgora);
    fora = lido.fora;
    gravarCache(lido.porPlaca);
    // Usa o cache acumulado: inclui as contas lidas em execuções anteriores.
    porPlaca = fs.existsSync(CACHE) ? lerCache() : lido.porPlaca;
    console.log(
      `Lidos nesta execução: ${lido.porPlaca.size}. No cache: ${porPlaca.size}. Sem leitura: ${fora.length}.`,
    );
  }

  const atualizacoes = montarAtualizacoes(linhas, porPlaca);
  // Saída padrão: só a mensagem resumo. O detalhe por placa fica com --detalhe.
  if (args.includes("--detalhe")) {
    console.log(`*Detalhes Indicação Principal condutor - consulta ${dataHoje()}*`);
    imprimir(atualizacoes);
  }
  if (fora.length) {
    console.log(`Ainda sem leitura (entre de novo com o possuidor): ${fora.join(", ")}`);
  }
  if (dryRun) {
    console.log("\n(DRY-RUN — nada gravado. Rode sem --dry-run para aplicar.)");
    console.log(montarResumoWhatsApp(frota, porPlaca));
    return;
  }
  let falhou = false;
  if (atualizacoes.length > 0) {
    for (const arquivo of arquivos) {
      try {
        gravarPlanilha(arquivo, atualizacoes);
        console.log(`Gravado: ${arquivo}`);
      } catch (e) {
        falhou = true;
        console.error(e instanceof Error ? e.message : String(e));
      }
    }
  }
  console.log(montarResumoWhatsApp(frota, porPlaca));
  if (falhou) process.exit(1);
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
