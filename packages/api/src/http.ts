import type { IncomingMessage, ServerResponse } from "node:http";

import { isPgConnectionError } from "@lanza/db";

import { resolveSyncRastreame } from "./lib-imports.js";

export type ApiContext = {
  req: IncomingMessage;
  res: ServerResponse;
  params: Record<string, string>;
  query: URLSearchParams;
  method: string;
  path: string;
};

export type ApiHandler = (ctx: ApiContext) => void | Promise<void>;

export type RouteDef = {
  method: string;
  pattern: RegExp;
  paramNames: string[];
  handler: ApiHandler;
};

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

export function json(
  res: ServerResponse,
  status: number,
  body: unknown,
  extraHeaders?: Record<string, string>,
): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    ...extraHeaders,
  });
  res.end(payload);
}

/** Cabeçalho Content-Disposition com suporte a acentos (filename + filename* UTF-8). */
export function contentDispositionAttachment(filename: string): string {
  const safe = filename.replace(/[\r\n"]/g, "_");
  const ascii = safe
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[^\x20-\x7E]/g, "_");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(safe)}`;
}

export function handleServiceError(ctx: ApiContext, err: unknown): void {
  if (err instanceof HttpError) {
    json(ctx.res, err.status, { error: err.message });
    return;
  }
  if (err instanceof Error && err.name === "ReadOnlyBackendError") {
    json(ctx.res, 503, { error: err.message });
    return;
  }
  if (isPgConnectionError(err)) {
    json(ctx.res, 504, {
      error:
        "Ligação ao PostgreSQL expirou. Tente novamente em alguns segundos — o registo pode ter sido salvo.",
    });
    return;
  }
  if (err instanceof Error) {
    json(ctx.res, 400, { error: err.message });
    return;
  }
  json(ctx.res, 500, { error: "Erro interno do servidor" });
}

export function parseAtivoQuery(raw: string | null): boolean | undefined {
  if (raw == null || raw === "") return undefined;
  const v = raw.trim().toLowerCase();
  if (v === "true" || v === "1" || v === "sim") return true;
  if (v === "false" || v === "0" || v === "nao" || v === "não") return false;
  return undefined;
}

export function parseEmAbertoQuery(raw: string | null): boolean | undefined {
  return parseAtivoQuery(raw);
}

export function notFound(ctx: ApiContext, recurso: string): void {
  json(ctx.res, 404, { error: `${recurso} não encontrado` });
}

export function badRequest(ctx: ApiContext, mensagem: string): void {
  json(ctx.res, 400, { error: mensagem });
}

export function compileRoute(pattern: string): { regex: RegExp; paramNames: string[] } {
  const paramNames: string[] = [];
  const parts = pattern.split("/").filter(Boolean);
  const regexParts = parts.map((part) => {
    if (part.startsWith(":")) {
      paramNames.push(part.slice(1));
      return "([^/]+)";
    }
    return part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  });
  return {
    regex: new RegExp(`^/${regexParts.join("/")}/?$`),
    paramNames,
  };
}

export function matchRoute(
  routes: RouteDef[],
  method: string,
  pathname: string,
): { handler: ApiHandler; params: Record<string, string> } | null {
  for (const route of routes) {
    if (route.method !== method) continue;
    const m = pathname.match(route.pattern);
    if (!m) continue;
    const params: Record<string, string> = {};
    route.paramNames.forEach((name, i) => {
      params[name] = decodeURIComponent(m[i + 1] ?? "");
    });
    return { handler: route.handler, params };
  }
  return null;
}

export async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function readBodyBuffer(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

export async function readJsonBody<T>(req: IncomingMessage): Promise<T> {
  const raw = await readBody(req);
  if (!raw.trim()) {
    throw new HttpError(400, "Corpo JSON vazio");
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new HttpError(400, "JSON inválido");
  }
}

export function parseSyncRastreameQuery(raw: string | null): boolean {
  if (raw == null || raw === "") return resolveSyncRastreame();
  const v = raw.trim().toLowerCase();
  const perCall = !(v === "false" || v === "0" || v === "nao" || v === "não");
  return resolveSyncRastreame(perCall);
}

export function parseSyncRastreameBody(value: unknown, fallback = true): boolean {
  if (value === false) return resolveSyncRastreame(false);
  if (value === true) return resolveSyncRastreame(true);
  if (value === undefined) return resolveSyncRastreame(fallback ? undefined : false);
  if (typeof value === "string") return parseSyncRastreameQuery(value);
  return resolveSyncRastreame(fallback ? undefined : false);
}

export function routeAsync(handler: (ctx: ApiContext) => Promise<void>): ApiHandler {
  return async (ctx) => {
    try {
      await handler(ctx);
    } catch (err) {
      if (!ctx.res.headersSent) {
        handleServiceError(ctx, err);
      }
    }
  };
}
