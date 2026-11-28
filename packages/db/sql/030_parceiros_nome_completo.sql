-- Parceiros: nome curto (exibição/planilhas) + nome completo (cadastro).

ALTER TABLE lanza.parceiros
  ADD COLUMN IF NOT EXISTS nome_completo TEXT;
