# Modelo: mensagem resumo do principal condutor (WhatsApp)

Uma mensagem para a frota toda, com uma seção por situação. Asteriscos ficam no texto (negrito do WhatsApp). Gerada pelo `scripts/atualizarPrincipalCondutor.ts` com a flag `--resumo` (ou ao final de cada execução).

```
*Resumo Indicação Principal condutor - consulta dd/mm/aaaa*
Legenda: ✅ aceito | ⚠️ pendente | 🚫 não aceito | ⛔ não indicado
Lidas no SENATRAN: X placas (contas ...)
Lidas no app CNH Digital (Ana): X placas
*Condutor ativo:*
✅ Parceiro - PLACA - Marca/Modelo: Nome do Condutor (aceito dd/mm)
...
*Pendente:*
⚠️ Parceiro - PLACA - Marca/Modelo: Nome do Condutor indicado em dd/mm, aguardando autorização
*Sem indicacao (sem consulta no SENATRAN):*
⛔ Parceiro - PLACA - Marca/Modelo
```

Situação e ícone (a mesma legenda da mensagem):

| Situação | Ícone | Origem |
|---|---|---|
| Aceito | ✅ | `indicacoes` com situação "Aceita", ou tela do app "Indicação aceita" |
| Pendente | ⚠️ | `solicitacoes` aguardando autorização |
| Não aceito | 🚫 | indicação recusada ou expirada sem aceite |
| Não indicado | ⛔ | sem condutor indicado no período atual |

Regras:

- Uma linha por placa, ordenada pelo nome do parceiro (aba da planilha `Principal condutor.xlsx`).
- Placa sem hífen (FHG0B73). Marca/modelo como no cadastro de `database/veiculos.json`.
- Nome do condutor como aparece no SENATRAN ou no app. Quando o histórico tiver outro nome para o mesmo condutor, marcar `- confirmar`.
- Placas lidas só pelo app (Ana) aparecem no cabeçalho como "Lidas no app CNH Digital".
- Seção "Sem indicacao" só para placas sem leitura ou sem condutor indicado. Não afirmar "não indicado" para placa sem consulta.
- Sem CPF, CNH, e-mail, telefone ou número de solicitação.
- Prazo ("aguardando autorização até dd/mm") só na seção Pendente. Ver `mensagem-principal-condutor.mdc`: a mensagem de indicação individual não leva prazo.

Ver também `mensagem-resumo-infracoes.md` e `mensagem-detalhes-infracoes.md` para os outros modelos.
