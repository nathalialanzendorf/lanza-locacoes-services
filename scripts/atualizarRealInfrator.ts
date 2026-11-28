/**
 * Atualiza na planilha de multas o real infrator indicado no SENATRAN.
 *
 * Só leitura no portal: abre a tela de cada multa (infracoes/consultar/veiculo)
 * e lê o bloco "Indicação de Real Infrator". Grava as colunas
 * "Real infrator indicado" (K) e "Situação da indicação" (L).
 *
 * Não clica em "Indicar Real Infrator" e não envia nenhuma indicação.
 *
 * Igual ao principal condutor: cada gov.br enxerga só os próprios veículos.
 * No início e no fim de cada conta o script mata a sessão e o cookie CERTIFICADO
 * do SENATRAN. A conta 1 entra com o certificado A1; as demais são manuais.
 *
 * Uso, a partir de lanza-locacoes-services:
 *   npx tsx scripts/atualizarRealInfrator.ts                         (todas as contas, pela web)
 *   npx tsx scripts/atualizarRealInfrator.ts --conta ana             (uma conta: ana | empresa | felipe | regiane)
 *   npx tsx scripts/atualizarRealInfrator.ts --conta ana --app mobile (só pelo celular, CNH Digital)
 *   Sem --app, usa web; se o login web falhar, a conta é lida pelo celular.
 *   --dry-run: consulta e gera as duas mensagens; não grava planilha nem API.
 *   Frota, veículos e parceiros: API Lanza (fallback: Contratos - frota.xlsx).
 *   Só entram veículos ativos de locação da API. Fora da API, inativos, venda e particular são ignorados.
 *   npx tsx scripts/atualizarRealInfrator.ts [--placa PLACA] [--dry-run]
 *   npx tsx scripts/atualizarRealInfrator.ts --planilha "CAMINHO.xlsx"   (outro arquivo)
 *   npx tsx scripts/atualizarRealInfrator.ts --placa PLACA --so-prazo [--dry-run]   (sem login: só prazo vencido)
 *
 * Padrão: G:\My Drive\Lanza Locações\Multas por placa - resumo.xlsx
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import ExcelJS from "exceljs";
import WebSocket from "ws";

import { nomeProprio, parseTituloVeiculo } from "../src/lib/principalCondutorPeriodo.js";
import { apiRequest } from "./lib/apiLanza.js";
import { carregarEnvDoUsuario, ENV_API } from "./lib/carregarEnvUsuario.js";
import { irParaHome, lerVeiculoCelular, nomeContaNoCelular, type LeituraCelular } from "./lib/celularCnh.js";
import { carregarFrota, type FrotaCarregada, type VeiculoFrota } from "./lib/frotaFonte.js";
import { montarMensagemMulta, SEM_INDICACAO } from "./lib/mensagemMultaWhatsapp.js";

const PORT = 9333;
// Conta 1 entra sozinha com o certificado A1. Use --manual para pedir login manual também.
const CERT_MODO = !process.argv.includes("--manual");
const PORTAL = "https://portalservicos.senatran.serpro.gov.br/";
const LOGIN = "https://portalservicos.senatran.serpro.gov.br/#/login";
const LOGOUT_SSO =
  "https://sso.acesso.gov.br/logout?post_logout_redirect_uri=https://portalservicos.senatran.serpro.gov.br/";
const USER_DATA_DIR = path.join(os.tmpdir(), "lanza_chrome_senatran");
const CACHE = path.resolve("relatorios/_tmp/multas-real-infrator-senatran.json");
// Planilha de multas do Drive. É a única gravada por padrão.
const PLANILHA_PADRAO = "G:\\My Drive\\Lanza Locações\\Multas por placa - resumo.xlsx";
const TEXTO_SECAO = "Indicação de Real Infrator";
// Contas gov.br da frota: 1 Lanza (certificado A1), 2 Felipe, 3 Regiane, 4 Ana.
// Não procurar uma quinta.
const MAX_CONTAS = 4;
// Nome usado em --conta -> número da conta no portal.
const CONTAS: Record<string, number> = { empresa: 1, felipe: 2, regiane: 3, ana: 4 };
// Nome que aparece na tela inicial do CNH Digital, para conferir a conta logada no celular.
// Preencha as outras contas quando souber o nome exibido no app.
const NOME_CELULAR: Record<string, string> = { ana: "ANA" };

const CHROME_CANDS = [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  path.join(os.homedir(), "AppData/Local/Google/Chrome/Application/chrome.exe"),
];

type Linha = {
  sheet: string;
  row: number;
  auto: string;
  placa: string;
  renavam: string;
  marca: string;
  cliente: string;
  descricao: string;
  dataOcorrencia: string;
  local: string;
  valor: string;
  prazoIndicacao: string;
  indicacao: string;
  realAntes: string;
  situacaoAntes: string;
};

type Veiculo = { renavam: string; marca: string; autos: string[] };

type Leitura = {
  carregou: boolean;
  /** "Data Limite para Identificação do Condutor Infrator" (dd/mm/aaaa). */
  prazo: string | null;
  secao: boolean;
  nome: string | null;
  status: string | null;
};

type Infracao = {
  placa: string;
  realInfrator: string;
  situacao: string | null;
  lidoEm: string;
};

type Atualizacao = {
  sheet: string;
  row: number;
  placa: string;
  auto: string;
  cliente: string;
  realInfrator: string;
  situacao: string | null;
  realAntes: string;
  situacaoAntes: string;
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
      if (!veiculo || !a || a.toLowerCase() === "auto") return;
      linhas.push({
        sheet: ws.name,
        row: row.number,
        auto: a,
        placa: veiculo.placa,
        renavam: veiculo.renavam,
        marca: veiculo.marca,
        cliente: textoCelula(row.getCell(6).value),
        descricao: textoCelula(row.getCell(2).value),
        dataOcorrencia: textoCelula(row.getCell(3).value),
        local: textoCelula(row.getCell(4).value),
        valor: textoCelula(row.getCell(5).value),
        prazoIndicacao: textoCelula(row.getCell(9).value),
        indicacao: textoCelula(row.getCell(10).value),
        realAntes: textoCelula(row.getCell(11).value),
        situacaoAntes: textoCelula(row.getCell(12).value),
      });
    });
  }
  return linhas;
}

