$headers = @{
  Authorization = "Bearer eyJhbGciOiJIUzI1NiJ9.eyJlbWFpbCI6ImxhbnphX2FkbWluQGxhbnphLmxvY2FsIiwibmFtZSI6ImxhbnphX2FkbWluIiwic3ViIjoiOGE1ZTBjN2MtYzNiZC00NTk0LWIyMDMtYTcxNDhjZTA5YTM2IiwiaWF0IjoxNzg0NTk3MDU4LCJleHAiOjE3ODUyMDE4NTh9.r2YB3CpJIMtEKK1FEs6izUfKEBqjEhfc2SDIDkrBl-A"
  Accept = "application/json"
}
Write-Host "=== CLIENTE KLEBER ==="
(Invoke-RestMethod -Uri "https://api.lanzalocacoes.vercel.app/api/clientes/393ebd4f-3290-4c74-a12a-bcb38163093c" -Headers $headers -TimeoutSec 60).data | ConvertTo-Json -Depth 5
Write-Host "=== CONTRATOS KLEBER ==="
(Invoke-RestMethod -Uri "https://api.lanzalocacoes.vercel.app/api/contratos?clienteId=393ebd4f-3290-4c74-a12a-bcb38163093c" -Headers $headers -TimeoutSec 60) | ConvertTo-Json -Depth 4
