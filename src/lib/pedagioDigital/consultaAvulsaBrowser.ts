/**
 * Consulta avulsa no pedagiodigital.com via Chrome real (Playwright).
 *
 * O site é Flutter e a API exige o captcha gerado na página. O Chrome visível
 * abre a consulta, informa a placa e devolve o JSON de
 * `/v1/consulta-avulsa` (passagemEm, pracaNome).
 */
import fs from "node:fs";
import path from "node:path";

import { REPO_ROOT } from "../repoRoot.js";
import { compactPlaca } from "../placa.js";
import { extrairPassagens, type PassagemPedagio } from "./passagens.js";

const CACHE_DIR = path.join(REPO_ROOT, ".cache", "pedagio-digital");
const PROFILE_DIR = path.join(CACHE_DIR, "chrome-consulta");
const SITE_URL = "https://pedagiodigital.com/";
const DEFAULT_CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";

type SemNode = {
  role: string;
  text: string;
  checked: string;
  x: number;
  y: number;
  w: number;
  h: number;
};

type AnyContext = {
  pages: () => AnyPage[];
  newPage: () => Promise<AnyPage>;
  close: () => Promise<void>;
  addInitScript: (fn: () => void) => Promise<void>;
};

type AnyPage = {
  goto: (url: string, opts: { waitUntil: string; timeout: number }) => Promise<unknown>;
  waitForSelector: (sel: string, opts: { timeout: number }) => Promise<unknown>;
  waitForTimeout: (ms: number) => Promise<void>;
  evaluate: (expr: string) => Promise<unknown>;
  mouse: { click: (x: number, y: number) => Promise<void> };
  locator: (sel: string) => {
    count: () => Promise<number>;
    last: () => { fill: (value: string) => Promise<void> };
  };
  keyboard: { type: (text: string, opts: { delay: number }) => Promise<void> };
  waitForResponse: (
    pred: (res: { url: () => string }) => boolean,
    opts: { timeout: number },
  ) => Promise<{ status: () => number; json: () => Promise<unknown> }>;
  screenshot: (opts: { path: string }) => Promise<unknown>;
};

function chromeExecutable(): string | undefined {
  const env = process.env.PEDAGIO_DIGITAL_CHROME_PATH?.trim();
  if (env && fs.existsSync(env)) return env;
  if (fs.existsSync(DEFAULT_CHROME)) return DEFAULT_CHROME;
  return undefined;
}

const SEMANTICS_EXPR = `(() => {
  const acc = [];
  const stack = [document];
  while (stack.length) {
    const root = stack.pop();
    const nodes = root.querySelectorAll("*");
    for (const el of nodes) {
      if (el.shadowRoot) stack.push(el.shadowRoot);
      if (el.tagName !== "FLT-SEMANTICS") continue;
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) continue;
      acc.push({
        role: el.getAttribute("role") || "",
        text: (el.innerText || el.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 140),
        checked: el.getAttribute("aria-checked") || "",
        x: r.x,
        y: r.y,
        w: r.width,
        h: r.height,
      });
    }
  }
  return acc;
})()`;

async function semantics(page: AnyPage): Promise<SemNode[]> {
  const raw = await page.evaluate(SEMANTICS_EXPR);
  return Array.isArray(raw) ? (raw as SemNode[]) : [];
}

async function clickNode(page: AnyPage, node: SemNode, xBias = 0.5) {
  await page.mouse.click(node.x + node.w * xBias, node.y + node.h / 2);
}

function findButton(nodes: SemNode[], re: RegExp): SemNode | undefined {
  return nodes.find((n) => n.role === "button" && re.test(n.text));
}

