# Modelo: mensagem resumo dos estacionamentos (WhatsApp)

Uma mensagem para a frota toda, com uma seção por status. Asteriscos ficam no texto (negrito do WhatsApp).

```
*Resumo Débitos Estacionamento - consulta dd/mm/aaaa*

*Em aberto:*
⚠️ Parceiro - PLACA - X estacionamentos - R$ x,xx
...

*ACT não pode ser regularizado:*
🚫 Parceiro - PLACA - X estacionamentos - R$ 0,00
...
```

Status e ícone (o mesmo ícone do detalhe):

| Status | Ícone | Origem na planilha de débitos |
|---|---|---|
| Em aberto | ⚠️ | Coluna Status = "Em aberto" |
| ACT não pode ser regularizado | 🚫 | Coluna Status = "ACT não pode ser regularizado" |

Regras:

- Uma linha por veículo em cada seção, ordenada pelo nome do parceiro.
- Placa sem hífen (OZC0B50). Parceiro como no cadastro do app.
- "1 estacionamento" no singular; "X estacionamentos" no plural. Valor com ponto de milhar e vírgula decimal.
- ACT não pode ser regularizado: avisos com esse status na planilha de débitos. Aparecem só nessa seção.
- Seção só aparece se houver avisos nela.
- Veículos sem nenhum aviso não entram na mensagem.
- Sem CPF, CNH, e-mail ou telefone.

Ver também `mensagem-detalhes-estacionamento.md` para o detalhe de cada aviso.
