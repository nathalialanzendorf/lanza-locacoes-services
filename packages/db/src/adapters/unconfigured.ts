import type { JsonDocumentAdapter } from "./types.js";

export class PostgresNaoConfiguradoError extends Error {
  constructor(storeName: string) {
    super(
      `PostgreSQL não configurado (store "${storeName}"). Os dados ficam só no Postgres: ` +
        "defina PGHOST e PGPASSWORD (ou AWS_ROLE_ARN) com .\\scripts\\set-postgres-user-env.ps1 -PromptPassword.",
    );
    this.name = "PostgresNaoConfiguradoError";
  }
}

/** Sem Postgres e sem `LANZA_DB_BACKEND=file` explícito: falha em vez de devolver dados vazios. */
export class UnconfiguredJsonDocumentAdapter implements JsonDocumentAdapter {
  exists(storeName: string): boolean {
    throw new PostgresNaoConfiguradoError(storeName);
  }

  load<T>(storeName: string): T {
    throw new PostgresNaoConfiguradoError(storeName);
  }

  save(storeName: string): void {
    throw new PostgresNaoConfiguradoError(storeName);
  }

  async loadAsync<T>(storeName: string): Promise<T | null> {
    throw new PostgresNaoConfiguradoError(storeName);
  }

  async saveAsync(storeName: string): Promise<void> {
    throw new PostgresNaoConfiguradoError(storeName);
  }
}