function agruparVeiculos(linhas: Linha[]): Map<string, Veiculo> {
  const veiculos = new Map<string, Veiculo>();
  for (const l of linhas) {
    let v = veiculos.get(l.placa);
    if (!v) {
      v = { renavam: l.renavam, marca: l.marca, autos: [] };
      veiculos.set(l.placa, v);
    }
    if (!v.autos.includes(l.auto)) v.autos.push(l.auto);
  }
  return veiculos;
}

/** fetch local ao DevTools com nova tentativa (a porta às vezes recusa a conexão por um instante). */
async function fetchLocal(url: string, init?: RequestInit): Promise<Response> {
  let erro: unknown;
  for (let i = 0; i < 4; i++) {
    try {
      return await fetch(url, init);
    } catch (e) {
      erro = e;
      await sleep(800 * (i + 1));
    }
  }
  throw erro;
}

async function devtoolsUp(): Promise<boolean> {
  try {
    const r = await fetchLocal(`http://127.0.0.1:${PORT}/json/version`);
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
  const r = await fetchLocal(`http://127.0.0.1:${PORT}/json/list`);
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
  let r = await fetchLocal(url, { method: "PUT" });
  if (!r.ok) r = await fetchLocal(url);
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

const BASE_INFRACOES = `${PORTAL}#/infracoes/consultar/veiculo`;

/** Avalia JS na aba do portal. Devolve null se a aba não existe ou a avaliação falha. */
async function avaliar<T>(expressao: string, timeoutMs = 10000): Promise<T | null> {
  const aba = await abaSenatran();
  if (!aba?.webSocketDebuggerUrl) return null;
  let cdp: Cdp | null = null;
  try {
    cdp = await conectar(aba);
    return await cdp.evaluate<T>(expressao, timeoutMs);
  } catch {
    return null;
  } finally {
    cdp?.close();
  }
}

async function esperarCondicao(expressao: string, ms: number): Promise<boolean> {
  const fim = Date.now() + ms;
  while (Date.now() < fim) {
    if (await avaliar<boolean>(expressao, 5000)) return true;
    await sleep(1000);
  }
  return false;
}

// Tela base "Infrações por Veículo" carregada com a conta logada.
const BASE_PRONTA = `(() => {
  const t = (document.body && document.body.innerText) || "";
  return location.hash === "#/infracoes/consultar/veiculo" &&
    t.indexOf("TOTAL DE REGISTROS ENCONTRADOS") >= 0;
})()`;

// Lista "Infrações do Veículo" carregada (com multas ou com total zero).
const LISTA_PRONTA = `(() => {
  const t = (document.body && document.body.innerText) || "";
  return location.hash.indexOf("/detalhes/") < 0 &&
    location.hash.indexOf("VEICULOS_") >= 0 &&
    (document.querySelectorAll(".lista-infracoes .autuacao").length > 0 ||
      /TOTAL DE REGISTROS ENCONTRADOS:\\s*0/.test(t));
})()`;

const PAGINACAO_INFO = `(() => {
  const p = document.querySelector(".pagination-container");
  if (!p) return null;
  const m = (p.innerText || "").match(/(\\d+)\\s*-\\s*(\\d+)\\s+de\\s+(\\d+)\\s+itens/);
  return m ? { de: Number(m[1]), ate: Number(m[2]), total: Number(m[3]) } : null;
})()`;

const AUTOS_NA_LISTA = `(() => [...document.querySelectorAll(".lista-infracoes .autuacao")]
  .map((e) => {
    const m = (e.innerText || "").match(/Auto de Infra[^:]*:\\s*([A-Za-z0-9]+)/);
    return m ? m[1] : null;
  })
  .filter(Boolean))()`;

const LEITURA_DETALHE = `(() => {
  const texto = (document.body && document.body.innerText) || "";
  const naDetalhe = location.hash.indexOf("/detalhes/") >= 0;
  const evidencia =
    texto.indexOf("Data Limite para Identificação") >= 0 ||
    texto.indexOf(${JSON.stringify(TEXTO_SECAO)}) >= 0;
  if (!naDetalhe || !evidencia) {
    return { carregou: false, secao: false, nome: null, status: null, prazo: null };
  }
  const mp = texto.match(/Data Limite para Identifica[^\\n\\t]*[\\t ]*\\n?[\\t ]*(\\d{2}\\/\\d{2}\\/\\d{4})/);
  const prazo = mp ? mp[1] : null;
  const i = texto.indexOf(${JSON.stringify(TEXTO_SECAO)});
  if (i < 0) return { carregou: true, secao: false, nome: null, status: null, prazo };
  const bloco = texto.slice(i, i + 1200);
  const pega = (rotulo) => {
    const m = bloco.match(new RegExp(rotulo + "[\\\\t ]*\\\\n?[\\\\t ]*([^\\\\n\\\\t]+)"));
    return m ? m[1].trim() : null;
  };
  return {
    carregou: true,
    secao: true,
    nome: pega("Nome do Condutor Indicado"),
    status: pega("Status"),
    prazo,
  };
})()`;

/** Abre a tela base (sem ID na URL). Só dá certo com a conta logada. */
async function abrirBase(): Promise<boolean> {
  const aba = await abaSenatran();
  if (!aba) return false;
  await navegar(aba, BASE_INFRACOES);
  return esperarCondicao(BASE_PRONTA, 15000);
}

/**
 * Placa atual no portal, quando a planilha ainda tem a placa antiga.
 * Ex.: QHD7098 (antiga, na planilha) virou QHD7A98 (Mercosul, no portal).
 */
const PLACA_NOVA: Record<string, string> = {
  QHD7098: "QHD7A98",
};

/** Veículo da frota (API, ou contrato no fallback) para a placa da planilha. */
function frotaDaPlaca(frota: FrotaCarregada, placa: string): VeiculoFrota | undefined {
  return frota.veiculos.get(placa) ?? (PLACA_NOVA[placa] ? frota.veiculos.get(PLACA_NOVA[placa]) : undefined);
}

/**
 * Entra na consulta: ativo e de locação. Venda e particular ficam de fora.
 * No fallback do contrato o tipo não vem (""), então conta como locação.
 */
function consultavel(f: VeiculoFrota | undefined): boolean {
  return Boolean(f && f.ativo && (f.tipoFrota === "locacao" || f.tipoFrota === ""));
}

/** Parceiro da multa: o da API (vínculo do veículo). Sem vínculo, a aba da planilha. */
function parceiroDaLinha(linha: Linha, frota: FrotaCarregada): string {
  return frotaDaPlaca(frota, linha.placa)?.parceiro || linha.sheet;
}

/** Na tela base, clica no cartão do veículo. Falso se a conta não tem essa placa. */
async function abrirVeiculo(placa: string): Promise<boolean> {
  const alternativas = [placa, PLACA_NOVA[placa]].filter((p): p is string => Boolean(p));
  const clicou = await avaliar<boolean>(`(() => {
    const alternativas = ${JSON.stringify(alternativas)};
    const c = [...document.querySelectorAll(".card-list-item")].find((e) => {
      const t = e.innerText || "";
      return alternativas.some((p) => t.indexOf(p) >= 0);
    });
    if (!c) return false;
    c.click();
    return true;
  })()`);
  if (!clicou) return false;
  return esperarCondicao(LISTA_PRONTA, 15000);
}

/** Na lista, escolhe "Exibir 50" para caber tudo numa página. */
async function exibirTudo(): Promise<{ ate: number; total: number } | null> {
  let info = await avaliar<{ de: number; ate: number; total: number } | null>(PAGINACAO_INFO);
  if (info && info.ate < info.total) {
    await avaliar(`(() => {
      const s = document.querySelector(".pagination-container ng-select .ng-select-container");
      if (!s) return false;
      s.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      return true;
    })()`);
    await sleep(700);
    await avaliar(`(() => {
      const o = [...document.querySelectorAll("ng-dropdown-panel .ng-option")].find(
        (e) => (e.innerText || "").trim() === "50",
      );
      if (!o) return false;
      o.click();
      return true;
    })()`);
    await sleep(1800);
    info = await avaliar<{ de: number; ate: number; total: number } | null>(PAGINACAO_INFO);
  }
  return info ? { ate: info.ate, total: info.total } : null;
}

/** Na lista, abre o detalhe da multa pelo Auto de Infração. */
async function abrirMulta(auto: string): Promise<boolean> {
  const clicou = await avaliar<boolean>(`(() => {
    const c = [...document.querySelectorAll(".lista-infracoes .autuacao")].find((e) => {
      const m = (e.innerText || "").match(/Auto de Infra[^:]*:\\s*([A-Za-z0-9]+)/);
      return m && m[1] === ${JSON.stringify(auto)};
    });
    if (!c) return false;
    c.click();
    return true;
  })()`);
  return Boolean(clicou);
}

async function lerDetalhe(): Promise<Leitura | null> {
  const fim = Date.now() + 15000;
  while (Date.now() < fim) {
    await sleep(1200);
    const r = await avaliar<Leitura>(LEITURA_DETALHE, 6000);
    if (r?.carregou) return r;
  }
  return null;
}

/** Volta do detalhe para a lista do mesmo veículo (history.back; se falhar, reabre pela base). */
async function voltarParaLista(placa: string): Promise<boolean> {
  await avaliar("history.back()", 5000);
  let ok = await esperarCondicao(LISTA_PRONTA, 10000);
  if (!ok) {
    ok = (await abrirBase()) && (await abrirVeiculo(placa));
  }
  if (ok) await exibirTudo();
  return ok;
}

type LeituraVeiculo = {
  achou: boolean;
  lidos: Map<string, Leitura>;
  naoListados: string[];
  cortados: boolean;
};

/**
 * Lê o real infrator das multas de uma placa, só pela interface:
 * tela base -> cartão do veículo -> lista -> cartão da multa -> detalhe.
 */
async function lerVeiculo(placa: string, autos: string[]): Promise<LeituraVeiculo> {
  const vazio: LeituraVeiculo = { achou: false, lidos: new Map(), naoListados: [], cortados: false };
  if (!(await abrirBase())) return vazio;
  if (!(await abrirVeiculo(placa))) return vazio;
  const pag = await exibirTudo();
  const naLista = (await avaliar<string[]>(AUTOS_NA_LISTA)) ?? [];
  const lidos = new Map<string, Leitura>();
  const naoListados: string[] = [];
  for (const auto of autos) {
    if (!naLista.includes(auto)) {
      naoListados.push(auto);
      continue;
    }
    if (!(await abrirMulta(auto))) {
      naoListados.push(auto);
      continue;
    }
    const r = await lerDetalhe();
    if (r) lidos.set(auto, r);
    else naoListados.push(auto);
    if (!(await voltarParaLista(placa))) break;
  }
  return {
    achou: true,
    lidos,
    naoListados,
    cortados: Boolean(pag && pag.ate < pag.total),
  };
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

// Apaga, pela própria aba, os cookies do SENATRAN e do gov.br, inclusive httpOnly.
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

/**
 * Mata a sessão gov.br deste Chrome e o cookie CERTIFICADO do SENATRAN.
 * Roda no início de cada conta e de novo no fim.
 */
async function encerrarSessaoSenatran(): Promise<void> {
  await garantirChrome();
  let aba = (await abaPortal()) ?? (await garantirAba());
  if (!aba) return;
  console.log("Encerrando a sessão do SENATRAN…");

  await navegar(aba, LOGOUT_SSO);
  await sleep(1500);
  await esperarUrl("portalservicos.senatran.serpro.gov.br", 8000);

  aba = (await abaSenatran()) ?? aba;
  await limparCookiesNaAba(aba);
  await limparNaPagina(aba);

  await navegar(aba, PORTAL);
  await sleep(4000);
  aba = (await abaSenatran()) ?? aba;
  await limparCookiesNaAba(aba);

  await navegar(aba, LOGIN);
  await sleep(3000);
  aba = (await abaSenatran()) ?? aba;
  const estado = await limparNaPagina(aba);
  const clicou = await clicarEntrarGovbr(aba);
  await sleep(2500);

  if (estado?.expirada) {
    throw new Error("O SENATRAN ainda mostra 'Sessão Expirada'. Feche o Chrome desta sessão e rode de novo.");
  }
  console.log(
    clicou
      ? "Sessão e cookies apagados. Tela de login aberta: entre com a outra conta."
      : "Sessão e cookies apagados. Clique em 'Entrar com gov.br' na janela do Chrome.",
  );
}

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

/**
 * Espera o login no gov.br. Só considera logado quando a tela base
 * "Infrações por Veículo" abre com a conta (sem ID na URL).
 */
async function aguardarLogin(usarCert: boolean): Promise<boolean> {
  const limite = Date.now() + 8 * 60 * 1000;
  // Clica no certificado uma vez por aba de login do SSO (não em loop).
  const cliquesFeitos = new Set<string>();
  let avisou = false;
  while (Date.now() < limite) {
    if (usarCert) {
      const sso = (await listarAbas()).find((t) => t.url.includes("sso.acesso.gov.br"));
      // Marca a aba só quando o clique funcionou; o modal pode demorar a aparecer.
      if (sso && !cliquesFeitos.has(sso.id)) {
        if (await clicarCertificado(sso)) {
          cliquesFeitos.add(sso.id);
          console.log("Certificado A1 (Seu certificado digital) selecionado no gov.br.");
        }
      }
    }
    // Enquanto a aba do portal não voltar do gov.br, não tenta ler nada.
    if (!(await abaSenatran())) {
      await sleep(2000);
      continue;
    }
    if (await abrirBase()) {
      console.log("Login encontrado. Lendo as multas desta conta.");
      return true;
    }
    if (!avisou) {
      console.log("Aguardando o login no gov.br…");
      avisou = true;
    }
    await sleep(4000);
  }
  return false;
}

/**
 * Sem real infrator: pela data limite diz se o prazo para indicar já expirou.
 * Sem data limite no detalhe (ex.: multa de registro/transferência), a multa não
 * admite indicação.
 * Não clica em "Indicar Real Infrator" (isso abriria o fluxo de indicação).
 */
function situacaoSemIndicacao(prazo: string | null, hoje: Date = new Date()): string {
  const m = prazo?.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!m) return "Não permite indicação";
  const limite = new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]), 23, 59, 59);
  return limite.getTime() < hoje.getTime()
    ? `Prazo expirado em ${prazo}`
    : `Prazo até ${prazo}`;
}

