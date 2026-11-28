# Modelo: mensagem individual de multa (WhatsApp)

Uma mensagem por multa. Gerada por `montarMensagemMulta` em `scripts/lib/mensagemMultaWhatsapp.ts`.

```
*Multas - Parceiro*
*PLACA - Marca/Modelo*
Auto: NUMERO_AUTO
Descrição: DESCRIÇÃO
Local: ENDEREÇO DA INFRAÇÃO
Data infração: dd/mm/aaaa HH:mm
Valor: R$ x,xx (x pontos)


Real infrator: *Nome*
Situação: *...* ÍCONE
Limite para indicação: dd/mm/aaaa   (só se não estiver confirmada)
```

Ícones da situação: ✅ confirmado | ⚠️ pendente | 🚫 expirado / não permite indicação. Real infrator "Sem indicação" leva ⛔.
