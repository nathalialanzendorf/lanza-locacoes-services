import { lerDocumentoUpload, type DocTipoUpload } from "../../src/lib/documentosParse.js";

/** OCR do Tesseract (WASM) é lento na primeira leitura: carrega o idioma e o motor. */
export const TIMEOUT_OCR_MS = 120_000;

/** Lê o arquivo pelo mesmo caminho do upload da API (`lerDocumentoUpload`). */
export async function lerDocumento(tipo: DocTipoUpload, nomeArquivo: string, conteudo: Buffer) {
  return lerDocumentoUpload({
    tipo,
    nomeArquivo,
    conteudoBase64: conteudo.toString("base64"),
  });
}

/** Campos lidos sem a lista de avisos (os avisos são conferidos à parte). */
export function semAvisos<T extends { avisos?: unknown }>(campos: T): Omit<T, "avisos"> {
  const { avisos: _avisos, ...resto } = campos;
  return resto;
}
