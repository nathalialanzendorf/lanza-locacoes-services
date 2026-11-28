# Cursor Agent Skills (projeto worklanza)

Skills em `.cursor/skills/<nome>/SKILL.md` são descobertas pelo Cursor neste repositório.

**Pastas operacionais:** `config/lanza_paths.json` e `.cursor/rules/lanza-diretorios.mdc`.

**Tools (auth/API):** `.cursor/tools/` — ver `.cursor/rules/lanza-tools.mdc`. Skills de sync DETRAN **usam** a tool `detran-sc/`; Rastreame é só tool (skills de cadastro delegam).

| Pasta | Função |
|-------|--------|
| `cadastro-cliente` | CRUD locatário → `lanza.clientes` (+ Rastreame via tool). |
| `cadastro-veiculo` | CRUD veículo → `lanza.veiculos`. |
| `cadastro-despesa` | CRUD débitos parceiro → `lanza.parceiro_despesas` (inclui rastreador fixo R$ 50/mês via `gravar-rastreador`). |
| `cadastro-recebimento` | CRUD recebimentos Rastreame (tool). |
| `cadastro-contrato` | CRUD contrato Word/PDF + `lanza.contratos`. |
| `relatorio-encerramento-contrato` | Acerto de encerramento (sem gravar contrato). |
| `relatorio-prestacao-contas` | Relatório mensal parceiro. |
| **`sync`** | Orquestra **todas** as skills de sync em agentes paralelos (`/sync`). |
| **`sync-infracoes`** | Multas/infrações DETRAN → `lanza.cliente_despesas` (tool DETRAN). |
| **`sync-ipva-licenciamento`** | IPVA/licenciamento DETRAN → `lanza.parceiro_despesas` (tool DETRAN). |
| **`sync-pedagios`** | Passagens em aberto pedagiodigital.com → `lanza.cliente_despesas` (tool Pedágio Digital). |
| `sync-seguro` | PDFs seguro → `lanza.parceiro_despesas`. |
| **`sync-recebimentos`** | Gastos Gerais Rastreame ↔ `lanza.cliente_despesas`. |
| **`sync-cliente`** | Clientes (motoristas) Rastreame ↔ `lanza.clientes`. |
| **`sync-veiculo`** | Veículos (rastreáveis) Rastreame ↔ `lanza.veiculos`. |
| `importar-boletos-seguro` | Lote boletos seguro. |

**Idempotência:** ver [`.cursor/skills/_idempotencia.md`](.cursor/skills/_idempotencia.md) — toda skill de sync deve ser reexecutável sem duplicar.
| `renegociar-debitos` | Renegociação Rastreame (tool). |

**CLI:** `npx tsx src/run.ts …` na raiz do repo.
