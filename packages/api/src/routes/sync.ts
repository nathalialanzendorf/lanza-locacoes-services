import {
  badRequest,
  compileRoute,
  handleServiceError,
  json,
  notFound,
  readJsonBody,
  routeAsync,
  type RouteDef,
} from "../http.js";
import { metaSync, normalizarSyncId } from "../services/sync/catalog.js";
import { createJob, getJob, listJobs, requestCancelJob, runJobAsync, updateJobProgress } from "../services/sync/jobs.js";
import {
  executarSync,
  executarSyncCompleto,
  uploadSeguroSync,
  type SyncCompletoInput,
  type SyncInput,
} from "../services/sync/runner.js";
import {
  consultarVeiculoPortais,
  parseVeiculoConsultaFonte,
  VEICULO_PORTAIS_CONSULTA,
  veiculoPortaisJobSyncId,
  type VeiculoConsultaPortalId,
} from "../services/relatorios/veiculoConsulta.js";

function parseBoolQuery(raw: string | null, fallback = false): boolean {
  if (raw == null || raw === "") return fallback;
  const v = raw.trim().toLowerCase();
  if (v === "true" || v === "1" || v === "sim") return true;
  if (v === "false" || v === "0" || v === "nao" || v === "não") return false;
  return fallback;
}

function jobProgressHook(syncId: string, jobId: string) {
  const withProgress = new Set([
    "fipe",
    "pedagios",
    "estacionamento",
    "infracoes",
    "ipva-licenciamento",
    "detran-rs",
    "veiculo-portais-detran-sc",
    "veiculo-portais-detran-rs",
    "veiculo-portais-pedagio",
    "veiculo-portais-sigapay",
  ]);
  if (!withProgress.has(syncId)) return {};
  return {
    onProgress: (p: Parameters<typeof updateJobProgress>[1]) => {
      void updateJobProgress(jobId, p);
    },
  };
}

function dispararJobConsultaPortal(
  fonte: VeiculoConsultaPortalId,
  input: { placa?: string; renavam?: string },
) {
  const sync = veiculoPortaisJobSyncId(fonte);
  return createJob(sync, { ...input, fonte }).then((job) => {
    runJobAsync(job.id, () =>
      consultarVeiculoPortais({
        placa: input.placa,
        renavam: input.renavam,
        fonte,
        onProgress: (p) => {
          const total = Math.max(p.total, 1);
          void updateJobProgress(job.id, {
            total: p.total,
            done: p.done,
            percent: Math.round((p.done / total) * 100),
            sucesso: p.sucesso ?? p.done,
            falhas: p.falhas ?? 0,
            fase: p.fase,
          });
        },
      }),
    );
    return { jobId: job.id, sync, fonte, status: job.status };
  });
}

function parseSyncInput(body: Record<string, unknown>): SyncInput {
  return {
    dryRun: body.dryRun === true,
    placa: typeof body.placa === "string" ? body.placa : undefined,
    pullOnly: body.pullOnly === true,
    pushOnly: body.pushOnly === true,
    forcePull: body.forcePull === true,
    forcePush: body.forcePush === true,
    faltantes: body.faltantes === true,
    motoristaKey: typeof body.motoristaKey === "string" ? body.motoristaKey : undefined,
    ticket: typeof body.ticket === "string" ? body.ticket : undefined,
    payload: body.payload != null && typeof body.payload === "object" ? body.payload : undefined,
    captcha: typeof body.captcha === "string" ? body.captcha : undefined,
    jsonPath: typeof body.jsonPath === "string" ? body.jsonPath : undefined,
    prazoDias: typeof body.prazoDias === "number" ? body.prazoDias : undefined,
    delayMs: typeof body.delayMs === "number" ? body.delayMs : undefined,
    noRs: body.noRs === true,
    normalizarTitulos: body.normalizarTitulos === true,
    anos: Array.isArray(body.anos)
      ? body.anos.filter((a): a is string => typeof a === "string")
      : typeof body.ano === "string" && body.ano.trim()
        ? [body.ano.trim()]
        : undefined,
    boletosPath: typeof body.boletosPath === "string" ? body.boletosPath : undefined,
    jsonOnly: body.jsonOnly === true,
    fonte:
      body.fonte === "local" || body.fonte === "blob" || body.fonte === "auto"
        ? body.fonte
        : undefined,
    mes: typeof body.mes === "string" ? body.mes : undefined,
    categoria: typeof body.categoria === "string" ? body.categoria : undefined,
  };
}

