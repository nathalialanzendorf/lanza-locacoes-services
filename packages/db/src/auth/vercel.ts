/// <reference path="../types/vercel-peers.d.ts" />
import { Signer } from "@aws-sdk/rds-signer";
import { awsCredentialsProvider } from "@vercel/oidc-aws-credentials-provider";
import { attachDatabasePool } from "@vercel/functions";
import pg from "pg";

import {
  getPgConfig,
  pgSslOptions,
  PG_CONNECTION_TIMEOUT_MS,
  PG_IAM_TOKEN_TTL_MS,
  PG_STATEMENT_TIMEOUT_MS,
  type PgConfig,
} from "../config.js";

const { Pool } = pg;

/**
 * Token IAM reaproveitado entre conexões.
 * O `pg` resolve a senha *dentro* do handshake, então assinar o token a cada
 * conexão coloca OIDC + STS dentro do orçamento de `connectionTimeoutMillis`.
 */
function cachedIamPassword(signer: Signer): () => Promise<string> {
  let token: string | null = null;
  let expiresAt = 0;
  let pending: Promise<string> | null = null;

  return () => {
    if (token && Date.now() < expiresAt) return Promise.resolve(token);
    if (!pending) {
      pending = signer
        .getAuthToken()
        .then((novo) => {
          token = novo;
          expiresAt = Date.now() + PG_IAM_TOKEN_TTL_MS;
          return novo;
        })
        .finally(() => {
          pending = null;
        });
    }
    return pending;
  };
}

/**
 * Pool PostgreSQL na Vercel — OIDC + RDS IAM (padrão Vercel/AWS).
 * Requer `@vercel/oidc-aws-credentials-provider`, `@vercel/functions` e `AWS_ROLE_ARN`.
 */
export function createVercelPostgresPool(config?: Partial<PgConfig>): pg.Pool {
  const pgConfig = { ...getPgConfig(), ...config };
  const region = pgConfig.awsRegion ?? "us-east-1";
  const roleArn = pgConfig.awsRoleArn;

  if (!roleArn) {
    throw new Error(
      "createVercelPostgresPool requer AWS_ROLE_ARN (autenticação OIDC na Vercel).",
    );
  }

  const signer = new Signer({
    hostname: pgConfig.host,
    port: pgConfig.port,
    username: pgConfig.user,
    region,
    credentials: awsCredentialsProvider({
      roleArn,
      clientConfig: { region },
    }),
  });

  const authToken = cachedIamPassword(signer);

  const pool = new Pool({
    host: pgConfig.host,
    user: pgConfig.user,
    database: pgConfig.database,
    password: authToken,
    port: pgConfig.port,
    ssl: pgSslOptions(pgConfig.sslMode) ?? { rejectUnauthorized: false },
    connectionTimeoutMillis: PG_CONNECTION_TIMEOUT_MS,
    idleTimeoutMillis: 60_000,
    max: 5,
    options: `-c statement_timeout=${PG_STATEMENT_TIMEOUT_MS}`,
  });

  try {
    attachDatabasePool(pool);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn("[lanza/db] attachDatabasePool ignorado:", msg);
  }

  // Assina o token já aqui para a primeira conexão não pagar OIDC + STS.
  void authToken().catch((err) => {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn("[lanza/db] pré-aquecimento do token IAM falhou:", msg);
  });

  return pool;
}
