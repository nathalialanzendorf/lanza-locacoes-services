import path from "node:path";

import { resolveAwsRoleArn, resolvePgHost } from "../config.js";
import type { DbBackend, JsonDocumentAdapter } from "./types.js";
import { PostgresJsonDocumentAdapter } from "./postgres.js";
import { UnconfiguredJsonDocumentAdapter } from "./unconfigured.js";

let cachedBackend: DbBackend | null = null;
let cachedAdapter: JsonDocumentAdapter | null = null;

function postgresConfigured(): boolean {
  const hasHost = Boolean(resolvePgHost());
  const hasAuth = Boolean(process.env.PGPASSWORD?.trim() || resolveAwsRoleArn());
  return hasHost && hasAuth;
}

function resolveDbBackend(): DbBackend {
  return postgresConfigured() ? "postgres" : "none";
}

/** `postgres`, ou `none` quando PGHOST/autenticação faltam (leituras e gravações falham). */
export function getDbBackend(): DbBackend {
  // Vercel/Lambda: não cachear — env pode mudar entre deploys e instâncias quentes
  // podem ter resolvido "none" antes das variáveis Postgres estarem activas.
  if (process.env.VERCEL) return resolveDbBackend();
  if (cachedBackend) return cachedBackend;
  cachedBackend = resolveDbBackend();
  return cachedBackend;
}

export function createJsonDocumentAdapter(backend: DbBackend = getDbBackend()): JsonDocumentAdapter {
  return backend === "postgres" ? new PostgresJsonDocumentAdapter() : new UnconfiguredJsonDocumentAdapter();
}

export function getJsonDocumentAdapter(): JsonDocumentAdapter {
  if (process.env.VERCEL) return createJsonDocumentAdapter();
  if (!cachedAdapter) {
    cachedAdapter = createJsonDocumentAdapter();
  }
  return cachedAdapter;
}

/** Nome do store a partir do caminho `database/foo-bar.json` → `foo-bar`. */
export function storeNameFromPath(filePath: string): string {
  return path.basename(filePath, ".json");
}

/** Limpa cache (útil em testes). */
export function resetJsonDocumentAdapterCache(): void {
  cachedBackend = null;
  cachedAdapter = null;
}

export type { DbBackend, JsonDocumentAdapter, SaveJsonDocumentOptions } from "./types.js";
export { PostgresJsonDocumentAdapter } from "./postgres.js";
export { PostgresNaoConfiguradoError, UnconfiguredJsonDocumentAdapter } from "./unconfigured.js";
