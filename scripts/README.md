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

Atualiza a planilha de multas e baixa o PDF do AIT. Sem `--dry-run`, grava infrações e IPVA pela API.

```powershell
npx tsx scripts/atualizarMultas.ts
npx tsx scripts/detranSolver.ts
```

Flags: `--placa AVU6740` `--dry-run`. No solver: `--so-token` `--setup-cert` `--auto-login`.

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
