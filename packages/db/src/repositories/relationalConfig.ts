import { pgQuery } from "../client/PostgresPool.js";
import { getDbBackend } from "../adapters/index.js";
import { ReadOnlyBackendError } from "../util/readOnlyBackendError.js";

/** PostgreSQL configurado (PGHOST + PGPASSWORD ou AWS_ROLE_ARN). */
export async function useRelationalStore(): Promise<boolean> {
  return getDbBackend() === "postgres";
}

/** Falha se PostgreSQL não estiver configurado para gravação. */
export async function assertRelationalStore(): Promise<void> {
  if (!(await useRelationalStore())) {
    throw new ReadOnlyBackendError(
      "Gravação indisponível: configure PostgreSQL (PGHOST, PGPASSWORD ou AWS_ROLE_ARN).",
    );
  }
}

/** Abre uma conexão antes de queries paralelas (evita hang no cold start Vercel/RDS). */
export async function warmupPgPool(): Promise<void> {
  if (!(await useRelationalStore())) return;
  await pgQuery("SELECT 1", undefined, "warmupPgPool");
}
