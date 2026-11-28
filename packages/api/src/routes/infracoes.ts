import {
  badRequest,
  compileRoute,
  handleServiceError,
  json,
  notFound,
  parseAtivoQuery,
  parseEmAbertoQuery,
  readJsonBody,
  routeAsync,
  type RouteDef,
} from "../http.js";
import * as infracoesService from "../services/infracoes.js";

export function registerInfracoesRoutes(routes: RouteDef[]): void {
  const list = compileRoute("/api/infracoes");
  routes.push({
    method: "GET",
    pattern: list.regex,
    paramNames: list.paramNames,
    handler: routeAsync(async (ctx) => {
      const emAberto = parseEmAbertoQuery(ctx.query.get("emAberto"));
      const ativo = parseAtivoQuery(ctx.query.get("ativo"));
      const semCondutor = parseAtivoQuery(ctx.query.get("semCondutor"));
      const semCliente = parseAtivoQuery(ctx.query.get("semCliente"));
      json(ctx.res, 200, await infracoesService.listarInfracoesAsync({
        placa: ctx.query.get("placa") ?? undefined,
        veiculoId: ctx.query.get("veiculoId") ?? undefined,
        clienteId: ctx.query.get("clienteId") ?? undefined,
        parceiroId: ctx.query.get("parceiroId") ?? undefined,
        dataInicial: ctx.query.get("dataInicial") ?? undefined,
        dataFinal: ctx.query.get("dataFinal") ?? undefined,
        emAberto,
        ativo,
        semCliente: semCliente === true || semCondutor === true ? true : undefined,
      }));
    }),
  });

  const one = compileRoute("/api/infracoes/:numeroAuto");
  routes.push({
    method: "GET",
    pattern: one.regex,
    paramNames: one.paramNames,
    handler: routeAsync(async (ctx) => {
      const item = await infracoesService.obterInfracao(ctx.params.numeroAuto);
      if (!item) return notFound(ctx, "Infração");
      json(ctx.res, 200, { data: item });
    }),
  });

  const confirmarParceiro = compileRoute("/api/infracoes/:numeroAuto/confirmar-parceiro");
  routes.push({
    method: "POST",
    pattern: confirmarParceiro.regex,
    paramNames: confirmarParceiro.paramNames,
    handler: routeAsync(async (ctx) => {
      const body = await readJsonBody<{ parceiroId?: string | null }>(ctx.req).catch(
        (): { parceiroId?: string | null } => ({}),
      );
      const data = await infracoesService.confirmarParceiroInfracao(
        ctx.params.numeroAuto,
        body.parceiroId,
      );
      json(ctx.res, 200, { data });
    }),
  });

  const confirmarCliente = compileRoute("/api/infracoes/:numeroAuto/confirmar-cliente");
  routes.push({
    method: "POST",
    pattern: confirmarCliente.regex,
    paramNames: confirmarCliente.paramNames,
    handler: routeAsync(async (ctx) => {
      const body = await readJsonBody<{ clienteId?: string | null; condutorId?: string | null }>(
        ctx.req,
      );
      const clienteId = body.clienteId ?? body.condutorId;
      if (!clienteId?.trim()) {
        return badRequest(ctx, 'Campo "clienteId" é obrigatório');
      }
      const data = await infracoesService.confirmarClienteInfracaoApi(
        ctx.params.numeroAuto,
        clienteId.trim(),
      );
      json(ctx.res, 200, { data });
    }),
  });

  const vincularDespesa = compileRoute("/api/infracoes/:numeroAuto/vincular-despesa");
  routes.push({
    method: "POST",
    pattern: vincularDespesa.regex,
    paramNames: vincularDespesa.paramNames,
    handler: routeAsync(async (ctx) => {
      const body = await readJsonBody<{ clienteDespesaId?: string }>(ctx.req);
      if (!body.clienteDespesaId) {
        return badRequest(ctx, 'Campo "clienteDespesaId" é obrigatório');
      }
      const data = await infracoesService.vincularDespesaInfracao(
        ctx.params.numeroAuto,
        body.clienteDespesaId,
      );
      json(ctx.res, 200, { data });
    }),
  });

  const realInfrator = compileRoute("/api/infracoes/:numeroAuto/real-infrator");
  routes.push({
    method: "POST",
    pattern: realInfrator.regex,
    paramNames: realInfrator.paramNames,
    handler: routeAsync(async (ctx) => {
      const body = await readJsonBody<{ realInfrator?: string; situacao?: string | null }>(ctx.req);
      const nome = typeof body.realInfrator === "string" ? body.realInfrator.trim() : "";
      if (!nome) {
        return badRequest(ctx, 'Campo "realInfrator" é obrigatório (nome ou "Sem indicação")');
      }
      const situacao =
        typeof body.situacao === "string" && body.situacao.trim() ? body.situacao.trim() : null;
      try {
        const data = await infracoesService.atualizarRealInfratorInfracao(ctx.params.numeroAuto, {
          realInfrator: nome,
          situacao,
        });
        json(ctx.res, 200, { data });
      } catch (err) {
        handleServiceError(ctx, err);
      }
    }),
  });

  const atribuir = compileRoute("/api/infracoes/atribuir-clientes");
  routes.push({
    method: "POST",
    pattern: atribuir.regex,
    paramNames: atribuir.paramNames,
    handler: routeAsync(async (ctx) => {
      try {
        const body = await readJsonBody<{
          dryRun?: boolean;
          placa?: string;
          prazoDias?: number;
          incluirPedagios?: boolean;
        }>(ctx.req).catch(() => ({}));
        const data = await infracoesService.atribuirClientesInfracoes(body);
        json(ctx.res, 200, { data });
      } catch (err) {
        handleServiceError(ctx, err);
      }
    }),
  });

  const atribuirLegado = compileRoute("/api/infracoes/atribuir-condutores");
  routes.push({
    method: "POST",
    pattern: atribuirLegado.regex,
    paramNames: atribuirLegado.paramNames,
    handler: routeAsync(async (ctx) => {
      try {
        const body = await readJsonBody<{
          dryRun?: boolean;
          placa?: string;
          prazoDias?: number;
          incluirPedagios?: boolean;
        }>(ctx.req).catch(() => ({}));
        const data = await infracoesService.atribuirClientesInfracoes(body);
        json(ctx.res, 200, { data });
      } catch (err) {
        handleServiceError(ctx, err);
      }
    }),
  });
}
