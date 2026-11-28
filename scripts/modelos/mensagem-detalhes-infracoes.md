# Modelo: mensagem detalhes das infrações (WhatsApp)

Um bloco por infração. Um cabeçalho por veículo. Uma linha em branco entre blocos. Asteriscos ficam no texto (negrito do WhatsApp).

```
*Detalhes Infrações  - consulta dd/mm/aaaa*

*Multas - Parceiro*
*PLACA - Marca/Modelo*
Auto:
Descrição:
Local: endereço da infração
Data infração: dd/mm/aaaa HH:mm
Valor: R$ x,xx (x pontos)
Status infração: ÍCONE Status
```

Status e ícone (o mesmo ícone do resumo):

| Status | Ícone | Origem no DETRAN |
|---|---|---|
| Em aberto | ⚠️ | `infracoes`, status "Em aberto" |
| Em recurso | 🔄 | `infracoes`, status "Em aberto", com indicação de condutor "DEFERIDO" em `recursosInfracao` |
| Paga | ✅ | `historicoInfracoes`, status "Paga" |
| Justificada | 📝 | `historicoInfracoes`, status "Justificada" |
| Advertida | 📢 | `historicoInfracoes`, status "Advertida" |
| Cancelada | ❌ | `historicoInfracoes`, status "Cancelada" |

Regras:

- Um cabeçalho `*Multas - Parceiro*` por veículo, com o nome do parceiro (ou `Sem parceiro`, depois de conferir o vínculo na API Lanza, `GET /api/parceiros/vinculos`). Marca/modelo também vem da API Lanza.
- Placa com hífen e marca/modelo: `IYR-8F19 - Peugeot/2008 Style EAT6`.
- `Auto`: número do auto de infração, como no DETRAN, sem espaços.
- `Descrição`: texto da infração, como no DETRAN.
- `Data infração`: data e hora da autuação no DETRAN.
- `Valor`: em reais, com vírgula decimal, e pontos entre parênteses. Os pontos vêm da tabela de valor: R$ 88,38 = 3; R$ 130,16 = 4; R$ 195,23 = 5; R$ 293,47 = 7.
- `Status infração`: ícone e nome do status da tabela acima.
- Ordenar as infrações de cada veículo por data.
- Sem CPF, CNH, e-mail ou telefone.

Ver também `mensagem-resumo-infracoes.md` para o resumo por status.
