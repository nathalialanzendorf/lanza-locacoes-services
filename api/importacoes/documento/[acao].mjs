/**
 * Leitura de CNH e comprovante — função à parte da gravação.
 * /api/importacoes/documento/ler|extrair-imagem|parse-texto
 * não partilha processo com POST /api/clientes.
 */
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** @type {Promise<((req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => void) | null> | null} */
let handlerPromise = null;

function loadHandler() {
  if (!handlerPromise) {
    handlerPromise = import("../../../server.mjs")
      .then((mod) => {
        if (typeof mod.handleRequest === "function") return mod.handleRequest;
        if (typeof mod.default === "function") return mod.default;
        return null;
      })
      .catch((err) => {
        console.error("[api/documento] falha ao carregar server.mjs:", err);
        return null;
      });
  }
  return handlerPromise;
}

async function handler(req, res) {
  const handle = await loadHandler();
  if (handle) {
    handle(req, res);
    return;
  }
  const data = JSON.stringify({
    error: "Leitura de documento indisponível",
    hint: "server.mjs ausente — confirme buildCommand na Vercel",
  });
  res.writeHead(503, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(data),
  });
  res.end(data);
}

export default handler;

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const port = Number(process.env.PORT) || 3100;
  createServer(handler).listen(port, "0.0.0.0", () => {
    console.log(`[@lanza/api] documento em http://0.0.0.0:${port}`);
  });
}
