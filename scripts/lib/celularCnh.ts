/**
 * Leitura de real infrator pelo app CNH Digital no celular (ADB por wi-fi).
 *
 * Só leitura: abre Infrações > Por Veículo > veículo > multa e lê o banner
 * "Indicação de real infrator ..." e o "Nome do real infrator".
 * Não toca em "Real Infrator" nem em nenhum botão de indicação.
 *
 * O celular precisa estar logado na conta pedida (o nome aparece na tela inicial).
 */
import { spawnSync } from "node:child_process";

const REMOTO_XML = "/sdcard/lanza-cnh-ui.xml";

export type NoTela = {
  texto: string;
  x: number;
  y: number;
};

export type LeituraCelular = {
  secao: boolean;
  nome: string | null;
  status: string | null;
};

export type LeituraVeiculoCelular = {
  achou: boolean;
  lidos: Map<string, LeituraCelular>;
  naoListados: string[];
};

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function adb(args: string[]): string {
  const r = spawnSync("adb", args, { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
  if (r.status !== 0) {
    throw new Error(`adb falhou (${args.join(" ")}): ${(r.stderr || r.stdout || "").trim()}`);
  }
  return r.stdout;
}

function decodificar(s: string): string {
  return s
    .replace(/&#10;/g, "\n")
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

/** Lê a tela atual do celular: textos (content-desc ou text) com o centro de cada elemento. */
export function lerTela(): NoTela[] {
  adb(["shell", "uiautomator", "dump", REMOTO_XML]);
  const xml = adb(["exec-out", "cat", REMOTO_XML]);
  const nos: NoTela[] = [];
  for (const m of xml.matchAll(/<node\b([^>]*)>/g)) {
    const attrs = new Map<string, string>();
    for (const a of m[1].matchAll(/([\w-]+)="([^"]*)"/g)) attrs.set(a[1], decodificar(a[2]));
    const texto = (attrs.get("content-desc") || attrs.get("text") || "").trim();
    const b = /\[(\d+),(\d+)\]\[(\d+),(\d+)\]/.exec(attrs.get("bounds") ?? "");
    if (!texto || !b) continue;
    nos.push({
      texto,
      x: Math.round((Number(b[1]) + Number(b[3])) / 2),
      y: Math.round((Number(b[2]) + Number(b[4])) / 2),
    });
  }
  return nos;
}

function tocar(no: NoTela): void {
  adb(["shell", "input", "tap", String(no.x), String(no.y)]);
}

function voltar(): void {
  adb(["shell", "input", "keyevent", "4"]);
}

function deslizarParaBaixo(): void {
  adb(["shell", "input", "swipe", "610", "2000", "610", "900", "400"]);
}

async function esperarTela(
  pronta: (tela: NoTela[]) => boolean,
  ms: number,
): Promise<NoTela[] | null> {
  const fim = Date.now() + ms;
  while (Date.now() < fim) {
    const tela = lerTela();
    if (pronta(tela)) return tela;
    await sleep(1000);
  }
  return null;
}

const ehHome = (tela: NoTela[]): boolean =>
  tela.some((n) => n.texto.includes("Visualize e pague infrações")) &&
  tela.some((n) => n.texto.startsWith("CONDUTOR"));

const ehListaVeiculos = (tela: NoTela[]): boolean =>
  tela.some((n) => n.texto.startsWith("Veículos atuais de minha propriedade")) ||
  tela.some((n) => n.texto.startsWith("Veículos de minha propriedade"));

const ehListaMultas = (tela: NoTela[]): boolean =>
  tela.some((n) => n.texto.startsWith("Filtro ativo"));

/** Volta até a tela inicial do CNH Digital. Falso se não achar. */
export async function irParaHome(): Promise<boolean> {
  for (let i = 0; i < 8; i++) {
    if (ehHome(lerTela())) return true;
    voltar();
    await sleep(1500);
  }
  return ehHome(lerTela());
}

/** Nome da conta que está logada no celular (aparece na tela inicial). */
export function nomeContaNoCelular(): string | null {
  const tela = lerTela();
  if (!ehHome(tela)) return null;
  // Na tela inicial, o nome da conta é o primeiro texto em maiúsculas antes dos cards.
  const achou = tela.find((n) => /^[A-ZÀ-Ú][A-ZÀ-Ú ]{1,40}$/.test(n.texto) && n.texto.length > 1);
  return achou?.texto ?? null;
}

/** Vai da tela inicial até "Infrações > Por Veículo". */
async function abrirPorVeiculo(): Promise<boolean> {
  let tela = lerTela();
  if (ehListaVeiculos(tela)) return true;
  if (!ehHome(tela)) return false;
  const infracoes = tela.find((n) => n.texto.startsWith("INFRAÇÕES"));
  if (!infracoes) return false;
  tocar(infracoes);
  tela = (await esperarTela((t) => t.some((n) => n.texto.startsWith("Por Veículo")) || t.some((n) => n.texto.startsWith("Por Infrator")), 10000)) ?? [];
  const porVeiculo = tela.find((n) => n.texto.startsWith("Por Veículo"));
  if (!porVeiculo) return false;
  tocar(porVeiculo);
  return (await esperarTela(ehListaVeiculos, 10000)) !== null;
}

/** Garante a tela "Infrações > Por Veículo" (lista de veículos). */
async function voltarListaVeiculos(): Promise<boolean> {
  for (let i = 0; i < 4; i++) {
    if (ehListaVeiculos(lerTela())) return true;
    voltar();
    await sleep(1500);
  }
  return ehListaVeiculos(lerTela());
}

const CAMPO_AUTO = "Auto de Infração";

/** Lê o banner e o nome do real infrator do detalhe aberto. Null se não há indicação visível. */
function lerDetalheCelular(auto: string): LeituraCelular | null {
  const tela = lerTela();
  const idxAuto = tela.findIndex((n) => n.texto === CAMPO_AUTO);
  const valorAuto = idxAuto >= 0 ? tela[idxAuto + 1]?.texto : undefined;
  if (valorAuto !== auto) return null;

  const banner = tela.find((n) => /^Indicação de real infrator/i.test(n.texto));
  if (!banner) return null;
  const idxNome = tela.findIndex((n) => n.texto === "Nome do real infrator");
  const nome = idxNome >= 0 ? (tela[idxNome + 1]?.texto ?? null) : null;

  const resto = banner.texto.replace(/^Indicação de real infrator\s*/i, "").trim().toLowerCase();
  const status =
    resto === "aceita" || resto === "aceito"
      ? "Real infrator indicado e confirmado"
      : `Real infrator indicado e ${resto}`;
  return { secao: true, nome, status };
}

/**
 * Lê as multas de uma placa pelo app. Assume o celular na lista de veículos
 * (ou na tela inicial). Não grava nada.
 */
export async function lerVeiculoCelular(placa: string, autos: string[]): Promise<LeituraVeiculoCelular> {
  const vazio: LeituraVeiculoCelular = { achou: false, lidos: new Map(), naoListados: [] };
  if (!(await abrirPorVeiculo())) return vazio;

  const alternativas = [placa, ...(placa === "QHD7098" ? ["QHD7A98"] : [])];
  const cartao = lerTela().find((n) => alternativas.some((p) => n.texto.includes(`Placa: ${p}`)));
  if (!cartao) return vazio;
  tocar(cartao);
  const lista = await esperarTela(ehListaMultas, 15000);
  if (!lista) {
    await voltarListaVeiculos();
    return vazio;
  }

  const lidos = new Map<string, LeituraCelular>();
  const naoListados: string[] = [];
  for (const auto of autos) {
    let cartaoAuto: NoTela | undefined;
    for (let rolagem = 0; rolagem < 4 && !cartaoAuto; rolagem++) {
      cartaoAuto = lerTela().find((n) => n.texto.includes(CAMPO_AUTO) && n.texto.includes(auto));
      if (!cartaoAuto) deslizarParaBaixo();
      await sleep(800);
    }
    if (!cartaoAuto) {
      naoListados.push(auto);
      continue;
    }
    tocar(cartaoAuto);
    const detalhe = await esperarTela((t) => t.some((n) => n.texto === CAMPO_AUTO), 12000);
    const leitura = detalhe ? lerDetalheCelular(auto) : null;
    if (leitura) lidos.set(auto, leitura);
    else naoListados.push(auto);
    voltar();
    await esperarTela(ehListaMultas, 8000);
  }
  await voltarListaVeiculos();
  return { achou: true, lidos, naoListados };
}
