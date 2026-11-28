# Modelo: mensagem detalhes do principal condutor (WhatsApp)

Um bloco por linha da planilha que mudou. Um título no topo. Só sai com a flag `--detalhe` do `scripts/atualizarPrincipalCondutor.ts`. Asteriscos ficam no texto (negrito do WhatsApp).

```
*Detalhes Indicação Principal condutor - consulta dd/mm/aaaa*

*Parceiro - PLACA - Marca/Modelo*
Cliente: Nome do cliente (dd/mm/aaaa a dd/mm/aaaa)
Indicado: texto da situação no período
Aceito: Antes -> Depois
```

Exemplo real (saída do script):

```
*Detalhes Indicação Principal condutor - consulta 28/11/2026*

Felipe | QJB0I83 - VW/FOX CONNECT MB GNV | LEANDRO DA ROSA RODRIGUES
  Aceito: Nao -> Sim, ativo
  Indicada no periodo. Aceita em 23/11/2026 as 09:03. Segue ativa.
```

Campos:

- Cabeçalho: aba da planilha (parceiro) `|` placa `-` marca/modelo da planilha `|` cliente do contrato.
- `Aceito`: valor da coluna Aceito antes da gravação, seta, valor novo. Valores: `Sim, ativo`, `Sim, depois excluido`, `Nao`.
- Linha seguinte: histórico do período, como o SENATRAN informa (indicação, aceite, exclusão, cancelamento, expiração), com data e hora e quem pediu (possuidor ou condutor).

Regras:

- Só linhas que mudaram. Linha sem mudança não aparece.
- Placa sem hífen na mensagem do WhatsApp (FHG0B73). O cabeçalho do script pode ter hífen na marca.
- Sem CPF, CNH, e-mail ou telefone. O histórico pode trazer nomes de condutores anteriores: manter, pois é o que o SENATRAN informa.
- Para o resumo por situação, usar `mensagem-resumo-principal-condutor.md`.

Ver também `mensagem-resumo-principal-condutor.md`.
