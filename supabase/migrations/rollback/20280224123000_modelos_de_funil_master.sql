-- rollback/20280224123000_modelos_de_funil_master.sql
--
-- Remove a RPC e as 3 tabelas de modelos de funil. Funis já criados na org
-- por um modelo NÃO são apagados: são funis comuns da org.
-- Reverter o front (modal de modelos) ANTES de rodar isto.

DROP FUNCTION IF EXISTS public.master_aplicar_modelo_de_funil(uuid, text, text);
DROP TABLE IF EXISTS public.funnel_model_variants;
DROP TABLE IF EXISTS public.funnel_model_pipelines;
DROP TABLE IF EXISTS public.funnel_models;
