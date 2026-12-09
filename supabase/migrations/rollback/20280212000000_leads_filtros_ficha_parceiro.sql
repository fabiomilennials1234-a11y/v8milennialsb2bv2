-- Rollback de 20280212000000_leads_filtros_ficha_parceiro.sql
-- Os filtros novos da Ficha do Parceiro passam a receber erro do PostgREST até o
-- front sair do ar (ou a flag `ficha_do_parceiro` ser desligada).
DROP FUNCTION IF EXISTS public.filtro_cidades_erp();
DROP FUNCTION IF EXISTS public.lead_tag_ids(public.leads);
DROP FUNCTION IF EXISTS public.lead_negocios_total(public.leads);
DROP FUNCTION IF EXISTS public.lead_negocios_abertos(public.leads);
DROP FUNCTION IF EXISTS public.lead_erp_cidade(public.leads);
DROP FUNCTION IF EXISTS public.lead_erp_situacao(public.leads);
NOTIFY pgrst, 'reload schema';