function situacaoDoPortal(status: string | null): string | null {
  if (!status) return null;
  return status
    .replace(/^Real infrator indicado e /i, "Indicado, ")
    .replace(/^Real infrator indicado$/i, "Indicado");
}

/** Plano da execução: quais contas e por qual aplicação. */
type Plano = { contas: number[]; app: "web" | "mobile" };

const NOME_DA_CONTA = (conta: number): string =>
  Object.keys(CONTAS).find((k) => CONTAS[k] === conta) ?? String(conta);

/** Confere se o celular está logado na conta pedida. Não grava nada. */
async function celularNaConta(nome: string): Promise<boolean> {
  const esperado = NOME_CELULAR[nome];
  if (!esperado) {
    console.error(`Celular: nome da conta "${nome}" não configurado (NOME_CELULAR). Pulando esta conta.`);
    return false;
  }
  if (!(await irParaHome())) {
    console.error("Celular: não achei a tela inicial do CNH Digital. Pulando esta conta.");
    return false;
  }
  const logado = nomeContaNoCelular();
  if (logado !== esperado) {
    console.error(
      `Celular logado como "${logado ?? "?"}", não "${esperado}". Troque a conta no CNH Digital. Pulando esta conta.`,
    );
    return false;
  }
  console.log(`Celular: conta ${esperado} confirmada.`);
  return true;
}

