$headers = @{
  Authorization = "Bearer eyJhbGciOiJIUzI1NiJ9.eyJlbWFpbCI6ImxhbnphX2FkbWluQGxhbnphLmxvY2FsIiwibmFtZSI6ImxhbnphX2FkbWluIiwic3ViIjoiOGE1ZTBjN2MtYzNiZC00NTk0LWIyMDMtYTcxNDhjZTA5YTM2IiwiaWF0IjoxNzg0NTk3MDU4LCJleHAiOjE3ODUyMDE4NTh9.r2YB3CpJIMtEKK1FEs6izUfKEBqjEhfc2SDIDkrBl-A"
  Accept = "application/json"
}
Invoke-RestMethod -Uri "https://api.lanzalocacoes.vercel.app/api/contratos?placa=OZC-0B50" -Headers $headers -TimeoutSec 60 | ConvertTo-Json -Depth 6
