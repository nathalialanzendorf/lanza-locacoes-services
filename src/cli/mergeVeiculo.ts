import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

import {
  assertRelationalStore,
  deleteVinculosByVeiculoFromSql,
  loadParceirosFromSql,
  upsertParceiroRowToSql,
  upsertVeiculoToSql,
  upsertVinculoToSql,
} from "@lanza/db";
import { placasIguais } from "../lib/placa.js";
import { loadVeiculosDbAsync } from "../lib/veiculosDb.js";
import { syncFipeNovoVeiculo } from "./atualizarFipeVeiculos.js";

type Veiculo = Record<string, unknown> & { id?: string; placa?: string };

/** Cadastra ou atualiza o veículo e o vínculo com o proprietário no banco. */
export async function main(argv: string[]): Promise<void> {
  const novoPath = path.resolve(argv[0]!);
  const dono = argv[1]!.trim();
  const novo = JSON.parse(fs.readFileSync(novoPath, "utf8")) as Veiculo;

  await assertRelationalStore();

  const placa = String(novo.placa || "");
  const db = await loadVeiculosDbAsync({ placa });
  const ex = db.veiculos.find((v) => placasIguais(String(v.placa || ""), placa));

  const acao: "atualizado" | "cadastrado" = ex ? "atualizado" : "cadastrado";
  const registro: Veiculo = {
    ...(ex ?? {}),
    ...novo,
    id: ex?.id ?? crypto.randomUUID(),
    atualizadoEm: new Date().toISOString(),
  };
  await upsertVeiculoToSql(registro);

  const chave = dono.toLowerCase();
  const { parceiros } = await loadParceirosFromSql();
  let p = parceiros.find(
    (x) => x.nome.toLowerCase() === chave || (x.nomeCompleto ?? "").toLowerCase() === chave,
  );
  if (!p) {
    p = await upsertParceiroRowToSql({ id: crypto.randomUUID(), nome: dono, ativo: true });
  }

  const vid = String(registro.id);
  await deleteVinculosByVeiculoFromSql(vid);
  await upsertVinculoToSql({ id: crypto.randomUUID(), veiculoId: vid, parceiroId: p.id });

  console.log(`Veiculo ${acao}: ${registro.placa} (id ${vid}) -> proprietario ${p.nome}`);

  if (!process.argv.includes("--no-sync-rastreame")) {
    try {
      const { replicarVeiculoNoRastreame } = await import("../lib/rastreame/rastreaveisSync.js");
      const reg = (await loadVeiculosDbAsync({ veiculoId: vid })).veiculos.find((v) => v.id === vid);
      if (reg) {
        await replicarVeiculoNoRastreame(reg);
        console.log(`     → replicado no Rastreame (key=${reg.rastreameRastreavelKey ?? "novo"})`);
      }
    } catch (e) {
      console.error(
        `     [aviso] falha sync Rastreame: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  if (acao === "cadastrado") {
    await syncFipeNovoVeiculo(String(registro.placa || ""));
  }
}
