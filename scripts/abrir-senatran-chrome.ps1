# Abre o Chrome com o perfil do SENATRAN (onde você já fez login gov.br) e a porta de controle 9333.
# Antes de rodar: feche TODAS as janelas do Chrome desse perfil (senão o Chrome reaproveita a janela antiga,
# sem a porta de controle). O login continua salvo no perfil; nenhum cookie é copiado.
#
# Uso (a partir de lanza-locacoes-services):
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts/abrir-senatran-chrome.ps1

$chrome = @(
  "C:\Program Files\Google\Chrome\Application\chrome.exe",
  "C:\Program Files (x86)\Google\Chrome\Application\chrome.exe"
) | Where-Object { Test-Path $_ } | Select-Object -First 1

if (-not $chrome) { Write-Error "Chrome não encontrado."; exit 1 }

$perfil = Join-Path $env:TEMP "lanza_chrome_senatran_normal"
$porta = 9333

Start-Process -FilePath $chrome -ArgumentList @(
  "--remote-debugging-port=$porta",
  "--remote-allow-origins=*",
  "--user-data-dir=$perfil",
  "--no-first-run",
  "--no-default-browser-check",
  "https://portalservicos.senatran.serpro.gov.br/#/home"
)

Write-Output "Chrome aberto com o perfil do SENATRAN e porta de controle $porta."
Write-Output "Confira: http://127.0.0.1:$porta/json/version"
