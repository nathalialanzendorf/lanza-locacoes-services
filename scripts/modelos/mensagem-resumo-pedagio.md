# Modelo: mensagem resumo dos pedágios (WhatsApp)

Uma mensagem para a frota toda, agrupada por parceiro. Asteriscos ficam no texto (negrito do WhatsApp).

```
*Débitos Pedágio - consulta 28/11/2026*
Total: *134 pedágios* | *R$ 448,30*

*Ana Claudia Lanzendorf - QHD7A98 - Toyota/Etios SD*
1 pedágio | R$ 6,90

*José Felipe Barreto Rodrigues - FHG0B73 - FORD/FIESTA SEDAN 1.6 GNV*
33 pedágios | R$ 111,00
*José Felipe Barreto Rodrigues - MLW7I09 - HYUNDAI/HB20 1.0M COMFOR*
3 pedágios | R$ 9,00
*José Felipe Barreto Rodrigues - OZC0B50 - FORD/FOCUS SE 1.6 SEDAN GNV*
7 pedágios | R$ 21,00
*José Felipe Barreto Rodrigues - QJB0I83 - VW/FOX CONNECT MB GNV*
29 pedágios | R$ 100,00
Subtotal José Felipe Barreto Rodrigues: 72 pedágios | R$ 241,00

*Maicon Lanzendorf - AVU6740 - VW/GOL 1.0*
11 pedágios | R$ 34,20
*Maicon Lanzendorf - BBV6A91 - VW/NOVO GOL TL MBV*
5 pedágios | R$ 18,00
Subtotal Maicon Lanzendorf: 16 pedágios | R$ 52,20
```

Regras:

- Cabeçalho com a data da consulta e o total geral (passagens e valor).
- Uma linha de título por placa: `*Parceiro - PLACA - Marca/Modelo*`, sem ano. Placa sem hífen (FHG0B73).
- Na linha seguinte, a quantidade e o valor da placa: "1 pedágio" no singular; "N pedágios" no plural. Valor com ponto de milhar e vírgula decimal.
- Subtotal do parceiro só quando ele tem mais de uma placa.
- Parceiros em ordem alfabética, com uma linha em branco entre eles.
- Placa com troca de Mercosul entra com a placa atual (ex.: QJB0883 → QJB0I83; QHD7098 → QHD7A98).
- Veículos sem débito não entram na mensagem; ficam só na planilha.
- Sem CPF, CNH, e-mail ou telefone.

Gerada por `scripts/planilhaDebitosPedagio.ts` em `.cache/pedagio-digital/mensagem-resumo.txt`.

Ver também `mensagem-detalhes-pedagio.md` para o detalhe de cada passagem.
