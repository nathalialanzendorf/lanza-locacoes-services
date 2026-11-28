// TEMPORÁRIO: abre o portal SENATRAN numa janela Playwright (Chrome instalado) para login manual.
// Fica aberta até ser fechada pelo usuário ou pelo tempo limite (60 min).
import { chromium } from "playwright-core";
import os from "node:os";
import path from "node:path";

const perfil = path.join(os.tmpdir(), "lanza_pw_senatran");
const contexto = await chromium.launchPersistentContext(perfil, {
  channel: "chrome",
  headless: false,
  viewport: null,
  args: ["--no-first-run", "--no-default-browser-check", "--disable-popup-blocking"],
});
const pagina = contexto.pages()[0] ?? (await contexto.newPage());
await pagina.goto("https://portalservicos.senatran.serpro.gov.br/#/home", { waitUntil: "domcontentloaded" });
console.log("Janela aberta. Faça o login gov.br na janela do SENATRAN.");

const fim = Date.now() + 60 * 60 * 1000;
contexto.on("close", () => {
  console.log("Janela fechada.");
  process.exit(0);
});
while (Date.now() < fim) await new Promise((r) => setTimeout(r, 5000));
await contexto.close();
