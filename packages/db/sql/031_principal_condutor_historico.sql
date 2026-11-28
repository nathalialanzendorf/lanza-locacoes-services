-- Histórico de principal condutor por veículo, como o SENATRAN informa (indicações e
-- solicitações), e também as leituras feitas pelo app CNH Digital.
-- Gravado por scripts/atualizarPrincipalCondutor.ts. Só cria tabela nova: não altera dados existentes.
CREATE TABLE IF NOT EXISTS lanza.principal_condutor_historico (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  veiculo_id UUID NOT NULL REFERENCES lanza.veiculos (id) ON DELETE CASCADE,
  -- senatran (portal, por conta gov.br) ou app (leitura manual no CNH Digital)
  origem TEXT NOT NULL CHECK (origem IN ('senatran', 'app')),
  -- indicacao (condutor indicado) ou solicitacao (pedido de indicação)
  tipo TEXT NOT NULL CHECK (tipo IN ('indicacao', 'solicitacao')),
  -- chave estável do registro, para não duplicar a mesma leitura
  chave TEXT NOT NULL UNIQUE,
  condutor_nome TEXT,
  situacao TEXT,
  indicado_em TIMESTAMPTZ,
  aceito_em TIMESTAMPTZ,
  excluido_em TIMESTAMPTZ,
  prazo_em TIMESTAMPTZ,
  motivo TEXT,
  lido_em TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS principal_condutor_historico_veiculo_idx
  ON lanza.principal_condutor_historico (veiculo_id, indicado_em);
