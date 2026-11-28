/**
 * Leitura da CNH: PDF com texto, JPEG (OCR) e PDF escaneado (JPEG embutido, como a CNH-e).
 * Cada teste confere todos os campos que a leitura devolve.
 *
 * Rodar: npm run test:documentos
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { CNH } from "./documentos.js";
import { gerarJpegTexto, gerarPdfComJpeg, gerarPdfTexto } from "./fixtures.js";
import { lerDocumento, semAvisos, TIMEOUT_OCR_MS } from "./helpers.js";

describe("leitura da CNH", () => {
  it("PDF com texto: lê todos os campos", async () => {
    const r = await lerDocumento("cnh", "cnh.pdf", gerarPdfTexto(CNH.linhas));

    assert.deepStrictEqual(semAvisos(r.campos), CNH.esperado);
    assert.deepStrictEqual(r.avisos, [], "PDF com texto não deve gerar avisos");
  });

  it("registro com dígito verificador inválido não é preenchido", async () => {
    const linhas = CNH.linhas.map((l) => l.replace("04283957647", "04283957610"));
    const r = await lerDocumento("cnh", "cnh.pdf", gerarPdfTexto(linhas));

    const cnhEsperada: Partial<typeof CNH.esperado.cnh> = { ...CNH.esperado.cnh };
    delete cnhEsperada.numeroRegistro;
    assert.deepStrictEqual(semAvisos(r.campos), { ...CNH.esperado, cnh: cnhEsperada });
    assert.ok(r.avisos.some((a) => /registro da CNH não confere/.test(a)), "deve avisar que o registro não confere");
  });

  it("JPEG: lê todos os campos por OCR", { timeout: TIMEOUT_OCR_MS }, async () => {
    const r = await lerDocumento("cnh", "cnh.jpg", await gerarJpegTexto(CNH.linhas));

    assert.deepStrictEqual(semAvisos(r.campos), CNH.esperado);
    assert.ok(r.avisos.some((a) => /OCR/.test(a)), "deve informar que a leitura foi por OCR");
  });

  it("PDF escaneado (JPEG embutido): lê todos os campos por OCR", { timeout: TIMEOUT_OCR_MS }, async () => {
    const pdf = await gerarPdfComJpeg(await gerarJpegTexto(CNH.linhas));
    const r = await lerDocumento("cnh", "cnh-e.pdf", pdf);

    assert.deepStrictEqual(semAvisos(r.campos), CNH.esperado);
    assert.ok(r.avisos.some((a) => /OCR/.test(a)), "deve informar que a leitura foi por OCR");
  });
});
