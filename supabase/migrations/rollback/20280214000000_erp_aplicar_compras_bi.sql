-- Rollback de 20280214000000_erp_aplicar_compras_bi.sql
-- Remove a função. Etapas, etiquetas e datas já gravadas por ela NÃO são desfeitas
-- (são dado de negócio; desfazer movimento de funil é decisão caso a caso).
DROP FUNCTION IF EXISTS public.erp_aplicar_compras_bi(uuid, uuid, text, text, text, jsonb, text, text, boolean);
NOTIFY pgrst, 'reload schema';
