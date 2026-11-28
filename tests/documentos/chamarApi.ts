/**
 * Chama o endpoint da API (POST /api/importacoes/documento/ler) com os mesmos documentos fictícios
 * dos testes (CNH, CRLV, comprovante de residência; PDF, JPEG e PDF escaneado) e confere os campos.
 *
 * Servidor local:  npm run api:start   (porta 3100)
 * Rodar:           npx tsx tests/documentos/chamarApi.ts [url-da-api]
 * Auth (opcional): LANZA_BEARER_TOKEN ou LANZA_API_KEY no ambiente.
 */
import assert from "node:assert/strict";

import { CNH, COMPROVANTE, CRLV } from "./documentos.js";
import { gerarJpegTexto, gerarPdfComJpeg, gerarPdfTexto } from "./fixtures.js";

const base = (process.argv[2] ?? process.env.LANZA_API_URL ?? "http://127.0.0.1:3100").replace(/\/+$/, "");

type Caso = { doc: string; tipo: string; formato: string; arquivo: string; conteudo: Buffer; esperado: unknown };

const { email: _email, ...comprovanteSemEmail } = COMPROVANTE.esperado;

async function casos(): Promise<Caso[]> {
  const docs = [
    { doc: "CNH", tipo: "cnh", linhas: CNH.linhas, esperado: CNH.esperado, ocr: CNH.esperado },
    { doc: "CRLV", tipo: "crlv", linhas: CRLV.linhas, esperado: CRLV.esperado, ocr: CRLV.esperado },
    {
      doc: "Comprovante",
      tipo: "comprovante-residencia",
      linhas: COMPROVANTE.linhas,
      esperado: COMPROVANTE.esperado,
      ocr: comprovanteSemEmail,
    },
  ];
  const out: Caso[] = [];
  for (const d of docs) {
    const jpeg = await gerarJpegTexto(d.linhas);
    out.push(
      { doc: d.doc, tipo: d.tipo, formato: "PDF", arquivo: "doc.pdf", conteudo: gerarPdfTexto(d.linhas), esperado: d.esperado },
      { doc: d.doc, tipo: d.tipo, formato: "JPEG", arquivo: "doc.jpg", conteudo: jpeg, esperado: d.ocr },
      { doc: d.doc, tipo: d.tipo, formato: "PDF escaneado", arquivo: "doc-escaneado.pdf", conteudo: await gerarPdfComJpeg(jpeg), esperado: d.ocr },
    );
  }
  return out;
}

function cabecalhos(): Record<string, string> {
  const h: Record<string, string> = { "Content-Type": "application/json", Accept: "application/json" };
  if (process.env.LANZA_BEARER_TOKEN) h.Authorization = `Bearer ${process.env.LANZA_BEARER_TOKEN}`;
  else if (process.env.LANZA_API_KEY) h["X-API-Key"] = process.env.LANZA_API_KEY;
  return h;
}

async function main(): Promise<void> {
  console.log(`API: ${base}/api/importacoes/documento/ler\n`);
  let falhas = 0;

  for (const c of await casos()) {
    const rotulo = `${c.doc.padEnd(11)} ${c.formato.padEnd(13)}`;
    const t0 = Date.now();
    try {
      const res = await fetch(`${base}/api/importacoes/documento/ler`, {
        method: "POST",
        headers: cabecalhos(),
        body: JSON.stringify({ tipo: c.tipo, nomeArquivo: c.arquivo, conteudoBase64: c.conteudo.toString("base64") }),
      });
      const corpo = (await res.json()) as { data?: { campos?: Record<string, unknown>; avisos?: string[] }; error?: string };
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${corpo.error ?? JSON.stringify(corpo)}`);

      const { avisos: _a, ...campos } = corpo.data?.campos ?? {};
      assert.deepStrictEqual(campos, c.esperado);
      console.log(`OK     ${rotulo} ${Date.now() - t0} ms`);
    } catch (e) {
      falhas++;
      const msg = e instanceof assert.AssertionError ? `campos diferentes do esperado\n${e.message}` : String(e);
      console.log(`FALHA  ${rotulo} ${Date.now() - t0} ms\n${msg.split("\n").map((l) => "         " + l).join("\n")}`);
    }
  }

  console.log(`\n${falhas === 0 ? "Todos os casos passaram." : `${falhas} caso(s) com falha.`}`);
  process.exitCode = falhas === 0 ? 0 : 1;
}

void main();
