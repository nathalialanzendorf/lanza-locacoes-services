/**
 * Mede a leitura dos documentos reais de uma pasta (CNH, CRLV, comprovante de residência).
 *
 * Não imprime nem grava nenhum dado pessoal: só conta, por tipo de documento, quantos
 * campos foram preenchidos e quais campos mais faltam. Os arquivos são identificados por
 * número (#1, #2...). Com `--detalhe` mostra os campos faltantes de cada arquivo, também por número.
 *
 * Rodar:  npx tsx tests/documentos/medirLeitura.ts [pasta] [--detalhe] [--tipo=cnh|crlv|comprovante]
 * Padrão: a pasta `documentosRaiz` de config/lanza_paths.json.
 */
import fs from "node:fs";
import path from "node:path";

import { readLanzaPaths } from "../../src/lib/lanzaPaths.js";
import { lerDocumentoUpload, type DocTipoUpload } from "../../src/lib/documentosParse.js";
type Tipo = DocTipoUpload;

const CAMPOS: Record<Tipo, string[]> = {
  cnh: [
    "nome", "cpf", "dataNascimento", "rg", "filiacao",
    "cnh.numeroRegistro", "cnh.categoria", "cnh.primeiraHabilitacao", "cnh.dataEmissao", "cnh.validade",
  ],
  crlv: ["placa", "chassi", "renavam", "marcaModelo", "anoModelo", "cor", "ufRegistro", "proprietarioNome"],
  "comprovante-residencia": [
    "titular", "endereco.cep", "endereco.logradouro", "endereco.numero",
    "endereco.bairro", "endereco.cidade", "endereco.uf",
  ],
};

const PADROES: { tipo: Tipo; re: RegExp }[] = [
  { tipo: "crlv", re: /crlv/i },
  { tipo: "cnh", re: /\bcnh/i },
  { tipo: "comprovante-residencia", re: /comprov|resid|endere/i },
];

const PULAR_PASTAS = /^(Financeiro|Despesas|Débitos|Proteção|Lanza Locações)/i;

function classificar(nome: string): Tipo | null {
  for (const p of PADROES) if (p.re.test(nome)) return p.tipo;
  return null;
}

function listar(raiz: string, saida: string[] = []): string[] {
  for (const e of fs.readdirSync(raiz, { withFileTypes: true })) {
    const full = path.join(raiz, e.name);
    if (e.isDirectory()) {
      if (!PULAR_PASTAS.test(e.name)) listar(full, saida);
    } else if (/\.(pdf|jpe?g|png)$/i.test(e.name)) {
      saida.push(full);
    }
  }
  return saida;
}

function valor(obj: unknown, caminho: string): unknown {
  return caminho.split(".").reduce<unknown>((o, k) => (o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined), obj);
}

function preenchido(v: unknown): boolean {
  return v !== undefined && v !== null && String(v).trim() !== "";
}

async function main() {
  const args = process.argv.slice(2);
  const detalhe = args.includes("--detalhe");
  const filtroTipo = args.find((a) => a.startsWith("--tipo="))?.slice(7) as Tipo | undefined;
  const pasta = args.find((a) => !a.startsWith("--")) ?? readLanzaPaths().documentosRaiz;
  if (!pasta || !fs.existsSync(pasta)) throw new Error(`Pasta não encontrada: ${pasta}`);

  const arquivos = listar(pasta)
    .map((f) => ({ f, tipo: classificar(path.basename(f)) }))
    .filter((x): x is { f: string; tipo: Tipo } => x.tipo !== null && (!filtroTipo || x.tipo === filtroTipo));

  console.log(`Arquivos de documento encontrados: ${arquivos.length}\n`);

  const resumo = new Map<Tipo, { arquivos: number; preenchidos: number; total: number; faltas: Map<string, number>; falhas: number }>();
  let n = 0;
  for (const { f, tipo } of arquivos) {
    n++;
    const id = `#${n}`;
    const t = resumo.get(tipo) ?? { arquivos: 0, preenchidos: 0, total: 0, faltas: new Map(), falhas: 0 };
    resumo.set(tipo, t);
    t.arquivos++;
    const ext = path.extname(f).toLowerCase().slice(1);
    try {
      const r = await lerDocumentoUpload({
        tipo,
        nomeArquivo: path.basename(f),
        conteudoBase64: fs.readFileSync(f).toString("base64"),
      });
      const faltando: string[] = [];
      for (const c of CAMPOS[tipo]) {
        t.total++;
        if (preenchido(valor(r.campos, c))) t.preenchidos++;
        else {
          faltando.push(c);
          t.faltas.set(c, (t.faltas.get(c) ?? 0) + 1);
        }
      }
      const ok = CAMPOS[tipo].length - faltando.length;
      console.log(`${id} ${tipo} (${ext}): ${ok}/${CAMPOS[tipo].length} campos`);
      if (detalhe && faltando.length) console.log(`     falta: ${faltando.join(", ")}`);
    } catch (err) {
      t.falhas++;
      console.log(`${id} ${tipo} (${ext}): ERRO ${(err as Error).message.slice(0, 120)}`);
    }
  }

  console.log("\n=== Resumo por tipo ===");
  for (const [tipo, t] of resumo) {
    const pct = t.total ? Math.round((t.preenchidos / t.total) * 100) : 0;
    console.log(`\n${tipo}: ${t.arquivos} arquivo(s), ${t.preenchidos}/${t.total} campos (${pct}%), ${t.falhas} erro(s)`);
    const top = [...t.faltas.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
    if (top.length) console.log(`  mais faltantes: ${top.map(([c, q]) => `${c} (${q})`).join(", ")}`);
  }
  // Tesseract mantém o processo vivo: encerra explicitamente.
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
