-- Rollback de 20280216000000_whatsapp_oficial_vinculo_por_telefone.sql
-- Remove gatilho e funções e fecha o CHECK de novo.
-- ANTES de fechar o CHECK, apague os vínculos de whatsapp (senão o ADD CONSTRAINT falha):
DROP TRIGGER IF EXISTS trg_lead_vincula_whatsapp_oficial ON public.leads;
DROP FUNCTION IF EXISTS public.trg_lead_vincula_whatsapp_oficial();
DROP FUNCTION IF EXISTS public.vincular_conversas_whatsapp_leads(uuid, boolean);
DELETE FROM public.lead_social_identities WHERE channel_type = 'whatsapp' AND provider = 'notificame' AND linked_by IS NULL;
ALTER TABLE public.lead_social_identities DROP CONSTRAINT IF EXISTS lead_social_identities_channel_type_check;
ALTER TABLE public.lead_social_identities
  ADD CONSTRAINT lead_social_identities_channel_type_check
  CHECK (channel_type = ANY (ARRAY['instagram'::text, 'facebook'::text]));
-- O cache channel_messages.lead_id gravado pelo backfill não é desfeito aqui:
-- UPDATE channel_messages SET lead_id = NULL WHERE channel = 'whatsapp' AND lead_id IS NOT NULL AND organization_id = '<org>';
NOTIFY pgrst, 'reload schema';
