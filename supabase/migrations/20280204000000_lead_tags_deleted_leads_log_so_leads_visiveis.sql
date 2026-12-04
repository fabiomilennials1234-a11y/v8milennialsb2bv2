-- 20280204000000_lead_tags_deleted_leads_log_so_leads_visiveis.sql
--
-- Vendedor que só vê os próprios leads (leads.view_all=false) ainda lia, de
-- colegas da mesma org:
--   * lead_tags: o vínculo etiqueta<->lead de TODOS os leads da org. A policy
--     permissiva só pergunta `lead_in_my_org(lead_id)` (a org, não o lead).
--     Medido em prod: a maioria dos vínculos lidos era de leads que o vendedor
--     não enxerga. UPDATE e DELETE tinham a mesma checagem frouxa.
--   * deleted_leads_log: nome, telefone, e-mail e snapshot de leads apagados,
--     para qualquer membro da org.
--
-- Correção: policy RESTRICTIVE (soma-se às permissivas e às `strict_owner_*`,
-- não as substitui).
--   lead_tags         -> o lead tem de ser visível para quem consulta, ou seja,
--                        o que a RLS de `leads` já decide (dono, view_all,
--                        gestor, admin...). Uma regra só, sem reimplementar.
--   deleted_leads_log -> o lead já não existe em `leads`; só vê quem enxerga os
--                        leads de todos na org (view_all), gestor, admin ou
--                        master. Vendedor "só os meus" não vê.
--
-- Não muda nada para quem vê tudo (admin, master, view_all=true): o EXISTS em
-- leads passa para eles. INSERT em lead_tags não é tocado: criar lead e etiquetar
-- na sequência continua funcionando mesmo antes de o lead ter dono.
--
-- Reversão: supabase/migrations/rollback/20280204000000_lead_tags_deleted_leads_log_so_leads_visiveis.sql

DROP POLICY IF EXISTS lead_tags_so_leads_visiveis_select ON public.lead_tags;
CREATE POLICY lead_tags_so_leads_visiveis_select ON public.lead_tags
  AS RESTRICTIVE FOR SELECT TO authenticated
  USING (
    (SELECT public.is_master_user())
    OR (SELECT public.is_user_admin())
    OR EXISTS (SELECT 1 FROM public.leads l WHERE l.id = lead_tags.lead_id)
  );

DROP POLICY IF EXISTS lead_tags_so_leads_visiveis_update ON public.lead_tags;
CREATE POLICY lead_tags_so_leads_visiveis_update ON public.lead_tags
  AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (
    (SELECT public.is_master_user())
    OR (SELECT public.is_user_admin())
    OR EXISTS (SELECT 1 FROM public.leads l WHERE l.id = lead_tags.lead_id)
  );

DROP POLICY IF EXISTS lead_tags_so_leads_visiveis_delete ON public.lead_tags;
CREATE POLICY lead_tags_so_leads_visiveis_delete ON public.lead_tags
  AS RESTRICTIVE FOR DELETE TO authenticated
  USING (
    (SELECT public.is_master_user())
    OR (SELECT public.is_user_admin())
    OR EXISTS (SELECT 1 FROM public.leads l WHERE l.id = lead_tags.lead_id)
  );

DROP POLICY IF EXISTS deleted_leads_log_so_quem_ve_todos ON public.deleted_leads_log;
CREATE POLICY deleted_leads_log_so_quem_ve_todos ON public.deleted_leads_log
  AS RESTRICTIVE FOR SELECT TO authenticated
  USING (
    (SELECT public.is_master_user())
    OR (SELECT public.is_user_admin())
    OR organization_id IN (SELECT public.get_my_gestor_organization_ids())
    OR public.has_feature_permission('leads.view_all', organization_id)
  );
