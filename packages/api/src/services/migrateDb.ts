import {
  createVercelPostgresPool,
  getDefaultPostgresPool,
  runSchemaMigration,
  setVercelPostgresPool,
} from "@lanza/db";

import { HttpError } from "../http.js";

export type DbAdminStatus = {
  vercel: boolean;
  postgres: { ok: boolean; error?: string };
  stores: string[];
  bootstrapAllowed: boolean;
};

function assertVercelRuntime(): void {
  if (!process.env.VERCEL) {
    throw new HttpError(
      400,
      "Migração PostgreSQL remota só pode correr no runtime Vercel (OIDC → RDS).",
    );
  }
}

function ensureVercelPool(): void {
  if (!process.env.AWS_ROLE_ARN?.trim()) {
    throw new HttpError(500, "AWS_ROLE_ARN não configurado na Vercel.");
  }
  if (!process.env.PGHOST?.trim() && !process.env.DATABASE_URL?.trim()) {
    throw new HttpError(500, "PGHOST ou DATABASE_URL não configurado na Vercel.");
  }
  setVercelPostgresPool(createVercelPostgresPool());
}

async function countRelationalRows(): Promise<number> {
  const r = await getDefaultPostgresPool().query(
    "SELECT COUNT(*)::int AS c FROM lanza.clientes",
  );
  return Number(r.rows[0]?.c ?? 0);
}

export async function obterDbAdminStatus(): Promise<DbAdminStatus> {
  if (!process.env.VERCEL) {
    return {
      vercel: false,
      postgres: { ok: false, error: "Fora da Vercel" },
      stores: [],
      bootstrapAllowed: false,
    };
  }

  try {
    ensureVercelPool();
    await getDefaultPostgresPool().query("SELECT 1");
    try {
      const n = await countRelationalRows();
      const stores =
        n > 0
          ? [
              "clientes",
              "veiculos",
              "parceiros",
              "contratos",
              "locacoes",
              "infracoes",
              "cliente-despesas",
              "parceiro-despesas",
            ]
          : [];
      return {
        vercel: true,
        postgres: { ok: true },
        stores,
        bootstrapAllowed: n === 0,
      };
    } catch (listErr) {
      const msg = listErr instanceof Error ? listErr.message : String(listErr);
      if (/does not exist/i.test(msg)) {
        return {
          vercel: true,
          postgres: { ok: true, error: "schema pendente (lanza.*)" },
          stores: [],
          bootstrapAllowed: true,
        };
      }
      throw listErr;
    }
  } catch (err) {
    return {
      vercel: true,
      postgres: {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      },
      stores: [],
      bootstrapAllowed: false,
    };
  }
}

/** Aplica as migrações de schema (lanza.*) no Postgres de produção. */
export async function executarMigracaoDb(opts: { dryRun?: boolean }): Promise<{
  dryRun: boolean;
  stores: string[];
}> {
  assertVercelRuntime();
  ensureVercelPool();

  const dryRun = opts.dryRun === true;
  await runSchemaMigration(dryRun);
  if (dryRun) return { dryRun: true, stores: [] };

  const n = await countRelationalRows();

  return {
    dryRun: false,
    stores:
      n > 0
        ? [
            "clientes",
            "veiculos",
            "parceiros",
            "contratos",
            "locacoes",
            "infracoes",
            "cliente-despesas",
            "parceiro-despesas",
          ]
        : [],
  };
}

/** Define senha estática do PGUSER (executar na Vercel — já ligada via OIDC/IAM). */
export async function definirSenhaPostgresMaster(password: string): Promise<{ user: string }> {
  assertVercelRuntime();
  ensureVercelPool();
  const user = process.env.PGUSER?.trim() || "postgres";
  if (!password || password.trim().length < 8) {
    throw new HttpError(400, "Senha inválida (mínimo 8 caracteres).");
  }
  const role = user.replace(/"/g, '""');
  const passLiteral = `'${password.trim().replace(/\\/g, "\\\\").replace(/'/g, "''")}'`;
  await getDefaultPostgresPool().query(`ALTER ROLE "${role}" WITH PASSWORD ${passLiteral}`);
  return { user };
}
