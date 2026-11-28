/**
 * Frota lida da API Lanza (GET /api/veiculos). Os scripts não abrem database/veiculos.json.
 */
import { execFileSync } from "node:child_process";

const ENV_API = [
  "LANZA_API_BASE",
  "LANZA_API_URL",
  "LANZA_API_KEY",
  "LANZA_BEARER_TOKEN",
  "LANZA_API_EMAIL",
  "LANZA_API_PASSWORD",
];

function carregarEnv() {
  if (process.platform !== "win32") return;
  const faltam = ENV_API.filter((k) => !process.env[k]?.trim());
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
  let parsed;
  try {
    parsed = JSON.parse(texto);
  } catch {
    return;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
  for (const [k, v] of Object.entries(parsed)) {
    if (typeof v === "string" && v && !process.env[k]) process.env[k] = v;
  }
}

function apiBase() {
  return (
    process.env.LANZA_API_BASE?.trim() ||
    process.env.LANZA_API_URL?.trim() ||
    "https://api.lanzalocacoes.vercel.app"
  ).replace(/\/+$/, "");
}

let bearer = process.env.LANZA_BEARER_TOKEN?.trim() || "";
let bearerDeLogin = false;

async function headers() {
  const h = { Accept: "application/json", "Content-Type": "application/json" };
  const email = process.env.LANZA_API_EMAIL?.trim();
  const password = process.env.LANZA_API_PASSWORD?.trim();
  const usarLogin = Boolean(email && password);
  if (!usarLogin) {
    const key = process.env.LANZA_API_KEY?.trim();
    if (key) {
      h["X-API-Key"] = key;
      return h;
    }
  }
  if (!bearer || (usarLogin && !bearerDeLogin)) {
    if (!email || !password) {
      throw new Error(
        "API sem autenticação. Defina LANZA_API_EMAIL e LANZA_API_PASSWORD (ou LANZA_API_KEY).",
      );
    }
    const res = await fetch(`${apiBase()}/api/auth/login`, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.token) {
      throw new Error(`Login da API falhou (HTTP ${res.status}): ${body.error ?? "sem token"}`);
    }
    bearer = body.token;
    bearerDeLogin = true;
  }
  h.Authorization = `Bearer ${bearer}`;
  return h;
}

async function apiGet(caminho) {
  let res = await fetch(`${apiBase()}${caminho}`, { headers: await headers() });
  if (res.status === 401 && bearerDeLogin) {
    bearer = "";
    bearerDeLogin = false;
    res = await fetch(`${apiBase()}${caminho}`, { headers: await headers() });
  }
  const text = await res.text();
  if (!res.ok) throw new Error(`API GET ${caminho} HTTP ${res.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

export function compactPlaca(s) {
  return String(s ?? "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
}

let cache = null;

/** Mapa placa compacta → veículo, lido uma vez da API. */
export async function mapaVeiculosPorPlaca() {
  if (cache) return cache;
  carregarEnv();
  const r = await apiGet("/api/veiculos");
  const itens = Array.isArray(r) ? r : (r?.items ?? []);
  const map = new Map();
  for (const v of itens) {
    const key = compactPlaca(v?.placa);
    if (key) map.set(key, v);
  }
  cache = map;
  return map;
}
