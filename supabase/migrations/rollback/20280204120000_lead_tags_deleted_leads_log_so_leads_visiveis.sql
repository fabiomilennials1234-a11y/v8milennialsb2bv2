-- Reversão de 20280204120000_lead_tags_deleted_leads_log_so_leads_visiveis.sql
DROP POLICY IF EXISTS lead_tags_so_leads_visiveis_select ON public.lead_tags;
DROP POLICY IF EXISTS lead_tags_so_leads_visiveis_update ON public.lead_tags;
DROP POLICY IF EXISTS lead_tags_so_leads_visiveis_delete ON public.lead_tags;
DROP POLICY IF EXISTS deleted_leads_log_so_quem_ve_todos ON public.deleted_leads_log;
