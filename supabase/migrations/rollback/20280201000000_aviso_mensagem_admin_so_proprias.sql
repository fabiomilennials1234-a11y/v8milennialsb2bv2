-- Rollback de 20280201000000_aviso_mensagem_admin_so_proprias.sql
-- Devolve fn_aviso_de_mensagem ao corpo anterior (o de 20271021000013,
-- md5(prosrc) ff38e3e3cc148ce834b33b07606a6d75 em prod) e tira a flag.
-- Nada de dado se perde: a função só deixava de criar avisos.
-- Para só desligar o comportamento, basta tirar a flag da org.

BEGIN;

CREATE OR REPLACE FUNCTION public.fn_aviso_de_mensagem()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_user uuid;
  v_name text;
  v_phone text;
BEGIN
  IF NEW.direction IS DISTINCT FROM 'incoming' OR NEW.instance_id IS NULL
    OR COALESCE(NEW.is_group, false) OR COALESCE(NEW.sent_by_ai, false)
    OR NEW.received_via = 'history_sync' THEN RETURN NEW; END IF;
  v_phone := regexp_replace(COALESCE(NEW.phone_number, ''), '[^0-9]', '', 'g');
  IF v_phone = '' THEN RETURN NEW; END IF;
  SELECT name INTO v_name FROM public.leads
    WHERE id = NEW.lead_id AND organization_id = NEW.organization_id;

  FOR v_user IN
    SELECT DISTINCT tm.user_id
    FROM public.whatsapp_instance_allowed_members a
    JOIN public.whatsapp_instances wi ON wi.id = a.whatsapp_instance_id
    JOIN public.team_members tm ON tm.id = a.team_member_id
    WHERE wi.id = NEW.instance_id AND wi.organization_id = NEW.organization_id
      AND tm.organization_id = NEW.organization_id AND tm.is_active AND tm.user_id IS NOT NULL
      AND private.chat_scope_for_recipient(tm.user_id,NEW.organization_id,NEW.lead_id,public.normalize_brazilian_phone(v_phone))
  LOOP
    INSERT INTO public.notifications AS n (
      organization_id, user_id, type, title, description, link, lead_id,
      entity_id, group_key, event_count, last_event_at, whatsapp_instance_id, whatsapp_phone
    ) VALUES (
      NEW.organization_id, v_user, 'lead_message',
      COALESCE(NULLIF(v_name, ''), NULLIF(NEW.push_name, ''), v_phone),
      left(COALESCE(NEW.content, ''), 140),
      '/chat-whatsapp?instance=' || NEW.instance_id::text || '&phone=' || v_phone,
      NEW.lead_id, NEW.lead_id,
      'msg:' || NEW.organization_id::text || ':' || NEW.instance_id::text || ':' || v_phone,
      1, COALESCE(NEW.timestamp, now()), NEW.instance_id, public.normalize_brazilian_phone(v_phone)
    ) ON CONFLICT (user_id, group_key) WHERE read_at IS NULL AND group_key IS NOT NULL
    DO UPDATE SET event_count = n.event_count + 1,
      last_event_at = GREATEST(n.last_event_at, EXCLUDED.last_event_at),
      title = EXCLUDED.title, description = EXCLUDED.description, link = EXCLUDED.link,
      lead_id = EXCLUDED.lead_id, entity_id = EXCLUDED.entity_id, whatsapp_phone = EXCLUDED.whatsapp_phone;
  END LOOP;
  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.fn_aviso_de_mensagem() IS
  'Inbound WhatsApp notifications belong to linked number users, grouped by org/number/contact, including conversations without leads.';
REVOKE ALL ON FUNCTION public.fn_aviso_de_mensagem() FROM PUBLIC, anon, authenticated;

UPDATE public.organizations
   SET feature_flags = feature_flags - 'aviso_mensagem_admin_so_proprias'
 WHERE feature_flags ? 'aviso_mensagem_admin_so_proprias';

COMMIT;
