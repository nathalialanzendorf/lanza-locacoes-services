/**
 * Copia variáveis do usuário Windows para o processo atual quando o terminal
 * (Cursor) não as herdou. Não imprime valores.
 */
import { execFileSync } from "node:child_process";

export function carregarEnvDoUsuario(keys: readonly string[]): void {
  if (process.platform !== "win32") return;
  const faltam = keys.filter((k) => !process.env[k]?.trim());
  if (faltam.length === 0) return;
  const lista = faltam.map((k) => `'${k}'`).join(",");
  const ps = `
    $names = @(${lista})
    $o = [ordered]@{}
    foreach ($n in $names) {
      $v = [Environment]::GetEnvironmentVariable($n, 'User')
      if (-not [string]::IsNullOrEmpty($v)) { $o[$n] = $v }
    }
    if ($o.Count -eq 0) { '{}' } else { $o | ConvertTo-Json -Compress }
  `;
  let raw = "";
  try {
    raw = execFileSync("powershell", ["-NoProfile", "-Command", ps], {
      encoding: "utf8",
      maxBuffer: 8 * 1024 * 1024,
    });
  } catch {
    return;
  }
  const texto = raw.replace(/^\uFEFF/, "").trim();
  if (!texto) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(texto);
  } catch {
    return;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
  for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof v === "string" && v && !process.env[k]) process.env[k] = v;
  }
}

/** Variáveis de acesso à API Lanza (sem Postgres). */
export const ENV_API = [
  "LANZA_API_BASE",
  "LANZA_API_URL",
  "LANZA_API_KEY",
  "LANZA_BEARER_TOKEN",
  "LANZA_API_EMAIL",
  "LANZA_API_PASSWORD",
] as const;
