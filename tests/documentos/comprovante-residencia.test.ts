/**
 * Leitura do comprovante de residência: PDF com texto, JPEG (OCR) e PDF escaneado.
 * Cada teste confere todos os campos que a leitura devolve.
 *
 * O e-mail só é lido no PDF com texto: o OCR em português (Tesseract) não reconhece o "@"
 * (lê "Q", "&", "t" ou "(g"). Por isso o e-mail por OCR fica num teste `todo` à parte.
 *
 * Rodar: npm run test:documentos
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { COMPROVANTE } from "./documentos.js";
import { gerarJpegTexto, gerarPdfComJpeg, gerarPdfTexto } from "./fixtures.js";
import { lerDocumento, semAvisos, TIMEOUT_OCR_MS } from "./helpers.js";

const { email, ...ESPERADO_SEM_EMAIL } = COMPROVANTE.esperado;

describe("leitura do comprovante de residência", () => {
  it("PDF com texto: lê todos os campos", async () => {
    const r = await lerDocumento("comprovante-residencia", "comprovante.pdf", gerarPdfTexto(COMPROVANTE.linhas));

    assert.deepStrictEqual(semAvisos(r.campos), COMPROVANTE.esperado);
    assert.deepStrictEqual(r.avisos, [], "PDF com texto não deve gerar avisos");
  });

  it("JPEG: lê todos os campos por OCR (exceto e-mail)", { timeout: TIMEOUT_OCR_MS }, async () => {
    const r = await lerDocumento("comprovante-residencia", "comprovante.jpg", await gerarJpegTexto(COMPROVANTE.linhas));

    assert.deepStrictEqual(semAvisos(r.campos), ESPERADO_SEM_EMAIL);
    assert.ok(r.avisos.some((a) => /OCR/.test(a)), "deve informar que a leitura foi por OCR");
  });

  it("PDF escaneado (JPEG embutido): lê todos os campos por OCR (exceto e-mail)", { timeout: TIMEOUT_OCR_MS }, async () => {
    const pdf = await gerarPdfComJpeg(await gerarJpegTexto(COMPROVANTE.linhas));
    const r = await lerDocumento("comprovante-residencia", "comprovante-escaneado.pdf", pdf);

    assert.deepStrictEqual(semAvisos(r.campos), ESPERADO_SEM_EMAIL);
    assert.ok(r.avisos.some((a) => /OCR/.test(a)), "deve informar que a leitura foi por OCR");
  });

  it(
    "JPEG: lê o e-mail por OCR",
    { todo: 'O OCR em português não reconhece o "@" do e-mail.', timeout: TIMEOUT_OCR_MS },
    async () => {
      const r = await lerDocumento("comprovante-residencia", "comprovante.jpg", await gerarJpegTexto(COMPROVANTE.linhas));

      assert.equal((r.campos as { email?: string }).email, email);
    },
  );
});