/** Lê uma placa pelo SENATRAN web ou pelo celular, no mesmo formato. */
async function lerPlacaNaConta(placa: string, autos: string[], celular: boolean): Promise<LeituraVeiculo> {
  if (!celular) return lerVeiculo(placa, autos);
  const r = await lerVeiculoCelular(placa, autos);
  const lidos = new Map<string, Leitura>();
  for (const [auto, l] of r.lidos as Map<string, LeituraCelular>) {
    lidos.set(auto, { carregou: true, prazo: null, secao: l.secao, nome: l.nome, status: l.status });
  }
  return { achou: r.achou, lidos, naoListados: r.naoListados, cortados: false };
}

async function consultarContas(
  veiculos: Map<string, Veiculo>,
  linhas: Linha[],
  arquivo: string,
  gravar: boolean,
  plano: Plano,
): Promise<{ lidos: Map<string, Infracao>; fora: string[] }> {
  const lidos = new Map<string, Infracao>();
  // Cada conta lê todas as placas da planilha: a placa pode estar em qualquer conta.
  const todas = [...veiculos.keys()];
  const achadas = new Set<string>();
  for (const conta of plano.contas) {
    const nome = NOME_DA_CONTA(conta);
    let celular = plano.app === "mobile";
    if (celular) {
      console.log(`Conta ${conta} (${nome}): leitura pelo celular (CNH Digital).`);
      if (!(await celularNaConta(nome))) continue;
    } else {
      console.log(`Conta ${conta} (${nome}): limpando a sessão antes do login…`);
      await encerrarSessaoSenatran();
      const usarCert = CERT_MODO && conta === 1;
      if (usarCert) {
        console.log("Conta 1: login automático com o certificado A1 (gov.br).");
        prepararCertificado();
      } else {
        console.log(`Entre com o gov.br da conta ${nome} — a mesma da Carteira Digital.`);
      }

      const logou = await aguardarLogin(usarCert);
      if (!logou) {
        console.error(`Login web da conta ${nome} não concluído em 8 minutos. Tentando pelo celular.`);
        if (!(await celularNaConta(nome))) continue;
        celular = true;
      }
    }

    let novos = 0;
    for (const placa of todas) {
      const v = veiculos.get(placa)!;
      // Erro numa placa (ex.: Chrome da porta 9333 fechou) não derruba a execução:
      // o que já foi lido nesta conta ainda é gravado.
      let r: LeituraVeiculo;
      try {
        r = await lerPlacaNaConta(placa, v.autos, celular);
      } catch (e) {
        console.error(`  ${placa}: erro na leitura (${e instanceof Error ? e.message : String(e)}). Pulando.`);
        continue;
      }
      if (!r.achou) continue;
      novos++;
      achadas.add(placa);
      for (const [auto, leitura] of r.lidos) {
        const info: Infracao = {
          placa,
          realInfrator: leitura.secao ? (leitura.nome ?? "—") : "Sem indicação",
          situacao: leitura.secao
            ? situacaoDoPortal(leitura.status)
            : situacaoSemIndicacao(leitura.prazo),
          lidoEm: new Date().toISOString(),
        };
        lidos.set(auto, info);
        console.log(
          `  ${placa} ${auto}: ${info.realInfrator} | ${info.situacao ?? "situação não determinada"}` +
            (leitura.prazo ? ` (limite ${leitura.prazo})` : ""),
        );
      }
      if (r.naoListados.length) {
        console.log(`  ${placa}: não lidas no portal (fora de "Não pagas"?): ${r.naoListados.join(", ")}`);
      }
      if (r.cortados) {
        console.log(`  ${placa}: a lista tem mais de 50 multas; as demais não foram lidas.`);
      }
    }
    gravarCache(lidos);
    console.log(`Conta ${conta} (${nome}): ${novos} veículo(s) lido(s)${celular ? " pelo celular" : ""}.`);
    if (gravar) await gravarParcial(linhas, lidos, arquivo);
  }
  const fora = todas.filter((p) => !achadas.has(p));
  console.log("Encerrando a sessão do SENATRAN…");
  try {
    await encerrarSessaoSenatran();
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
  }
  return { lidos, fora };
}

