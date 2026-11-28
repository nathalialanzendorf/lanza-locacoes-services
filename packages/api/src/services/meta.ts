import fs from "node:fs";
import path from "node:path";

import { getDbBackend, pgQuery } from "@lanza/db";
import { API_VERSION } from "../config.js";
import { buildOpenApiDocument } from "../openapi/index.js";
import {
  REPO_ROOT,
  RELATORIOS_SYNC_DIR,
  obterRastreameEspelhoConfig,
  readLanzaPaths,
} from "../lib-imports.js";

const DB_FILES = [
  "clientes.json",
  "veiculos.json",
  "contratos.json",
  "cliente-despesas.json",
  "parceiro-despesas.json",
  "infracoes.json",
  "locacoes.json",
] as const;

const STORE_UPDATED_AT_SQL: Record<string, string> = {
  "clientes.json":
    "SELECT COALESCE(to_char(MAX(atualizado_em AT TIME ZONE 'UTC'), 'YYYY-MM-DD'), to_char(MAX(cadastrado_em AT TIME ZONE 'UTC'), 'YYYY-MM-DD')) AS d FROM lanza.clientes",
  "veiculos.json":
    "SELECT COALESCE(to_char(MAX(atualizado_em AT TIME ZONE 'UTC'), 'YYYY-MM-DD'), to_char(MAX(cadastrado_em AT TIME ZONE 'UTC'), 'YYYY-MM-DD')) AS d FROM lanza.veiculos",
  "contratos.json":
    "SELECT COALESCE(to_char(MAX(atualizado_em AT TIME ZONE 'UTC'), 'YYYY-MM-DD'), to_char(MAX(cadastrado_em AT TIME ZONE 'UTC'), 'YYYY-MM-DD')) AS d FROM lanza.contratos",
  "cliente-despesas.json":
    "SELECT COALESCE(to_char(MAX(atualizado_em AT TIME ZONE 'UTC'), 'YYYY-MM-DD'), to_char(MAX(cadastrado_em AT TIME ZONE 'UTC'), 'YYYY-MM-DD')) AS d FROM lanza.cliente_despesas",
  "parceiro-despesas.json":
    "SELECT COALESCE(to_char(MAX(atualizado_em AT TIME ZONE 'UTC'), 'YYYY-MM-DD'), to_char(MAX(cadastrado_em AT TIME ZONE 'UTC'), 'YYYY-MM-DD')) AS d FROM lanza.parceiro_despesas",
  "infracoes.json":
    "SELECT COALESCE(to_char(MAX(atualizado_em AT TIME ZONE 'UTC'), 'YYYY-MM-DD'), to_char(MAX(cadastrado_em AT TIME ZONE 'UTC'), 'YYYY-MM-DD')) AS d FROM lanza.infracoes",
  "locacoes.json":
    "SELECT COALESCE(to_char(MAX(atualizado_em AT TIME ZONE 'UTC'), 'YYYY-MM-DD'), to_char(MAX(cadastrado_em AT TIME ZONE 'UTC'), 'YYYY-MM-DD')) AS d FROM lanza.locacoes",
};

async function dbTimestampAsync(file: string): Promise<string | null> {
  const sql = STORE_UPDATED_AT_SQL[file];
  if (!sql || getDbBackend() !== "postgres") return null;
  try {
    const r = await pgQuery<{ d: string | null }>(sql);
    return r.rows[0]?.d ?? null;
  } catch {
    return null;
  }
}

function ultimosRelatoriosSync(limit = 5): { arquivo: string; modificado: string }[] {
  const dir = RELATORIOS_SYNC_DIR;
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => {
      const p = path.join(dir, f);
      return { arquivo: f, modificado: fs.statSync(p).mtime.toISOString() };
    })
    .sort((a, b) => (a.modificado < b.modificado ? 1 : -1))
    .slice(0, limit);
}

function buildMeta(database: Record<string, string | null>) {
  const doc = buildOpenApiDocument();
  return {
    apiVersion: API_VERSION,
    openapi: {
      spec: "/api/openapi.json",
      docs: "/api/docs",
      operations: Object.values(doc.paths).reduce(
        (n, item) => n + Object.keys(item).length,
        0,
      ),
    },
    repoRoot: REPO_ROOT,
    paths: readLanzaPaths(),
    rastreameEspelho: obterRastreameEspelhoConfig(),
    database,
    ultimosSyncs: ultimosRelatoriosSync(),
  };
}

export async function obterMetaAsync() {
  const [
    clientes,
    veiculos,
    contratos,
    clienteDespesas,
    parceiroDespesas,
    infracoes,
    locacoes,
  ] = await Promise.all(DB_FILES.map((file) => dbTimestampAsync(file)));
  return buildMeta({
    clientes,
    veiculos,
    contratos,
    clienteDespesas,
    parceiroDespesas,
    infracoes,
    locacoes,
  });
}
