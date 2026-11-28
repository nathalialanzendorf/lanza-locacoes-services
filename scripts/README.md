# Scripts da máquina local

Na pasta `lanza-locacoes-services`. Feche o Chrome daquele perfil antes de rodar de novo. Não rode dois scripts da mesma porta ao mesmo tempo.

```powershell
cd D:\Dropbox\Aworklanza\lanza-locacoes-services
```

## SENATRAN (porta 9333)

Conta 1 entra com o certificado A1. As outras são manuais. Não envia indicação.

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/abrir-senatran-chrome.ps1
npx tsx scripts/atualizarPrincipalCondutor.ts
npx tsx scripts/atualizarRealInfrator.ts
```

Principal condutor grava `G:\My Drive\Lanza Locações\Principal condutor.xlsx`. Real infrator grava as colunas K e L de `Multas por placa - resumo.xlsx`.

Flags: `--placa FHG0B73` `--dry-run` `--manual` `--planilha "caminho.xlsx"`. Principal condutor também aceita `--de-cache`.

## DETRAN SC — multas (porta 9222)

Atualiza a planilha de multas e baixa o PDF do AIT. Sem `--dry-run`, grava infrações e IPVA pela API e atualiza a planilha. Nos dois modos, mostra as mensagens de resumo e de detalhes. `--dry-run` não grava planilha, API, PDFs nem JSON.

```powershell
npx tsx scripts/atualizarMultas.ts
npx tsx scripts/detranSolver.ts
```

Flags: `--placa AVU6740` `--dry-run`. No solver: `--so-token` `--setup-cert` `--auto-login`.

Frota, veículos (marca/modelo, RENAVAM) e parceiros vêm sempre da API Lanza (`/api/veiculos`, `/api/parceiros`, `/api/parceiros/vinculos`). Se a API falhar, a frota vem da planilha `Contratos - frota.xlsx` (só placa, modelo, parceiro e situação "ativo"). Ela não tem RENAVAM, então nesse caso nada é consultado no DETRAN e o script para antes de abrir o Chrome.

## Pedágio Digital (porta 9225)

Lê a resposta de débitos do Chrome já logado. Não gera token nem resolve captcha. Abra o Chrome de depuração em `https://www.pedagiodigital.com/`, entre com o Gmail da Lanza e clique em consultar quando o script avisar "aguardando".

```powershell
$chrome = "$env:ProgramFiles\Google\Chrome\Application\chrome.exe"
Start-Process $chrome -ArgumentList "--remote-debugging-port=9225","--remote-allow-origins=*","--user-data-dir=$PWD\.cache\pedagio-digital\chrome-profile","https://www.pedagiodigital.com/"
npx tsx scripts/lerDebitosPedagioCdp.ts
npx tsx scripts/lerDebitosPedagioCdp.ts --dry-run
```

- Modo normal: grava na API Lanza Locações, atualiza `G:\My Drive\Lanza Locações\Débitos Pedágio.xlsx` e gera as mensagens (resumo e detalhes) em `.cache/pedagio-digital/`.
- `--dry-run`: consulta em simulação, gera e mostra as duas mensagens e não grava na planilha nem na API.
- Com o JSON já capturado: `npx tsx scripts/gravarDebitosPedagio.ts <arquivo.json> [--dry-run]`.
- Frota, veículos e parceiros vêm sempre da API Lanza Locações. Se a API não responder, a planilha usa `G:\My Drive\Lanza Locações\Contratos - frota.xlsx` como fallback (ou o caminho em `CONTRATOS_FROTA_XLSX`). Nesse caso os nomes dos parceiros são os da planilha.
- Modelos das mensagens: `scripts/modelos/mensagem-resumo-pedagio.md` e `scripts/modelos/mensagem-detalhes-pedagio.md`.

## Login dos portais

Abre o Chrome, espera o login e grava o token no ambiente do Windows. Reabra o terminal depois.

```powershell
.\scripts\login-todos.ps1
.\scripts\login-detran-sc.ps1
.\scripts\login-detran-rs.ps1
.\scripts\login-pedagio.ps1
.\scripts\login-sigapay.ps1
.\scripts\login-rastreame.ps1
```

`-Fresh` limpa o perfil. `-SkipDetranSc` (e os equivalentes) pula um portal. `-ContinueOnError` segue se um falhar.

## Bridges

Para a app pedir "Capturar sessão" neste PC. Ctrl+C encerra.

```powershell
npm run capture-bridges-all
npm run capture-bridges-stop
```
