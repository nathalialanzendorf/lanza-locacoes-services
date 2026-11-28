# Modelo: mensagem detalhes dos estacionamentos (WhatsApp)

Um bloco por veículo, com um aviso por linha de detalhe. Uma linha em branco entre blocos. Asteriscos ficam no texto (negrito do WhatsApp).

```
*Detalhes Débitos Estacionamento - consulta dd/mm/aaaa*

*Parceiro*
PLACA - Modelo

Data: dd/mm/aaaa - HH:mm:ss
Local: Cidade
Valor: R$ x,xx
Status: ÍCONE Status do aviso

Total: X estacionamentos | R$ x,xx
```

Exemplo:

```
*Detalhes Débitos Estacionamento - consulta 28/11/2026*

*Felipe*
OZC0B50 - Focus

Data: 21/05/2025 - 09:45:41
Local: Tubarão
Valor: R$ 12,50
Status: ⚠️ Em aberto

Total: 1 estacionamento | R$ 12,50
```

Status e ícone (o mesmo ícone do resumo):

| Status | Ícone | Quando usar |
|---|---|---|
| Em aberto | ⚠️ | Aviso com valor, ainda sem pagamento |
| ACT não pode ser regularizado | 🚫 | Aviso sem valor informado, que não pode ser regularizado |

Regras:

- Título `*Detalhes Débitos Estacionamento - consulta dd/mm/aaaa*` no topo da mensagem, uma vez só.
- Um bloco por veículo, com o parceiro como no cadastro do app em negrito (`*Parceiro*`).
- Placa sem hífen e modelo curto, só o nome (Focus, Sandero): `OZC0B50 - Focus`.
- Ordenar os avisos de cada veículo por data.
- `Data`: data e hora local da notificação (horário de Brasília), não o horário UTC gravado na planilha.
- `Valor`: em reais, com vírgula decimal. Sem valor informado: `sem valor informado`.
- `Status`: ícone e nome do status da tabela acima, como `⚠️ Em aberto`.
- `Total`: quantidade de avisos no singular ou plural ("1 estacionamento", "4 estacionamentos") e a soma dos valores. Avisos sem valor entram no total como R$ 0,00.
- Sem CPF, CNH, e-mail ou telefone.

Ver também `mensagem-resumo-estacionamento.md` para o resumo da frota.
