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

export async function apiHeaders(): Promise<Record<string, string>> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    "Content-Type": "application/json",
  };
  const key = process.env.LANZA_API_KEY?.trim();
  if (key) {
    headers["X-API-Key"] = key;
    return headers;
  }
  if (!bearer) {
    const email = process.env.LANZA_API_EMAIL?.trim();
    const password = process.env.LANZA_API_PASSWORD?.trim();
    if (!email || !password) {
      throw new Error(
        "API sem autenticação. Defina LANZA_API_KEY, LANZA_BEARER_TOKEN ou LANZA_API_EMAIL e LANZA_API_PASSWORD.",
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
  }
  headers.Authorization = `Bearer ${bearer}`;
  return headers;
}

export async function apiRequest<T = unknown>(
  method: "GET" | "POST",
  caminho: string,
  body?: unknown,
): Promise<T> {
  const res = await fetch(`${apiBase()}${caminho}`, {
    method,
    headers: await apiHeaders(),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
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
