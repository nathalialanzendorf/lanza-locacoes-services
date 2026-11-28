# Modelo: mensagem resumo dos estacionamentos (WhatsApp)

Uma mensagem para a frota toda, com uma seção por status. Asteriscos ficam no texto (negrito do WhatsApp).

```
*Em aberto:*
Parceiro - PLACA - X estacionamentos - R$ x,xx
...

*ACT não pode ser regularizado:*
Parceiro - PLACA - X estacionamentos - R$ 0,00
...

*Total geral:* X estacionamentos - R$ x.xxx,xx
```

Regras:

- Uma linha por veículo em cada seção, ordenada pelo nome do parceiro.
- Placa sem hífen (OZC0B50). Parceiro como no cadastro do app.
- "1 estacionamento" no singular; "X estacionamentos" no plural. Valor com ponto de milhar e vírgula decimal.
- Em aberto: avisos com status "Em aberto" na planilha de débitos.
- ACT não pode ser regularizado: avisos sem valor e sem possibilidade de regularização. Aparecem só nessa seção.
- Seção só aparece se houver avisos nela.
- Veículos sem nenhum aviso não entram na mensagem.
- Sem CPF, CNH, e-mail ou telefone.

Ver também `mensagem-detalhes-estacionamento.md` para o detalhe de cada aviso.
