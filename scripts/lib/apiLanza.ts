/**
 * Cliente mínimo da API Lanza para os scripts de consulta.
 *
 * Leitura da frota e gravação passam pela API (LANZA_API_BASE / LANZA_API_URL).
 * O script não abre Postgres: quem grava no banco é a própria API.
 */
import { compactPlaca } from "../../src/lib/placa.js";

const API_PADRAO = "https://api.lanzalocacoes.vercel.app";

export function apiBase(): string {
  return (
    process.env.LANZA_API_BASE?.trim() ||
    process.env.LANZA_API_URL?.trim() ||
    API_PADRAO
  ).replace(/\/+$/, "");
}

let bearer = process.env.LANZA_BEARER_TOKEN?.trim() || "";
/** true quando o token veio do login por e-mail e senha (e não de LANZA_BEARER_TOKEN). */
let bearerDeLogin = false;

export async function apiHeaders(): Promise<Record<string, string>> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    "Content-Type": "application/json",
  };
  const email = process.env.LANZA_API_EMAIL?.trim();
  const password = process.env.LANZA_API_PASSWORD?.trim();
  // Com e-mail e senha definidos, o script sempre loga e ignora LANZA_API_KEY.
  const usarLogin = Boolean(email && password);
  if (!usarLogin) {
    const key = process.env.LANZA_API_KEY?.trim();
    if (key) {
      headers["X-API-Key"] = key;
      return headers;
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
    const body = (await res.json().catch(() => ({}))) as { token?: string; error?: string };
    if (!res.ok || !body.token) {
      throw new Error(`Login da API falhou (HTTP ${res.status}): ${body.error ?? "sem token"}`);
    }
    bearer = body.token;
    bearerDeLogin = true;
  }
  headers.Authorization = `Bearer ${bearer}`;
  return headers;
}

export async function apiRequest<T = unknown>(
  method: "GET" | "POST",
  caminho: string,
  body?: unknown,
): Promise<T> {
  let res = await fetch(`${apiBase()}${caminho}`, {
    method,
    headers: await apiHeaders(),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  // Token de login expirado: loga de novo e tenta uma vez.
  if (res.status === 401 && bearerDeLogin) {
    bearer = "";
    bearerDeLogin = false;
    res = await fetch(`${apiBase()}${caminho}`, {
      method,
      headers: await apiHeaders(),
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`API ${method} ${caminho} HTTP ${res.status}: ${text.slice(0, 300)}`);
  }
  try {
    return (text ? JSON.parse(text) : null) as T;
  } catch {
    throw new Error(`API ${caminho}: resposta não-JSON: ${text.slice(0, 200)}`);
  }
}

/** Placas (compactas, sem hífen) dos veículos ativos na API. Inativos ficam de fora. */
export async function carregarPlacasAtivasApi(): Promise<Set<string>> {
  const r = await apiRequest<unknown>("GET", "/api/veiculos?ativo=true");
  const itens = (
    Array.isArray(r) ? r : ((r as { items?: unknown[] } | null)?.items ?? [])
  ) as { placa?: string; ativo?: boolean }[];
  return new Set(
    itens
      .filter((v) => v.ativo !== false)
      .map((v) => compactPlaca(v.placa ?? ""))
      .filter((p) => p.length > 0),
  );
}

/** Placas da frota de locação ativa, lidas da API (não do banco local). */
export async function carregarFrotaApi(placaFiltro?: string): Promise<string[]> {
  const qs = new URLSearchParams({ ativo: "true", tipoFrota: "locacao" });
  const r = await apiRequest<unknown>("GET", `/api/veiculos?${qs.toString()}`);
  const itens = (
    Array.isArray(r) ? r : ((r as { items?: unknown[] } | null)?.items ?? [])
  ) as { placa?: string }[];
  const alvo = placaFiltro ? compactPlaca(placaFiltro) : null;
  return itens
    .map((v) => v.placa ?? "")
    .filter((p) => p.length > 0)
    .filter((p) => !alvo || compactPlaca(p) === alvo);
}
