-- 20280210120000_etapa_automatica.sql
-- ROLLBACK pareado: rollback/20280210120000_etapa_automatica.sql
--
-- `is_automatic` marca a etapa em que o card passa sozinho: a automação manda
-- a mensagem e move o card, e ninguém precisa abrir a coluna. O quadro do
-- funil usa a marca (atrás da flag de org `etapas_automaticas_recolhiveis`)
-- para pintar a borda de azul e deixar a coluna ser minimizada.
--
-- Expand puro: coluna nova, `NOT NULL DEFAULT false`. Nenhuma etapa muda de
-- comportamento até alguém marcar a etapa E a org ligar a flag. Postgres 11+
-- não reescreve a tabela para default constante.
--
-- Fora de escopo: nenhuma etapa é marcada aqui. A marcação de cada org é
-- decisão de operação (UPDATE por org, ver o runbook da Emdisa).

ALTER TABLE public.pipeline_stages
  ADD COLUMN IF NOT EXISTS is_automatic boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.pipeline_stages.is_automatic IS
  'Etapa em que o card passa por automação, sem atendimento humano. Só afeta a apresentação do quadro (borda azulada e minimizar) quando a org liga a flag etapas_automaticas_recolhiveis.';
