/**
 * Passo 2 de 2 — pede o código SMS no terminal, verifica e guarda o token.
 *
 *   npx tsx scripts/sigapayPixVerificarCodigo.ts
 *
 * Lê o id gravado por sigapayPixSolicitarCodigo.ts, pergunta o código,
 * chama /regularization-pix-verify e guarda token e cookies no estado.
 *
 * Opcional, para enviar com o token depois da verificação:
 *   SIGAPAY_PIX_AVISOS_PATH=/rota/da/listagem   (GET, com ?placa=)
 * Sem essa variável, o envio é pulado.
 */
import readline from "node:readline/promises";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stdin as input, stdout as output } from "node:process";

import {
  SIGAPAY_PIX_API_BASE,
  verificarCodigoPixComCabecalhos,
} from "../src/lib/sigapay/pixRegularizacao.js";
import { fetchWithTimeout } from "../src/lib/httpTimeout.js";
import { compactPlaca } from "../src/lib/placa.js";
import { ESTADO_FILE, gravarEstado, lerEstado } from "./lib/sigapayPixEstado.js";

const args = process.argv.slice(2);

if (args.includes("-h") || args.includes("--help")) {
  console.log(`sigapayPixVerificarCodigo

Pede o código SMS, verifica o id de ${ESTADO_FILE} e guarda o token.
Para enviar com o token depois: SIGAPAY_PIX_AVISOS_PATH=/rota`);
  process.exit(0);
}

/** Acha o primeiro array de itens no corpo (aceita data/itens/avisos/etc.). */
function pickItens(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (raw && typeof raw === "object") {
    for (const v of Object.values(raw as Record<string, unknown>)) {
      if (Array.isArray(v)) return v;
    }
  }
  return [];
}

/** Procura campos com nome de token e valor string. Devolve o caminho e o valor. */
function acharTokens(
  obj: unknown,
  prefixo = "",
  out: { chave: string; valor: string }[] = [],
): { chave: string; valor: string }[] {
  if (!obj || typeof obj !== "object") return out;
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const caminho = prefixo ? `${prefixo}.${k}` : k;
    if (typeof v === "string" && /token|jwt|bearer|access/i.test(k) && v.length >= 16) {
      out.push({ chave: caminho, valor: v });
    } else if (v && typeof v === "object") {
      acharTokens(v, caminho, out);
    }
  }
  return out;
}

async function enviarComToken(
  path: string,
  placa: string,
  token: string | undefined,
  cookies: string[],
): Promise<void> {
  const base = path.startsWith("http") ? path : `${SIGAPAY_PIX_API_BASE}${path.startsWith("/") ? path : `/${path}`}`;
  const url = new URL(base);
  url.searchParams.set("placa", compactPlaca(placa));

  const headers: Record<string, string> = { Accept: "application/json" };
  if (token) headers.Authorization = token.startsWith("Bearer ") ? token : `Bearer ${token}`;
  const cookie = cookies.map((c) => c.split(";")[0]).filter(Boolean).join("; ");
  if (cookie) headers.Cookie = cookie;

  console.log(`\nEnviando com o token para ${url.pathname}…`);
  const r = await fetchWithTimeout(url.toString(), { method: "GET", headers });
  const text = await r.text();
  console.log(`HTTP ${r.status}`);
  console.log(text.slice(0, 800));
}

async function main(): Promise<void> {
  const estado = lerEstado();
  console.log(`Placa ${estado.placa} | telefone ${estado.phone} | id ${estado.id}`);

  const rl = readline.createInterface({ input, output });
  const code = (await rl.question("Digite o código SMS: ")).trim();
  rl.close();

  if (!code) {
    console.error("Código vazio.");
    process.exitCode = 1;
    return;
  }

  const r = await verificarCodigoPixComCabecalhos(estado.id, code);
  const tokens = acharTokens(r.raw);
  const token = tokens[0]?.valor ?? (r.authorization || undefined);

  gravarEstado({
    ...estado,
    verificadoEm: new Date().toISOString(),
    token,
    tokenChaves: [
      ...tokens.map((t) => t.chave),
      ...(r.authorization ? ["header:authorization"] : []),
    ],
    setCookie: r.setCookie,
    authorization: r.authorization,
  });

  console.log("\nVerificação OK.");

  // Guarda o corpo bruto só em arquivo local (contém dados de débito) e mostra só os nomes dos campos.
  const respostaPath = join(tmpdir(), "sigapay_pix_resposta.json");
  writeFileSync(respostaPath, JSON.stringify(r.raw, null, 2), "utf8");
  const itens = pickItens(r.raw);
  console.log(`Corpo bruto gravado em: ${respostaPath}`);
  console.log(`Itens na resposta: ${itens.length}`);
  if (itens[0] && typeof itens[0] === "object") {
    console.log(`Campos do primeiro item: ${Object.keys(itens[0] as object).join(", ")}`);
  }

  console.log(`Cabeçalhos da resposta: ${r.headerNames.join(", ") || "(nenhum)"}`);
  console.log(`Set-Cookie: ${r.setCookie.length} cookie(s) (valores não impressos)`);
  console.log(
    token
      ? `Token encontrado em: ${tokens.length ? tokens.map((t) => t.chave).join(", ") : "header authorization"} (valor não impresso)`
      : "Nenhum token encontrado no corpo nem no cabeçalho Authorization.",
  );
  console.log(`Estado atualizado: ${ESTADO_FILE}`);

  const avisosPath = process.env.SIGAPAY_PIX_AVISOS_PATH?.trim();
  if (avisosPath) {
    await enviarComToken(avisosPath, estado.placa, token, r.setCookie);
  } else {
    console.log("\nEnvio com token pulado: defina SIGAPAY_PIX_AVISOS_PATH para testar a listagem.");
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
});
