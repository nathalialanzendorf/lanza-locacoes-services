import path from "node:path";

import type { Worker } from "tesseract.js";

import { REPO_ROOT } from "./repoRoot.js";
const WORKER_PATH = path.join(REPO_ROOT, "node_modules/tesseract.js/src/worker-script/node/index.js");
const LANG_PATH = path.join(REPO_ROOT, "node_modules/@tesseract.js-data/por/4.0.0_best_int");
const CACHE_PATH =
  process.env.LANZA_OCR_CACHE?.trim() ||
  process.env.TMPDIR ||
  process.env.TEMP ||
  (process.platform === "win32" ? path.join(process.cwd(), "relatorios", "_tmp", "_ocr-cache") : "/tmp");

const OCR_TIMEOUT_MS = Number(process.env.LANZA_OCR_TIMEOUT_MS ?? 30_000);

type TesseractModule = typeof import("tesseract.js");

let tesseractPromise: Promise<TesseractModule> | null = null;
let workerPromise: Promise<Worker> | null = null;

function loadTesseract(): Promise<TesseractModule> {
  if (!tesseractPromise) {
    tesseractPromise = import("tesseract.js");
  }
  return tesseractPromise;
}

function ocrWorkerOptions() {
  return {
    workerPath: WORKER_PATH,
    langPath: LANG_PATH,
    workerBlobURL: false,
    cachePath: CACHE_PATH,
    gzip: true,
  };
}

async function workerPor(): Promise<Worker> {
  if (!workerPromise) {
    workerPromise = (async () => {
      const { createWorker, OEM, PSM } = await loadTesseract();
      const worker = await createWorker("por", OEM.LSTM_ONLY, ocrWorkerOptions());
      await worker.setParameters({
        tessedit_pageseg_mode: PSM.AUTO,
        user_defined_dpi: "300",
      });
      return worker;
    })();
  }
  return workerPromise;
}

/** Pré-carrega WASM + idioma (evita timeout na 1.ª leitura). */
export function warmupOcrWorker(): void {
  void workerPor().catch((err) => {
    console.warn("[lanza] OCR warmup falhou:", err);
  });
}

/**
 * Normaliza a imagem para o OCR. Devolve `null` quando a imagem não decodifica (JPEG corrompido,
 * dados que não são imagem): o Tesseract lança erro assíncrono sem tratamento nesses casos e
 * derrubaria o processo, então a imagem inválida nunca chega a ele.
 * `failOn: "none"` tolera JPEGs com bytes sobrando (comum em imagens extraídas de PDF).
 */
async function prepararImagemOcr(buffer: Buffer): Promise<Buffer | null> {
  let sharp: (typeof import("sharp"))["default"];
  try {
    sharp = (await import("sharp")).default;
  } catch {
    return buffer; // sem sharp: tenta o OCR direto na imagem original
  }
  try {
    return await sharp(buffer, { failOn: "none" })
      .rotate()
      .resize({ width: 1600, withoutEnlargement: true })
      .grayscale()
      .jpeg({ quality: 82, mozjpeg: true })
      .toBuffer();
  } catch {
    return null;
  }
}

async function recognizeComTimeout(worker: Worker, prep: Buffer): Promise<string> {
  const recognizePromise = worker.recognize(prep);
  const timeoutPromise = new Promise<never>((_, reject) => {
    setTimeout(() => reject(new Error("OCR excedeu o tempo limite")), OCR_TIMEOUT_MS);
  });
  const { data } = await Promise.race([recognizePromise, timeoutPromise]);
  return (data.text ?? "").trim();
}

/** OCR em português — documentos escaneados (CNH, comprovante, etc.). */
export async function ocrDocumentoImagem(buffer: Buffer): Promise<string> {
  try {
    const prep = await prepararImagemOcr(buffer);
    if (!prep) return "";
    const worker = await workerPor();
    return await recognizeComTimeout(worker, prep);
  } catch {
    return "";
  }
}

/** Segunda passagem focada em números (CPF, registro CNH) — comum em CNH-e só imagem. */
export async function ocrDocumentoImagemDigitos(buffer: Buffer): Promise<string> {
  try {
    const prep = await prepararImagemOcr(buffer);
    if (!prep) return "";
    const worker = await workerPor();
    const { PSM } = await loadTesseract();
    await worker.setParameters({
      tessedit_pageseg_mode: PSM.SINGLE_BLOCK,
      tessedit_char_whitelist: "0123456789.-/ ",
      user_defined_dpi: "300",
    });
    const text = await recognizeComTimeout(worker, prep);
    await worker.setParameters({
      tessedit_pageseg_mode: PSM.AUTO,
      tessedit_char_whitelist: "",
      user_defined_dpi: "300",
    });
    return text;
  } catch {
    return "";
  }
}

/**
 * Segunda passagem em modo de texto esparso: na CNH-e, a segmentação automática às vezes junta a
 * foto com a coluna de campos e perde nome, datas e CPF; o modo esparso lê cada campo isolado.
 */
export async function ocrDocumentoImagemEsparso(buffer: Buffer): Promise<string> {
  try {
    const prep = await prepararImagemOcr(buffer);
    if (!prep) return "";
    const worker = await workerPor();
    const { PSM } = await loadTesseract();
    await worker.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT, user_defined_dpi: "300" });
    try {
      return await recognizeComTimeout(worker, prep);
    } finally {
      await worker.setParameters({ tessedit_pageseg_mode: PSM.AUTO, user_defined_dpi: "300" });
    }
  } catch {
    return "";
  }
}

/** @deprecated use ocrDocumentoImagem */
export const ocrCnhImagem = ocrDocumentoImagem;
