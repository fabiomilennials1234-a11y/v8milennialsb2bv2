-- Rollback de 20280220000000_funil_qualificados_historico.sql
-- Só funções de leitura: remover não perde dado nenhum. O front, com a flag
-- `funil_qualificados_historico` desligada, não chama nenhuma delas.
-- Ordem: as duas RPCs dependem de `qualificacoes_da_etapa`.

BEGIN;

DROP FUNCTION IF EXISTS public.get_qualificados_lista(uuid, uuid, uuid, text, integer, integer);
DROP FUNCTION IF EXISTS public.get_qualificados_contagem(uuid, uuid, uuid);
DROP FUNCTION IF EXISTS public.qualificacoes_da_etapa(uuid, uuid, uuid);

COMMIT;
