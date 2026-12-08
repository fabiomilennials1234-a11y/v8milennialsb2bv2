-- Rollback de 20280211000000_tem_agenda_guarda_por_ultimo.sql
-- Restaura a definição de 20280206000000 (guarda de org ANTES dos EXISTS: mais
-- lenta, ~14 s numa org de 13 mil leads, mas funcionalmente igual).
CREATE OR REPLACE FUNCTION public.tem_agenda(l public.leads)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT l.organization_id IN (SELECT g.org_id FROM public.get_my_organization_ids() AS g(org_id))
     AND (
       EXISTS (
         SELECT 1 FROM public.meetings m
          WHERE m.organization_id = l.organization_id
            AND m.lead_id = l.id
            AND m.status = 'scheduled'
       )
       OR EXISTS (
         SELECT 1 FROM public.agenda_contatos a
          WHERE a.organization_id = l.organization_id
            AND a.lead_id = l.id
            AND a.concluida_em IS NULL
       )
       OR EXISTS (
         SELECT 1 FROM public.scheduled_user_messages s
          WHERE s.lead_id = l.id
            AND s.status IN ('scheduled', 'sending')
       )
     );
$$;
