-- Real infrator indicado no SENATRAN e situação da indicação, gravados pelo
-- scripts/atualizarRealInfrator.ts. Só acrescenta colunas nulas: não altera dados existentes.
ALTER TABLE lanza.infracoes ADD COLUMN IF NOT EXISTS real_infrator_indicado TEXT;
ALTER TABLE lanza.infracoes ADD COLUMN IF NOT EXISTS situacao_indicacao TEXT;
ALTER TABLE lanza.infracoes ADD COLUMN IF NOT EXISTS real_infrator_atualizado_em TIMESTAMPTZ;