// Junta com o cache existente: cada execução lê uma conta e não apaga as
// multas lidas nas anteriores.
function gravarCache(lidos: Map<string, Infracao>): void {
  fs.mkdirSync(path.dirname(CACHE), { recursive: true });
  const agora = new Date().toISOString();
  let autos: Record<string, Infracao> = {};
  if (fs.existsSync(CACHE)) {
    try {
      const cru = JSON.parse(fs.readFileSync(CACHE, "utf8")) as { autos?: Record<string, Infracao> };
      autos = { ...(cru.autos ?? {}) };
    } catch {
      autos = {};
    }
  }
  for (const [auto, info] of lidos) autos[auto] = info;
  fs.writeFileSync(CACHE, JSON.stringify({ atualizadoEm: agora, autos }, null, 2), "utf8");
}

function lerCache(): Map<string, Infracao> {
  const cru = JSON.parse(fs.readFileSync(CACHE, "utf8")) as { autos?: Record<string, Infracao> };
  return new Map(Object.entries(cru.autos ?? {}));
}

function montarAtualizacoes(linhas: Linha[], lidos: Map<string, Infracao>): Atualizacao[] {
  const out: Atualizacao[] = [];
  for (const linha of linhas) {
    const info = lidos.get(linha.auto);
    if (!info) continue;
    const situacao = info.situacao ?? linha.situacaoAntes;
    if (info.realInfrator === linha.realAntes && situacao === linha.situacaoAntes) continue;
    out.push({
      sheet: linha.sheet,
      row: linha.row,
      placa: linha.placa,
      auto: linha.auto,
      cliente: linha.cliente,
      realInfrator: info.realInfrator,
      situacao,
      realAntes: linha.realAntes,
      situacaoAntes: linha.situacaoAntes,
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
    $ws.Cells.Item([int]$u.row, 11).Value2 = [string]$u.realInfrator
    if ($u.situacao) { $ws.Cells.Item([int]$u.row, 12).Value2 = [string]$u.situacao }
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lanza-ri-"));
  const jsonPath = path.join(dir, "updates.json");
  const ps1Path = path.join(dir, "gravar.ps1");
  const payload = atualizacoes.map((u) => ({
    sheet: u.sheet,
    row: u.row,
    realInfrator: u.realInfrator,
    situacao: u.situacao,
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

/**
 * Modo --so-prazo (sem login): linhas com "Indicação" = "Não" e prazo já vencido.
 * Sem indicação com prazo vencido não há o que indicar, então vira "Prazo expirado".
 * Linhas com "Indicação" vazia ou prazo ainda aberto ficam para a leitura no portal.
 */
function atualizacoesPorPrazoVencido(linhas: Linha[], indicacaoVaziaComoNao = false): Atualizacao[] {
  const out: Atualizacao[] = [];
  for (const linha of linhas) {
    if (linha.realAntes) continue;
    const naoIndicado = linha.indicacao === "Não" || (indicacaoVaziaComoNao && linha.indicacao === "");
    if (!naoIndicado) continue;
    const m = linha.prazoIndicacao.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
    if (!m) continue;
    const situacao = situacaoSemIndicacao(`${m[1]}/${m[2]}/${m[3]}`);
    if (!situacao.startsWith("Prazo expirado")) continue;
    if (linha.situacaoAntes === situacao) continue;
    out.push({
      sheet: linha.sheet,
      row: linha.row,
      placa: linha.placa,
      auto: linha.auto,
      cliente: linha.cliente,
      realInfrator: "Sem indicação",
      situacao,
      realAntes: linha.realAntes,
      situacaoAntes: linha.situacaoAntes,
    });
  }
  return out;
}

function imprimir(atualizacoes: Atualizacao[]): void {
  for (const u of atualizacoes) {
    console.log(`${u.sheet} | ${u.placa} | ${u.auto} | ${u.cliente}`);
    console.log(`  Real infrator: ${u.realAntes || "—"} -> ${u.realInfrator}`);
    console.log(`  Situação: ${u.situacaoAntes || "—"} -> ${u.situacao ?? "(sem mudança)"}`);
  }
}

/** Envia real infrator e situação de cada auto para a API (POST /api/infracoes/:auto/real-infrator). */
async function enviarParaApi(atualizacoes: Atualizacao[]): Promise<void> {
  for (const u of atualizacoes) {
    try {
      await apiRequest("POST", `/api/infracoes/${encodeURIComponent(u.auto)}/real-infrator`, {
        realInfrator: u.realInfrator,
        situacao: u.situacao,
      });
      console.log(`API: ${u.auto} atualizada.`);
    } catch (e) {
      console.error(`API: ${u.auto} não atualizada: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

const PASTA_DETRAN = path.resolve("relatorios/_tmp/detran");
/** Procura o auto dentro do JSON do DETRAN (formato varia, então percorre tudo). */
function acharPorAuto(o: unknown, auto: string): Record<string, unknown> | null {
  if (Array.isArray(o)) {
    for (const x of o) {
      const r = acharPorAuto(x, auto);
      if (r) return r;
    }
    return null;
  }
  if (o && typeof o === "object") {
    const obj = o as Record<string, unknown>;
    if (obj.numeroAuto === auto) return obj;
    for (const v of Object.values(obj)) {
      const r = acharPorAuto(v, auto);
      if (r) return r;
    }
  }
  return null;
}

/** Data e hora da autuação no cache do DETRAN, se a placa já foi lida lá. */
function dataHoraDetran(placa: string, auto: string): string | null {
  const arq = path.join(PASTA_DETRAN, `${placa}.json`);
  if (!fs.existsSync(arq)) return null;
  try {
    const achado = acharPorAuto(JSON.parse(fs.readFileSync(arq, "utf8")), auto);
    return typeof achado?.dataHoraAutuacao === "string" ? achado.dataHoraAutuacao : null;
  } catch {
    return null;
  }
}

const ARQ_RESUMO = path.resolve("relatorios/_tmp/mensagem-resumo-real-infrator.txt");
const ARQ_DETALHES = path.resolve("relatorios/_tmp/mensagem-detalhes-real-infrator.txt");

function dataDeHoje(): string {
  const h = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(h.getDate())}/${p(h.getMonth() + 1)}/${h.getFullYear()}`;
}

/** Grupo do resumo para uma multa lida. */
type GrupoResumo = "aceito" | "pendente" | "naoAceito" | "semIndicacao";

function grupoDaLeitura(info: Infracao): GrupoResumo {
  if (info.realInfrator === SEM_INDICACAO || info.realInfrator === "—") return "semIndicacao";
  const s = (info.situacao ?? "").toLowerCase();
  if (/expirad|não aceit|nao aceit|recusad/.test(s)) return "naoAceito";
  if (/pendente|aguard|até/.test(s)) return "pendente";
  if (/confirmad|aceit/.test(s)) return "aceito";
  return "pendente";
}

/** Texto da situação quando não há real infrator (linha ⛔ do resumo). */
function textoSemIndicacao(situacao: string | null): string {
  if (!situacao) return "não foi indicado real infrator";
  if (situacao.startsWith("Prazo expirado")) return "prazo para indicar expirado";
  const m = situacao.match(/^Prazo até (\d{2}\/\d{2}\/\d{4})/);
  if (m) return `prazo para indicar até ${m[1]}`;
  if (/Não permite/i.test(situacao)) return "não permite indicação";
  return "não foi indicado real infrator";
}

/** Mensagem resumo: uma linha por veículo e status, como em scripts/mensagens-padrao/real-infrator-resumo.md. */
function montarResumo(linhas: Linha[], lidos: Map<string, Infracao>, veiculos: Map<string, Veiculo>): string {
  type Item = { parceiro: string; placa: string; marca: string; nome: string; grupo: GrupoResumo; sit: string | null; prazo: string; qtd: number };
  const itens = new Map<string, Item>();
  const semConsulta = new Map<string, { parceiro: string; placa: string; marca: string; qtd: number }>();
  for (const linha of linhas) {
    const marca = veiculos.get(linha.placa)?.marca ?? linha.marca;
    const info = lidos.get(linha.auto);
    if (!info) {
      const k = `${linha.sheet}|${linha.placa}`;
      const s = semConsulta.get(k) ?? { parceiro: linha.sheet, placa: linha.placa, marca, qtd: 0 };
      s.qtd++;
      semConsulta.set(k, s);
      continue;
    }
    const grupo = grupoDaLeitura(info);
    const nome = grupo === "semIndicacao" ? "" : nomeProprio(info.realInfrator);
    // Agrupa pelo texto que sai na mensagem: multas com o mesmo texto viram uma linha só.
    const chaveTexto =
      grupo === "semIndicacao"
        ? `sem|${textoSemIndicacao(info.situacao)}`
        : grupo === "aceito"
          ? `aceito|${nome}`
          : `${nome}|${linha.prazoIndicacao}`;
    const k = `${grupo}|${linha.sheet}|${linha.placa}|${chaveTexto}`;
    const it = itens.get(k) ?? {
      parceiro: linha.sheet,
      placa: linha.placa,
      marca,
      nome,
      grupo,
      sit: info.situacao,
      prazo: linha.prazoIndicacao,
      qtd: 0,
    };
    it.qtd++;
    itens.set(k, it);
  }

  const ordem = (a: { parceiro: string; placa: string }, b: { parceiro: string; placa: string }) =>
    a.parceiro.localeCompare(b.parceiro, "pt-BR") || a.placa.localeCompare(b.placa);
  const linhaDe = (it: Item): string => {
    const infr = it.qtd === 1 ? "1 infração" : `${it.qtd} infrações`;
    const base = `${it.parceiro} - ${it.placa} - ${it.marca}`;
    if (it.grupo === "semIndicacao") return `⛔ ${base}: ${textoSemIndicacao(it.sit)} (${infr})`;
    if (it.grupo === "aceito") return `✅ ${base}: ${it.nome} (aceito, ${infr})`;
    if (it.grupo === "naoAceito") return `🚫 ${base}: ${it.nome} (aceite expirado${it.prazo ? ` ${it.prazo}` : ""}, ${infr})`;
    return `⚠️ ${base}: ${it.nome} (aceite até ${it.prazo || "—"}, ${infr})`;
  };

  const secoes: string[] = [];
  const bloco = (titulo: string, grupo: GrupoResumo) => {
    const lista = [...itens.values()].filter((i) => i.grupo === grupo).sort(ordem);
    if (lista.length) secoes.push(`*${titulo}:*\n${lista.map(linhaDe).join("\n")}`);
  };
  bloco("Aceito", "aceito");
  bloco("Pendente", "pendente");
  bloco("Não aceito", "naoAceito");
  bloco("Sem indicação", "semIndicacao");
  const semConsultaLista = [...semConsulta.values()].sort(ordem);
  if (semConsultaLista.length) {
    secoes.push(
      `*Sem consulta no SENATRAN:*\n${semConsultaLista
        .map((s) => `❔ ${s.parceiro} - ${s.placa} - ${s.marca} (${s.qtd === 1 ? "1 infração" : `${s.qtd} infrações`})`)
        .join("\n")}`,
    );
  }
  return [
    `*Resumo Indicação Real infrator - consulta ${dataDeHoje()}*`,
    "",
    secoes.join("\n\n"),
  ].join("\n") + "\n";
}

/** Mensagem detalhes: um bloco por multa lida, como em montarMensagemMulta. */
function montarDetalhes(linhas: Linha[], lidos: Map<string, Infracao>, veiculos: Map<string, Veiculo>): string {
  const blocos: string[] = [];
  for (const linha of linhas) {
    const info = lidos.get(linha.auto);
    if (!info) continue;
    blocos.push(
      montarMensagemMulta({
        placa: linha.placa,
        marcaModelo: veiculos.get(linha.placa)?.marca ?? linha.marca,
        parceiro: linha.sheet,
        auto: linha.auto,
        descricao: linha.descricao,
        dataOcorrencia: linha.dataOcorrencia,
        dataHoraDetran: dataHoraDetran(linha.placa, linha.auto),
        local: linha.local,
        valor: linha.valor,
        realInfrator: info.realInfrator === SEM_INDICACAO ? SEM_INDICACAO : nomeProprio(info.realInfrator),
        situacao: info.situacao,
        limiteIndicacao: linha.prazoIndicacao || null,
      }),
    );
  }
  if (blocos.length === 0) return "";
  return `*Detalhes Indicação Real infrator - consulta ${dataDeHoje()}*\n\n` + blocos.join("\n\n\n") + "\n";
}

/** Gera as duas mensagens (resumo e detalhes), mostra e salva em relatorios/_tmp. */
function gerarMensagens(
  linhas: Linha[],
  lidos: Map<string, Infracao>,
  veiculos: Map<string, Veiculo>,
  frota: FrotaCarregada,
): void {
  // Parceiro vem da frota (API). Cópia só para as mensagens: a gravação usa a aba original.
  const comParceiro = linhas.map((l) => ({ ...l, sheet: parceiroDaLinha(l, frota) }));
  const resumo = montarResumo(comParceiro, lidos, veiculos);
  const detalhes = montarDetalhes(comParceiro, lidos, veiculos);
  fs.mkdirSync(path.dirname(ARQ_RESUMO), { recursive: true });
  fs.writeFileSync(ARQ_RESUMO, resumo, "utf8");
  console.log(`\n--- Mensagem 1: resumo (salva em ${ARQ_RESUMO}) ---\n\n${resumo}`);
  if (detalhes) {
    fs.writeFileSync(ARQ_DETALHES, detalhes, "utf8");
    console.log(`--- Mensagem 2: detalhes (salva em ${ARQ_DETALHES}) ---\n\n${detalhes}`);
  }
}

/** Lê --conta (ana | empresa | felipe | regiane) e --app (web | mobile). Sem parâmetro: todas, pela web. */
function lerPlano(args: string[]): Plano {
  const valor = (flag: string): string | null => {
    const i = args.indexOf(flag);
    if (i < 0) return null;
    const v = (args[i + 1] ?? "").trim().toLowerCase();
    if (!v || v.startsWith("--")) throw new Error(`Informe um valor para ${flag}.`);
    return v;
  };
  const conta = valor("--conta");
  const app = valor("--app") ?? "web";
  if (conta && !(conta in CONTAS)) {
    throw new Error(`--conta inválida: "${conta}". Use: ${Object.keys(CONTAS).join(", ")}.`);
  }
  if (app !== "web" && app !== "mobile") throw new Error(`--app inválido: "${app}". Use: web ou mobile.`);
  if (app === "mobile" && !conta) {
    throw new Error("--app mobile precisa de --conta: o celular está logado em uma conta só.");
  }
  return {
    contas: conta ? [CONTAS[conta]!] : [1, 2, 3, 4],
    app,
  };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  carregarEnvDoUsuario([...ENV_API]);
  const dryRun = args.includes("--dry-run");
  const plano = lerPlano(args);
  const placaIdx = args.indexOf("--placa");
  const placaFiltro =
    placaIdx >= 0 ? String(args[placaIdx + 1] ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "") : "";
  const planilhaIdx = args.indexOf("--planilha");
  const arquivo = planilhaIdx >= 0 ? path.resolve(args[planilhaIdx + 1] ?? "") : PLANILHA_PADRAO;
  if (!fs.existsSync(arquivo)) {
    throw new Error(`Planilha não encontrada (Drive desligado?): ${arquivo}`);
  }

  let linhas = await lerLinhas(arquivo);
  if (placaFiltro) linhas = linhas.filter((l) => l.placa === placaFiltro);
  // Frota, veículos e parceiros vêm da API; a planilha de contrato é só fallback.
  const frota = await carregarFrota();
  console.log(
    `Frota: ${frota.veiculos.size} veículo(s) pela ${frota.fonte === "api" ? "API Lanza" : "planilha de contrato (fallback)"}.`,
  );
  if (frota.aviso) console.log(`  ${frota.aviso}`);
  // Só veículos ativos de locação entram na consulta. Fora da API, inativos, venda e particular: ignorados.
  const ignoradas = [...new Set(linhas.filter((l) => !consultavel(frotaDaPlaca(frota, l.placa))).map((l) => l.placa))];
  if (ignoradas.length) {
    console.log(`Ignoradas (fora da frota, inativas, venda ou particular): ${ignoradas.join(", ")}`);
  }
  linhas = linhas.filter((l) => consultavel(frotaDaPlaca(frota, l.placa)));
  const veiculos = agruparVeiculos(linhas);
  for (const [placa, v] of veiculos) v.marca = frotaDaPlaca(frota, placa)?.marca || v.marca;
  if (veiculos.size === 0) throw new Error("Nenhuma multa de veículo da frota na planilha.");

  if (args.includes("--so-planilha")) {
    // Sem SENATRAN e sem gravar: usa o que já está nas colunas K e L da planilha.
    const lidosPlanilha = new Map<string, Infracao>();
    for (const l of linhas) {
      if (!l.realAntes) continue;
      lidosPlanilha.set(l.auto, {
        placa: l.placa,
        realInfrator: l.realAntes,
        situacao: l.situacaoAntes || null,
        lidoEm: "",
      });
    }
    console.log(
      `Mensagens só com a planilha: ${lidosPlanilha.size} de ${linhas.length} multa(s) com real infrator preenchido.`,
    );
    gerarMensagens(linhas, lidosPlanilha, veiculos, frota);
    return;
  }

  if (args.includes("--so-prazo")) {
    // Sem login: só atualiza o que o próprio prazo da planilha já decide.
    const atualizacoes = atualizacoesPorPrazoVencido(
      linhas.filter((l) => veiculos.has(l.placa)),
      args.includes("--indicacao-vazia-como-nao"),
    );
    imprimir(atualizacoes);
    if (atualizacoes.length === 0) {
      console.log("Nenhuma linha com prazo vencido e sem indicação para atualizar.");
      return;
    }
    if (dryRun) {
      console.log("\n(DRY-RUN — nada gravado. Rode sem --dry-run para aplicar.)");
      return;
    }
    gravarPlanilha(arquivo, atualizacoes);
    console.log(`Gravado: ${arquivo}`);
    await enviarParaApi(atualizacoes);
    return;
  }
  console.log(`Multas na planilha: ${linhas.length} em ${veiculos.size} veículo(s).`);

  if (dryRun) console.log("DRY-RUN: consulta no SENATRAN e mensagens. Nada gravado na planilha nem na API.");
  const lido = await consultarContas(veiculos, linhas, arquivo, !dryRun, plano);
  gravarCache(lido.lidos);
  const lidos = fs.existsSync(CACHE) ? lerCache() : lido.lidos;
  console.log(`Lidas nesta execução: ${lido.lidos.size}. Sem leitura: ${lido.fora.length} veículo(s).`);
  if (lido.fora.length) {
    console.log(`Ainda sem leitura (entre de novo com o possuidor): ${lido.fora.join(", ")}`);
  }

  gerarMensagens(linhas, lidos, veiculos, frota);
  const atualizacoes = montarAtualizacoes(linhas, lidos);
  imprimir(atualizacoes);
  if (atualizacoes.length === 0) {
    console.log("Nenhuma linha mudou.");
    return;
  }
  if (dryRun) {
    console.log("\n(DRY-RUN — nada gravado. Rode sem --dry-run para aplicar.)");
    return;
  }
  gravarPlanilha(arquivo, atualizacoes);
  console.log(`Gravado: ${arquivo}`);
  await enviarParaApi(atualizacoes);
}

/** Grava na planilha o que já foi lido até aqui. Uma falha não derruba a execução. */
async function gravarParcial(linhas: Linha[], lidos: Map<string, Infracao>, arquivo: string): Promise<void> {
  const atualizacoes = montarAtualizacoes(linhas, lidos);
  if (atualizacoes.length === 0) return;
  try {
    gravarPlanilha(arquivo, atualizacoes);
    console.log(`Planilha gravada até aqui: ${atualizacoes.length} alteração(ões).`);
    await enviarParaApi(atualizacoes);
  } catch (e) {
    console.error(`Não gravei na planilha agora (será tentado de novo ao final): ${e instanceof Error ? e.message : String(e)}`);
  }
}

/**
 * Fecha só o Chrome do SENATRAN (porta 9333, perfil lanza_chrome_senatran).
 * Não mexe no navegador normal do usuário.
 */
async function fecharNavegador(): Promise<void> {
  try {
    const r = await fetchLocal(`http://127.0.0.1:${PORT}/json/version`);
    if (!r.ok) return;
    const v = (await r.json()) as { webSocketDebuggerUrl?: string };
    if (!v.webSocketDebuggerUrl) return;
    await new Promise<void>((resolve) => {
      const ws = new WebSocket(v.webSocketDebuggerUrl!);
      ws.once("error", () => resolve());
      ws.once("open", () => {
        ws.send(JSON.stringify({ id: 1, method: "Browser.close" }));
        setTimeout(() => {
          ws.close();
          resolve();
        }, 1000);
      });
    });
    console.log("Navegador do SENATRAN fechado.");
  } catch {
    /* já estava fechado */
  }
}

main()
  .catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exitCode = 1;
  })
  .finally(() => fecharNavegador());
