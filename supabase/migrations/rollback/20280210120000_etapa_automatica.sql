-- rollback/20280210120000_etapa_automatica.sql
--
-- Remove `is_automatic` de `pipeline_stages`.
--
-- Com o front desta feature em produção, a coluna ausente faz o select das
-- etapas falhar. Reverter o front ANTES de rodar isto. O que se perde é a
-- marcação de quais etapas eram automáticas; a flag da org passa a não ter
-- efeito.
--
-- Para só desligar a apresentação sem perder a marcação, prefira:
--
--   UPDATE public.organizations
--      SET feature_flags = feature_flags - 'etapas_automaticas_recolhiveis';

ALTER TABLE public.pipeline_stages DROP COLUMN IF EXISTS is_automatic;
