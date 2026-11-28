import path from "node:path";

import { resolveAwsRoleArn, resolvePgHost } from "../config.js";
import type { DbBackend, JsonDocumentAdapter } from "./types.js";
import { FileJsonDocumentAdapter } from "./file.js";
import { PostgresJsonDocumentAdapter } from "./postgres.js";
import { DualJsonDocumentAdapter } from "./dual.js";
import { UnconfiguredJsonDocumentAdapter } from "./unconfigured.js";

let cachedBackend: DbBackend | null = null;
let cachedAdapter: JsonDocumentAdapter | null = null;

function env(name: string): string | undefined {
  const v = process.env[name];
  return v != null && v.trim() !== "" ? v.trim().toLowerCase() : undefined;
}

function postgresConfigured(): boolean {
  const hasHost = Boolean(resolvePgHost());
  const hasAuth = Boolean(
    env("PGPASSWORD") ??
      process.env.PGPASSWORD?.trim() ??
      resolveAwsRoleArn(),
  );
  return hasHost && hasAuth;
}

function resolveDbBackend(): DbBackend {
  const raw = env("LANZA_DB_BACKEND");
  if (raw === "file") return "file";
  if (raw === "postgres" || raw === "dual") {
    return postgresConfigured() ? raw : "file";
  }
  if (postgresConfigured()) return "postgres";
  return "file";
}

/** Backend ativo: `postgres`, `dual` ou `file` (sem Postgres configurado ou pedido explícito). */
export function getDbBackend(): DbBackend {
  // Vercel/Lambda: não cachear — env pode mudar entre deploys e instâncias quentes
  // podem ter resolvido "file" antes das variáveis Postgres estarem activas.
  if (process.env.VERCEL) return resolveDbBackend();
  if (cachedBackend) return cachedBackend;
  cachedBackend = resolveDbBackend();
  return cachedBackend;
}

export function createJsonDocumentAdapter(backend: DbBackend = getDbBackend()): JsonDocumentAdapter {
  switch (backend) {
    case "postgres":
      return new PostgresJsonDocumentAdapter();
    case "dual":
      return new DualJsonDocumentAdapter();
    default:
      return env("LANZA_DB_BACKEND") === "file"
        ? new FileJsonDocumentAdapter()
        : new UnconfiguredJsonDocumentAdapter();
  }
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
export { FileJsonDocumentAdapter } from "./file.js";
export { PostgresJsonDocumentAdapter } from "./postgres.js";
export { DualJsonDocumentAdapter } from "./dual.js";
export { PostgresNaoConfiguradoError, UnconfiguredJsonDocumentAdapter } from "./unconfigured.js";
