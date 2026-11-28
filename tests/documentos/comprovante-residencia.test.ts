/**
 * Leitura do comprovante de residência: PDF com texto, JPEG (OCR) e PDF escaneado.
 * Cada teste confere todos os campos que a leitura devolve.
 *
 * O OCR em português (Tesseract) não reconhece o "@" (lê "Q", "&", "©" ou "(g"). O leitor
 * reconstrói o e-mail só quando o domínio é comum (gmail.com, hotmail.com...) e há um desses
 * símbolos no lugar do "@"; nos outros casos prefere não preencher a inventar.
 *
 * Rodar: npm run test:documentos
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseComprovanteText } from "../../src/lib/documentosParse.js";
import { COMPROVANTE } from "./documentos.js";
import { gerarJpegTexto, gerarPdfComJpeg, gerarPdfTexto } from "./fixtures.js";
import { lerDocumento, semAvisos, TIMEOUT_OCR_MS } from "./helpers.js";

function textoComEmail(linhaEmail: string): string {
  return COMPROVANTE.linhas.map((l) => (l.startsWith("E-mail:") ? linhaEmail : l)).join("\n");
}

describe("leitura do comprovante de residência", () => {
  it("PDF com texto: lê todos os campos", async () => {
    const r = await lerDocumento("comprovante-residencia", "comprovante.pdf", gerarPdfTexto(COMPROVANTE.linhas));

    assert.deepStrictEqual(semAvisos(r.campos), COMPROVANTE.esperado);
    assert.deepStrictEqual(r.avisos, [], "PDF com texto não deve gerar avisos");
  });

  it("JPEG: lê todos os campos por OCR", { timeout: TIMEOUT_OCR_MS }, async () => {
    const r = await lerDocumento("comprovante-residencia", "comprovante.jpg", await gerarJpegTexto(COMPROVANTE.linhas));

    assert.deepStrictEqual(semAvisos(r.campos), COMPROVANTE.esperado);
    assert.ok(r.avisos.some((a) => /OCR/.test(a)), "deve informar que a leitura foi por OCR");
  });

  it("PDF escaneado (JPEG embutido): lê todos os campos por OCR", { timeout: TIMEOUT_OCR_MS }, async () => {
    const pdf = await gerarPdfComJpeg(await gerarJpegTexto(COMPROVANTE.linhas));
    const r = await lerDocumento("comprovante-residencia", "comprovante-escaneado.pdf", pdf);

    assert.deepStrictEqual(semAvisos(r.campos), COMPROVANTE.esperado);
    assert.ok(r.avisos.some((a) => /OCR/.test(a)), "deve informar que a leitura foi por OCR");
  });

  describe("e-mail com o @ lido errado pelo OCR", () => {
    for (const linha of [
      "E-mail: joao.pereira&Qgmail.com",
      "E-mail: joao.pereiraQgmail.com",
      "E-mail: joao.pereira(ggmail.com",
      "E-mail: joao.pereira©gmail.com",
    ]) {
      it(`reconstrói: ${linha}`, () => {
        const r = parseComprovanteText(textoComEmail(linha));

        assert.equal(r.email, "joao.pereira@gmail.com");
        assert.ok(r.avisos.some((a) => /E-mail reconstruído/.test(a)), "deve avisar para conferir");
      });
    }

    for (const linha of [
      "E-mail: joao.pereiraQgexemplo.com.br", // domínio incomum: ambíguo, não inventa
      "E-mail: joao.pereiragmail.com", // sem símbolo no lugar do @: não dá para separar com segurança
    ]) {
      it(`não inventa: ${linha}`, () => {
        const r = parseComprovanteText(textoComEmail(linha));

        assert.equal(r.email, undefined);
      });
    }
  });
});
