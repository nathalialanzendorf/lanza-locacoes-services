/**
 * Leitura do documento do veículo (CRLV): PDF com texto, JPEG e PDF escaneado.
 * Cada teste confere todos os campos que a leitura devolve.
 *
 * PDF com texto é lido direto; JPEG e PDF escaneado passam por OCR (Tesseract).
 *
 * Rodar: npm run test:documentos
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseCrlvText } from "../../src/lib/documentosParse.js";
import { CRLV } from "./documentos.js";
import { gerarJpegTexto, gerarPdfComJpeg, gerarPdfTexto } from "./fixtures.js";
import { lerDocumento, semAvisos, TIMEOUT_OCR_MS } from "./helpers.js";

describe("leitura do documento do veículo (CRLV)", () => {
  it("PDF com texto: lê todos os campos", async () => {
    const r = await lerDocumento("crlv", "crlv.pdf", gerarPdfTexto(CRLV.linhas));

    assert.deepStrictEqual(semAvisos(r.campos), CRLV.esperado);
    assert.deepStrictEqual(r.avisos, [], "PDF com texto não deve gerar avisos");
  });

  it("JPEG: lê todos os campos por OCR", { timeout: TIMEOUT_OCR_MS }, async () => {
    const r = await lerDocumento("crlv", "crlv.jpg", await gerarJpegTexto(CRLV.linhas));

    assert.deepStrictEqual(semAvisos(r.campos), CRLV.esperado);
  });

  it("PDF escaneado (JPEG embutido): lê todos os campos por OCR", { timeout: TIMEOUT_OCR_MS }, async () => {
    const pdf = await gerarPdfComJpeg(await gerarJpegTexto(CRLV.linhas));
    const r = await lerDocumento("crlv", "crlv-e.pdf", pdf);

    assert.deepStrictEqual(semAvisos(r.campos), CRLV.esperado);
  });

  it("corrige O/I/Q do OCR no chassi e UF em minúsculas", () => {
    const texto = CRLV.linhas
      .map((l) => (l === CRLV.esperado.chassi ? "9BGKS48YODG123456" : l === "SC" ? "Sc" : l))
      .join("\n");
    const r = parseCrlvText(texto);

    assert.equal(r.chassi, CRLV.esperado.chassi);
    assert.equal(r.ufRegistro, "SC");
  });
});
