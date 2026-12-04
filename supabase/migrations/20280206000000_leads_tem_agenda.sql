-- 20280206000000_leads_tem_agenda.sql
--
-- "Este cliente tem agenda?" numa regra só. É o que a ficha do parceiro usa
-- para filtrar Agendados / Não agendados (e o que o Comando vai usar para a
-- lista "Sem agenda"). Tem agenda quando existe, para o lead, QUALQUER um de:
--
--   1. reunião/compromisso aberto   -> meetings.status = 'scheduled'
--   2. próximo contato aberto       -> agenda_contatos.concluida_em IS NULL
--   3. mensagem agendada por sair   -> scheduled_user_messages.status IN
--                                      ('scheduled', 'sending')
--
-- Falta (no_show), realizada, cancelada, contato fechado e mensagem enviada ou
-- falha NÃO contam: o cliente voltou a ficar sem próximo passo marcado.
--
-- ── Como se usa ──────────────────────────────────────────────────────────
-- Função com UM parâmetro do tipo da tabela é "coluna computada" do PostgREST:
--   supabase.from('leads').select('id').eq('tem_agenda', true)
-- Filtra no servidor sem lista de ids na URL (a ficha tem milhares de leads).
--
-- ── Segurança ────────────────────────────────────────────────────────────
-- SECURITY DEFINER de propósito: agenda_contatos só deixa o dono ver a sua,
-- e "tem agenda" precisa valer para a org inteira (senão o vendedor veria como
-- "sem agenda" um cliente que a colega já agendou). Devolve só um boolean e
-- só roda sobre linhas de lead que a RLS de `leads` já entregou ao chamador.
--
-- Como uma função com parâmetro composto também aparece como /rpc/tem_agenda,
-- ela NÃO confia no lead recebido: exige que a org dele seja uma das do
-- chamador. Sem isso, dava para montar um JSON de lead de outra org e
-- descobrir se aquele id tem agenda.
--
-- Índices que cobrem as três buscas (já existem, nada novo):
--   meetings: idx_meetings_org_lead (organization_id, lead_id)
--   agenda_contatos: agenda_contatos_ativa_uq (organization_id, lead_id, owner_id)
--   scheduled_user_messages: idx_scheduled_user_messages_lead (lead_id, status)
--
-- ADITIVA: uma função nova. Nada existente muda.
-- Rollback: supabase/migrations/rollback/20280206000000_leads_tem_agenda.sql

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

COMMENT ON FUNCTION public.tem_agenda(public.leads) IS
  'Cliente tem agenda: reunião aberta, próximo contato aberto ou mensagem agendada por sair. Coluna computada do PostgREST (filtro Agendados/Não agendados). Só vale para leads de orgs do chamador.';

REVOKE ALL ON FUNCTION public.tem_agenda(public.leads) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.tem_agenda(public.leads) FROM anon;
GRANT EXECUTE ON FUNCTION public.tem_agenda(public.leads) TO authenticated, service_role;
