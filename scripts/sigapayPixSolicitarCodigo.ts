/**
 * Passo 1 de 2 — pede o SMS do SigaPay PIX e guarda o id.
 *
 *   npx tsx scripts/sigapayPixSolicitarCodigo.ts --phone 48999999999 --placa FHG0B73
 *
 * Depois, em outro comando, rode scripts/sigapayPixVerificarCodigo.ts
 * e digite o código recebido por SMS quando ele pedir.
 */
import { solicitarCodigoPixRegularizacao } from "../src/lib/sigapay/pixRegularizacao.js";
import { ESTADO_FILE, gravarEstado } from "./lib/sigapayPixEstado.js";

const args = process.argv.slice(2);

function valorDe(flag: string): string | undefined {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1]?.trim() : undefined;
}

async function main(): Promise<void> {
  if (args.includes("-h") || args.includes("--help")) {
    console.log(`sigapayPixSolicitarCodigo --phone TELEFONE --placa PLACA

Pede o SMS do SigaPay PIX e grava o id em:
  ${ESTADO_FILE}
Telefone também pode vir de SIGAPAY_PIX_PHONE.`);
    return;
  }

  const phone = valorDe("--phone") ?? process.env.SIGAPAY_PIX_PHONE?.trim();
  const placa = valorDe("--placa");
  if (!phone || !placa) {
    console.error("Use --phone TELEFONE --placa PLACA (ex.: --phone 48999999999 --placa FHG0B73)");
    process.exit(1);
  }

  console.log(`Solicitando SMS para ${placa} (telefone ${phone})…`);
  const r = await solicitarCodigoPixRegularizacao(phone, placa);

  gravarEstado({
    phone: r.phone,
    placa: r.plate,
    id: r.id,
    createdAt: new Date().toISOString(),
  });

  console.log(`OK — id ${r.id} guardado em ${ESTADO_FILE}`);
  console.log("Quando o SMS chegar, rode:");
  console.log("  npx tsx scripts/sigapayPixVerificarCodigo.ts");
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
});