async function consultarUma(placa: string): Promise<PassagemPedagio[]> {
  const compact = compactPlaca(placa);
  if (compact.length < 7) throw new Error("Placa inválida.");

  const { chromium } = (await import("playwright-core")) as unknown as {
    chromium: {
      launchPersistentContext: (dir: string, opts: Record<string, unknown>) => Promise<AnyContext>;
    };
  };
  fs.mkdirSync(PROFILE_DIR, { recursive: true });
  const exe = chromeExecutable();
  let context: AnyContext;
  try {
    context = await chromium.launchPersistentContext(PROFILE_DIR, {
      headless: false,
      channel: exe ? undefined : "chrome",
      executablePath: exe,
      viewport: { width: 1280, height: 900 },
      locale: "pt-BR",
      ignoreHTTPSErrors: true,
      args: ["--disable-blink-features=AutomationControlled"],
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/already in use|singleton|profile|lock/i.test(msg)) {
      throw new Error("A janela do Chrome da consulta ainda está aberta. Feche-a e tente de novo.");
    }
    throw new Error("Não foi possível abrir o Chrome para consultar a placa.");
  }

  const page = context.pages()[0] ?? (await context.newPage());
  try {
    await page.goto(SITE_URL, { waitUntil: "domcontentloaded", timeout: 45_000 });
    await page.waitForSelector("flutter-view", { timeout: 30_000 });
    await page.waitForTimeout(1500);
    await page.evaluate(`(() => { document.querySelector("flt-semantics-placeholder")?.click(); })()`);
    await page.waitForTimeout(600);

    let nodes = await semantics(page);
    const continuar = findButton(nodes, /^continuar\b/i);
    if (continuar) {
      await clickNode(page, continuar);
      await page.waitForTimeout(1200);
      nodes = await semantics(page);
    }

    const consultar = findButton(nodes, /consultar placa/i);
    if (!consultar) throw new Error("Não achei «Consultar placa» no site.");
    await clickNode(page, consultar);
    await page.waitForTimeout(1500);

    nodes = await semantics(page);
    const estrangeira = nodes.find((n) => n.role === "switch");
    if (estrangeira?.checked === "true") {
      await clickNode(page, estrangeira);
      await page.waitForTimeout(300);
      nodes = await semantics(page);
    }

    const campo = nodes.find((n) => !n.role && n.w > 200 && n.h >= 40 && n.h <= 60);
    if (!campo) throw new Error("Não achei o campo da placa na consulta avulsa.");
    await clickNode(page, campo);
    await page.waitForTimeout(300);
    const campoTexto = page.locator("textarea, input");
    if (await campoTexto.count()) {
      await campoTexto.last().fill(compact);
    } else {
      await page.keyboard.type(compact, { delay: 50 });
    }
    await page.waitForTimeout(300);

    nodes = await semantics(page);
    for (const box of nodes.filter((n) => n.role === "checkbox" && n.checked !== "true")) {
      await clickNode(page, box, 0.96);
      await page.waitForTimeout(200);
    }

    nodes = await semantics(page);
    const buscar = findButton(nodes, /buscar d[eé]bitos/i);
    if (!buscar) throw new Error("Não achei «Buscar débitos».");

    const resposta = page.waitForResponse(
      (res) => res.url().includes("app.n.pedagiodigital.com") && res.url().includes("consulta-avulsa"),
      { timeout: 30_000 },
    );
    await clickNode(page, buscar);
    const res = await resposta;
    if (res.status() >= 400) {
      throw new Error(`A consulta da placa respondeu ${res.status()}.`);
    }
    const json = await res.json();
    return extrairPassagens(json).filter((p) => p.emAberto);
  } catch (err) {
    await page.screenshot({ path: path.join(CACHE_DIR, "consulta-avulsa-ultima.png") }).catch(() => {});
    if (err instanceof Error && /Timeout/i.test(err.message)) {
      throw new Error("O site não devolveu os débitos a tempo. Tente de novo.");
    }
    throw err;
  } finally {
    await context.close().catch(() => {});
  }
}

let fila: Promise<unknown> = Promise.resolve();

/** Uma consulta por vez: o perfil do Chrome não pode abrir duas janelas juntas. */
export function consultarDebitosAvulsos(placa: string): Promise<PassagemPedagio[]> {
  const run = fila.then(
    () => consultarUma(placa),
    () => consultarUma(placa),
  );
  fila = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}
