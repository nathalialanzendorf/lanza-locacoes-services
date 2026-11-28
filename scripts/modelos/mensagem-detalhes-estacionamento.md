# Modelo: mensagem detalhes dos estacionamentos (WhatsApp)

Um bloco por veículo, com um aviso por linha de detalhe. Uma linha em branco entre blocos. Asteriscos ficam no texto (negrito do WhatsApp).

```
*Parceiro*
PLACA - Modelo

Data: dd/mm/aaaa - HH:mm:ss
Local: Cidade
Valor: R$ x,xx
Status: Status do aviso

Total: X estacionamentos | R$ x,xx
```

Exemplo:

```
*Felipe*
OZC0B50 - Focus

Data: 21/05/2025 - 09:45:41
Local: Tubarão
Valor: R$ 12,50
Status: Em aberto

Total: 1 estacionamento | R$ 12,50
```

Status do aviso (vem do SigaPay, coluna Status da planilha de débitos):

| Status | Quando usar |
|---|---|
| Em aberto | Aviso com valor, ainda sem pagamento |
| ACT não pode ser regularizado | Aviso sem valor informado, que não pode ser regularizado |

Regras:

- Um bloco por veículo, com o parceiro como no cadastro do app (`Parceiro` em negrito).
- Placa com hífen e modelo: `OZC0B50 - Focus`.
- Ordenar os avisos de cada veículo por data.
- `Data`: data e hora local da notificação (horário de Brasília), não o horário UTC gravado na planilha.
- `Valor`: em reais, com vírgula decimal. Sem valor informado: `sem valor informado`.
- `Total`: quantidade de avisos no singular ou plural ("1 estacionamento", "4 estacionamentos") e a soma dos valores. Avisos sem valor entram no total como R$ 0,00.
- Sem CPF, CNH, e-mail ou telefone.

Ver também `mensagem-resumo-estacionamento.md` para o resumo da frota.
