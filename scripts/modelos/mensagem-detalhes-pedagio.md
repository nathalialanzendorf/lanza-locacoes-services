# Modelo: mensagem detalhes dos pedágios (WhatsApp)

Um bloco por parceiro, com cada placa e suas passagens. Asteriscos ficam no texto (negrito do WhatsApp).

```
*Detalhes Débitos Pedágio - consulta 28/11/2026*
Total: *134 pedágios* | *R$ 448,30*

*Ana Claudia Lanzendorf*
QHD7A98 - Toyota Etios
Data: 07/09/26 21:42
Local: Gravatai Km59 Leste
Valor: R$ 6,90
Status pedágio: ⚠️ Vencido - Aguardando pagamento
Subtotal: 1 pedágio | R$ 6,90

*José André Batista de Jesus*
IYR8F19 - Peugeot 2008
Data: 21/02/26 17:33
Local: São João do Sul Km 457+530 S
Valor: R$ 4,80
Status pedágio: ⚠️ Vencido - Aguardando pagamento
Data: 27/02/26 14:55
Local: Araranguá Km 404+550 Sul
Valor: R$ 2,40
Status pedágio: ⚠️ Vencido - Aguardando pagamento
Subtotal: 4 pedágios | R$ 13,20
```

Regras:

- Cabeçalho com a data da consulta e o total geral (pedágios e valor).
- Um cabeçalho `*Parceiro*` por parceiro, em negrito. Parceiros em ordem alfabética, com uma linha em branco entre eles.
- Dentro do parceiro, uma linha por placa: `PLACA - Marca Modelo`, sem negrito, com o modelo curto (ex.: `PEUGEOT/2008 STYLE EAT6` vira `Peugeot 2008`; `VW/NOVO GOL TL MBV` vira `VW Gol`).
- Para cada passagem, em ordem de data: `Data: dd/mm/aa HH:mm`, `Local: praça`, `Valor: R$ x,xx` e `Status pedágio`.
- Status: `⚠️ Vencido - Aguardando pagamento` quando vencido e aguardando pagamento; `⚠️ Aguardando pagamento` quando não vencido. Outros status do portal saem como vieram.
- `Subtotal: N pedágios | R$ x` no fim de cada parceiro, com a soma de todas as placas dele.
- Placa com troca de Mercosul entra com a placa atual (ex.: QJB0883 → QJB0I83; QHD7098 → QHD7A98).
- Veículos sem débito não entram na mensagem; ficam só na planilha.
- Sem CPF, CNH, e-mail ou telefone.

Gerada por `scripts/planilhaDebitosPedagio.ts` em `.cache/pedagio-digital/mensagem-detalhada.txt`.

Ver também `mensagem-resumo-pedagio.md` para o resumo por parceiro.
