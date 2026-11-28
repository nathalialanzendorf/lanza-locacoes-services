/** Gravação bloqueada: PostgreSQL não configurado. */
export class ReadOnlyBackendError extends Error {
  constructor(message?: string) {
    super(
      message ??
        "Gravação indisponível: PostgreSQL não configurado. " +
          "Configure na Vercel PGHOST, AWS_ROLE_ARN e faça redeploy " +
          "(scripts/set-vercel-postgres-env.ps1).",
    );
    this.name = "ReadOnlyBackendError";
  }
}
