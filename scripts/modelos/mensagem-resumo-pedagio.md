# Modelo: mensagem resumo dos pedágios (WhatsApp)

Uma mensagem para a frota toda, com uma seção por status. Asteriscos ficam no texto (negrito do WhatsApp).

```
*Resumo Débitos Pedágio - consulta 28/11/2026*

*Aguardando pagamento:*
⚠️ Ana Claudia Lanzendorf - QHD7A98 - 1 pedágio - R$ 6,90
⚠️ José André Batista de Jesus - IYR8F19 - 4 pedágios - R$ 13,20
⚠️ José Felipe Barreto Rodrigues - FHG0B73 - 33 pedágios - R$ 111,00
⚠️ José Felipe Barreto Rodrigues - MLW7I09 - 3 pedágios - R$ 9,00
⚠️ José Felipe Barreto Rodrigues - OZC0B50 - 7 pedágios - R$ 21,00
⚠️ José Felipe Barreto Rodrigues - QJB0I83 - 29 pedágios - R$ 100,00
⚠️ Luiz Paulo - IWP5G63 - 1 pedágio - R$ 3,00
⚠️ Luiz Paulo de Oliveira - MLX2H34 - 8 pedágios - R$ 24,00
⚠️ Maicon Lanzendorf - AVU6740 - 11 pedágios - R$ 34,20
⚠️ Maicon Lanzendorf - BBV6A91 - 5 pedágios - R$ 18,00
⚠️ Ramon - MLN0B87 - 3 pedágios - R$ 9,00
⚠️ Regiane Lanzendorf - MKV6268 - 29 pedágios - R$ 99,00
```

Regras:

- Uma seção por status. Hoje só existe "Aguardando pagamento", com o ícone ⚠️ (o mesmo de "Em aberto" nas infrações). Vencido não vira seção: aparece no detalhe.
- Uma linha por veículo: `ÍCONE Parceiro - PLACA - X pedágios - R$ x,xx`, ordenada pelo nome do parceiro.
- Placa sem hífen (FHG0B73). Parceiro como vem da API Lanza (vínculo veículo-parceiro).
- "1 pedágio" no singular; "X pedágios" no plural. Valor com ponto de milhar e vírgula decimal.
- Placa com troca de Mercosul entra com a placa atual (ex.: QJB0883 → QJB0I83; QHD7098 → QHD7A98).
- Veículos sem débito não entram na mensagem; ficam só na planilha.
- Sem CPF, CNH, e-mail ou telefone.

Gerada por `scripts/planilhaDebitosPedagio.ts` em `.cache/pedagio-digital/mensagem-resumo.txt`.

Ver também `mensagem-detalhes-pedagio.md` para o detalhe de cada passagem.