export function registerSyncRoutes(routes: RouteDef[]): void {
  const meta = compileRoute("/api/sync");
  routes.push({
    method: "GET",
    pattern: meta.regex,
    paramNames: meta.paramNames,
    handler: (ctx) => json(ctx.res, 200, metaSync()),
  });

  const jobsList = compileRoute("/api/sync/jobs");
  routes.push({
    method: "GET",
    pattern: jobsList.regex,
    paramNames: jobsList.paramNames,
    handler: routeAsync(async (ctx) => {
      const limit = Number(ctx.query.get("limit") ?? "20");
      const jobs = await listJobs(Number.isFinite(limit) ? limit : 20);
      json(ctx.res, 200, { total: jobs.length, jobs });
    }),
  });

  const jobDetail = compileRoute("/api/sync/jobs/:id");
  routes.push({
    method: "GET",
    pattern: jobDetail.regex,
    paramNames: jobDetail.paramNames,
    handler: routeAsync(async (ctx) => {
      const job = await getJob(ctx.params.id);
      if (!job) return notFound(ctx, "Job");
      json(ctx.res, 200, job);
    }),
  });

  routes.push({
    method: "DELETE",
    pattern: jobDetail.regex,
    paramNames: jobDetail.paramNames,
    handler: routeAsync(async (ctx) => {
      const ok = await requestCancelJob(ctx.params.id);
      if (!ok) {
        const job = await getJob(ctx.params.id);
        if (!job) return notFound(ctx, "Job");
        return badRequest(ctx, "Job já concluído ou cancelado.");
      }
      const job = await getJob(ctx.params.id);
      json(ctx.res, 200, { ok: true, job });
    }),
  });

  const completo = compileRoute("/api/sync/completo");
  routes.push({
    method: "POST",
    pattern: completo.regex,
    paramNames: completo.paramNames,
    handler: routeAsync(async (ctx) => {
      const body = await readJsonBody<SyncCompletoInput>(ctx.req).catch(() => ({} as SyncCompletoInput));
      const asyncMode = parseBoolQuery(ctx.query.get("async"), body.async === true);

      if (asyncMode) {
        const job = await createJob("completo", body);
        runJobAsync(job.id, () => executarSyncCompleto(body));
        json(ctx.res, 202, { jobId: job.id, status: job.status });
        return;
      }

      const data = await executarSyncCompleto(body);
      json(ctx.res, 200, data);
    }),
  });

  const seguroUpload = compileRoute("/api/sync/seguro/upload");
  routes.push({
    method: "POST",
    pattern: seguroUpload.regex,
    paramNames: seguroUpload.paramNames,
    handler: routeAsync(async (ctx) => {
      try {
        const body = await readJsonBody<{
          ano?: string;
          mes?: string;
          sincronizar?: boolean;
          dryRun?: boolean;
          jsonOnly?: boolean;
          arquivos?: Array<{ nome?: string; conteudo?: string }>;
        }>(ctx.req);

        const ano = body.ano?.trim() || String(new Date().getFullYear());
        const mes = body.mes?.trim();
        if (!mes) return badRequest(ctx, 'Campo "mes" é obrigatório (01–12)');

        const arquivosRaw = body.arquivos ?? [];
        if (!arquivosRaw.length) {
          return badRequest(ctx, 'Informe "arquivos" com pelo menos um PDF (nome + conteudo base64)');
        }

        const arquivos: Array<{ nome: string; conteudo: Buffer }> = [];
        for (const arq of arquivosRaw) {
          const nome = arq.nome?.trim();
          const b64 = arq.conteudo?.trim();
          if (!nome || !b64) {
            return badRequest(ctx, "Cada arquivo precisa de nome e conteudo (base64)");
          }
          arquivos.push({ nome, conteudo: Buffer.from(b64, "base64") });
        }

        const data = await uploadSeguroSync({
          ano,
          mes,
          arquivos,
          sincronizar: body.sincronizar !== false,
          dryRun: body.dryRun === true,
          jsonOnly: body.jsonOnly === true,
        });
        json(ctx.res, 201, data);
      } catch (err) {
        handleServiceError(ctx, err);
      }
    }),
  });

  const syncNome = compileRoute("/api/sync/:nome");
  routes.push({
    method: "POST",
    pattern: syncNome.regex,
    paramNames: syncNome.paramNames,
    handler: routeAsync(async (ctx) => {
      const nome = ctx.params.nome;
      const syncId = normalizarSyncId(nome);
      if (!syncId) {
        return badRequest(ctx, `Sync desconhecido: ${nome}`);
      }

      const body: Record<string, unknown> = await readJsonBody<Record<string, unknown>>(ctx.req).catch(
        () => ({}),
      );
      const input = parseSyncInput(body);
      const asyncMode = parseBoolQuery(ctx.query.get("async"), body.async === true);

      if (asyncMode) {
        const job = await createJob(syncId, input);
        runJobAsync(job.id, () =>
          executarSync(syncId, {
            ...input,
            ...jobProgressHook(syncId, job.id),
          }),
        );
        json(ctx.res, 202, { jobId: job.id, status: job.status, sync: syncId });
        return;
      }

      const data = await executarSync(syncId, input);
      json(ctx.res, 200, data);
    }),
  });

  const veiculoConsultaRoute = compileRoute("/api/sync/veiculo/consulta");
  routes.push({
    method: "GET",
    pattern: veiculoConsultaRoute.regex,
    paramNames: veiculoConsultaRoute.paramNames,
    handler: routeAsync(async (ctx) => {
      try {
        const placa = ctx.query.get("placa")?.trim() || undefined;
        const renavam = ctx.query.get("renavam")?.trim() || undefined;
        const fonteRaw = ctx.query.get("fonte")?.trim() || undefined;
        const fonte = parseVeiculoConsultaFonte(fonteRaw);
        const frota = !placa && !renavam;
        const asyncMode = parseBoolQuery(ctx.query.get("async"), frota || fonte === "todos");

        if (asyncMode) {
          const input = { placa, renavam };

          if (fonte === "todos") {
            const jobs = await Promise.all(
              VEICULO_PORTAIS_CONSULTA.map((f) => dispararJobConsultaPortal(f, input)),
            );
            json(ctx.res, 202, { jobs, status: "pending" });
            return;
          }

          const jobInfo = await dispararJobConsultaPortal(fonte, input);
          json(ctx.res, 202, jobInfo);
          return;
        }

        const data = await consultarVeiculoPortais({ placa, renavam, fonte: fonteRaw });
        json(ctx.res, 200, { data });
      } catch (err) {
        handleServiceError(ctx, err);
      }
    }),
  });
}
