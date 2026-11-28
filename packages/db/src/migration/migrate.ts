import { runSchemaMigration } from "./SchemaMigrator.js";

export type MigrateOptions = {
  dryRun?: boolean;
};

export async function migratePostgres(opts: MigrateOptions = {}): Promise<void> {
  await runSchemaMigration(opts.dryRun);
}
