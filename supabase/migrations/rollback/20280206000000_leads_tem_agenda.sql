-- Rollback de 20280206000000_leads_tem_agenda.sql
-- Só some a função; nenhuma tabela ou dado foi tocado. O front que filtra por
-- `tem_agenda` passa a receber erro do PostgREST até sair no mesmo deploy.
DROP FUNCTION IF EXISTS public.tem_agenda(public.leads);
