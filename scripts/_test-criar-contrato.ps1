$body = @{
  veiculoId = "cf8d3ebe-5246-4e7e-a28d-368173633fc2"
  clienteId = "393ebd4f-3290-4c74-a12a-bcb38163093c"
  semana = 650
  caucao = 1500
  diaPagamento = "todos os sabados"
  inicio = "17/07/2026"
  fim = "15/10/2026"
  dias = 90
  periodo = "3 meses"
} | ConvertTo-Json -Compress

$headers = @{
  Authorization = "Bearer eyJhbGciOiJIUzI1NiJ9.eyJlbWFpbCI6ImxhbnphX2FkbWluQGxhbnphLmxvY2FsIiwibmFtZSI6ImxhbnphX2FkbWluIiwic3ViIjoiOGE1ZTBjN2MtYzNiZC00NTk0LWIyMDMtYTcxNDhjZTA5YTM2IiwiaWF0IjoxNzg0NTk3MDU4LCJleHAiOjE3ODUyMDE4NTh9.r2YB3CpJIMtEKK1FEs6izUfKEBqjEhfc2SDIDkrBl-A"
  Accept = "application/json"
  "Content-Type" = "application/json; charset=utf-8"
}

$sw = [System.Diagnostics.Stopwatch]::StartNew()
try {
  $resp = Invoke-RestMethod -Uri "https://api.lanzalocacoes.vercel.app/api/contratos/criar" -Method POST -Headers $headers -Body $body -TimeoutSec 30
  $sw.Stop()
  Write-Host "OK in $($sw.Elapsed.TotalSeconds)s"
  $resp | ConvertTo-Json -Depth 8
} catch {
  $sw.Stop()
  Write-Host "FAIL after $($sw.Elapsed.TotalSeconds)s: $($_.Exception.Message)"
  if ($_.ErrorDetails.Message) { Write-Host $_.ErrorDetails.Message }
}

Write-Host "=== CONTRATOS KLEBER AFTER ==="
(Invoke-RestMethod -Uri "https://api.lanzalocacoes.vercel.app/api/contratos?clienteId=393ebd4f-3290-4c74-a12a-bcb38163093c" -Headers $headers -TimeoutSec 60) | ConvertTo-Json -Depth 4
