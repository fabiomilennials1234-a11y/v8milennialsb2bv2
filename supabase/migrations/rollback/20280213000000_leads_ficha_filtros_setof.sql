-- Rollback de 20280213000000_leads_ficha_filtros_setof.sql
-- Remove a função nova. Os cinco campos calculados NÃO voltam por aqui: eles
-- eram lentos sob RLS (3 a 25 s em 13 mil leads) e nenhum chegou ao front. A
-- aba de filtros da Ficha do Parceiro fica sem situação, cidade, etiquetas e
-- negócios até o front sair do ar (ou a flag `ficha_do_parceiro` ser desligada).
DROP FUNCTION IF EXISTS public.leads_ficha(text[], text[], uuid[], text);
NOTIFY pgrst, 'reload schema';
