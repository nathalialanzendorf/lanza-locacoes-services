import pdfParse from "pdf-parse";

/**
 * Lê o texto de um PDF.
 *
 * O pdf.js embutido no `pdf-parse` falha com "bad XRef entry" em vários PDFs válidos quando recebe
 * um `Buffer` do Node (pool interno / byteOffset). Com um `Uint8Array` próprio a leitura funciona.
 */
export function pdfParseUint8(buffer: Buffer) {
  return pdfParse(new Uint8Array(buffer) as unknown as Buffer);
}
