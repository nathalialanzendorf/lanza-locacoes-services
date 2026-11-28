import pg from "pg";

import { createVercelPostgresPool } from "../auth/vercel.js";
import { getDbBackend } from "../adapters/index.js";
import { resolvePgPassword } from "../auth/iam.js";
import {
  getPgConfig,
  pgSslOptions,
  PG_CONNECTION_TIMEOUT_MS,
  PG_IAM_TOKEN_TTL_MS,
  PG_STATEMENT_TIMEOUT_MS,
  type PgConfig,
} from "../config.js";
import { loggedPgQuery } from "./pgSqlLog.js";

const { Pool } = pg;

/**
 * Falha ao *abrir* a conexão — a query nunca chegou ao Postgres.
 * Distinto de "Connection terminated unexpectedly", que pode cair no meio de
 * uma gravação e portanto não é seguro repetir.
 */
export function isPgConnectPhaseError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return /connection terminated due to connection timeout|timeout exceeded when trying to connect/i.test(
    err.message,
  );
}

/** Erro de ligação ao Postgres (abrir conexão ou perder no meio da query). */
export function isPgConnectionError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return /connection terminated|connection timeout|timeout exceeded when trying to connect|timeout expired/i.test(
    err.message,
  );
}

export type PostgresPoolOptions = {
  config?: PgConfig;
  max?: number;
  idleTimeoutMillis?: number;
  connectionTimeoutMillis?: number;
};

/**
 * Gerencia conexão PostgreSQL com pool partilhado.
 * Renova credencial IAM automaticamente quando próximo de expirar.
 */
export class PostgresPool {
  private pool: pg.Pool | null = null;
  private passwordExpiresAt = 0;
  private readonly config: PgConfig;
  private readonly poolOptions: Omit<PostgresPoolOptions, "config">;

  constructor(options: PostgresPoolOptions = {}) {
    this.config = options.config ?? getPgConfig();
    this.poolOptions = {
      max: options.max ?? 5,
      idleTimeoutMillis: options.idleTimeoutMillis ?? 30_000,
      connectionTimeoutMillis: options.connectionTimeoutMillis ?? PG_CONNECTION_TIMEOUT_MS,
    };
  }

  getConfig(): PgConfig {
    return this.config;
  }

  private async buildPool(): Promise<pg.Pool> {
    const password = await resolvePgPassword(this.config);
    this.passwordExpiresAt = Date.now() + PG_IAM_TOKEN_TTL_MS;

    return new Pool({
      host: this.config.host,
      port: this.config.port,
      database: this.config.database,
      user: this.config.user,
      password,
      ssl: pgSslOptions(this.config.sslMode),
      max: this.poolOptions.max,
      idleTimeoutMillis: this.poolOptions.idleTimeoutMillis,
      connectionTimeoutMillis: this.poolOptions.connectionTimeoutMillis,
      options: `-c statement_timeout=${PG_STATEMENT_TIMEOUT_MS}`,
    });
  }

  async getPool(): Promise<pg.Pool> {
    if (vercelPoolOverride) return vercelPoolOverride;
    if (this.pool && Date.now() < this.passwordExpiresAt) return this.pool;
    if (this.pool) await this.pool.end();
    this.pool = await this.buildPool();
    return this.pool;
  }

  async query<T extends pg.QueryResultRow = pg.QueryResultRow>(
    text: string,
    params?: unknown[],
    label?: string,
  ): Promise<pg.QueryResult<T>> {
    const p = await this.getPool();
    try {
      return await loggedPgQuery<T>((sql, values) => p.query<T>(sql, values), text, params, label);
    } catch (err) {
      if (!isPgConnectPhaseError(err)) throw err;
      // Cold start: a 1.ª tentativa gastou o orçamento a assinar o token IAM e a
      // negociar TLS. Com o token em cache a 2.ª abre bem mais rápido.
      console.warn("[lanza/db] conexão expirou ao abrir; a repetir uma vez");
      const retry = await this.getPool();
      return loggedPgQuery<T>((sql, values) => retry.query<T>(sql, values), text, params, label);
    }
  }

  async close(): Promise<void> {
    if (this.pool) {
      await this.pool.end();
      this.pool = null;
      this.passwordExpiresAt = 0;
    }
  }
}

/** Instância singleton para CLI e scripts locais. */
let defaultPool: PostgresPool | null = null;
/** Pool injetado na Vercel (OIDC) — tem prioridade sobre IAM local. */
let vercelPoolOverride: pg.Pool | null = null;
let vercelPoolInitError: string | null = null;

export function setVercelPostgresPool(pool: pg.Pool): void {
  vercelPoolOverride = pool;
}

export function getVercelPostgresPool(): pg.Pool | null {
  return vercelPoolOverride;
}

/** Garante pool OIDC na Vercel antes de qualquer query (leitura ou gravação). */
export function ensureVercelPgPool(): void {
  if (!process.env.VERCEL || getDbBackend() !== "postgres") return;
  if (vercelPoolOverride) return;
  if (vercelPoolInitError) return;
  try {
    setVercelPostgresPool(createVercelPostgresPool());
  } catch (err) {
    vercelPoolInitError = err instanceof Error ? err.message : String(err);
    console.error("[lanza/db] ensureVercelPgPool:", vercelPoolInitError);
  }
}

export function getVercelPoolInitError(): string | null {
  return vercelPoolInitError;
}

export function getDefaultPostgresPool(): PostgresPool {
  if (!defaultPool) defaultPool = new PostgresPool();
  return defaultPool;
}

export async function getPgPool(): Promise<pg.Pool> {
  return getDefaultPostgresPool().getPool();
}

export async function pgQuery<T extends pg.QueryResultRow = pg.QueryResultRow>(
  text: string,
  params?: unknown[],
  label?: string,
): Promise<pg.QueryResult<T>> {
  ensureVercelPgPool();
  return getDefaultPostgresPool().query<T>(text, params, label);
}

export async function closePgPool(): Promise<void> {
  if (defaultPool) {
    await defaultPool.close();
    defaultPool = null;
  }
}
