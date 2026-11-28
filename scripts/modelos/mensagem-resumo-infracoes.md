# Modelo: mensagem resumo das infrações (WhatsApp)

Uma mensagem para a frota toda, com uma seção por status. Asteriscos ficam no texto (negrito do WhatsApp).

```
*Resumo Infrações - consulta dd/mm/aaaa*

*Pagas:*
✅ Parceiro - PLACA - X infrações - R$ x.xxx,xx
...

*Em aberto:*
⚠️ Parceiro - PLACA - X infrações - R$ x.xxx,xx
...

*Em recurso (em aberto):*
🔄 Parceiro - PLACA - X infrações - R$ x.xxx,xx
...

*Justificada:*
📝 Parceiro - PLACA - X infrações - R$ x.xxx,xx
...

*Advertida:*
📢 Parceiro - PLACA - X infrações - R$ x.xxx,xx
...
```

Regras:

- Uma linha por veículo em cada seção, ordenada pelo nome do parceiro.
- Placa sem hífen (FHG0B73). Parceiro como no cadastro da API Lanza (`GET /api/parceiros/vinculos`).
- "1 infração" no singular; "X infrações" no plural. Valor com ponto de milhar e vírgula decimal.
- Pagas, Justificada e Advertida: só autuações a partir de 01/01/2024, com status do DETRAN (`historicoInfracoes`). Não repetir a mesma infração (mesmo número de auto).
- Em aberto: status "Em aberto" no DETRAN (`infracoes`), sem as infrações da seção Em recurso.
- Em recurso: infrações em aberto com resultado de indicação de condutor "DEFERIDO" em `recursosInfracao`. Aparecem só nessa seção.
- Seção Cancelada só aparece se houver infrações nela.
- Sem CPF, CNH, e-mail ou telefone.

Ver também `mensagem-detalhes-infracoes.md` para o detalhe de cada infração.
