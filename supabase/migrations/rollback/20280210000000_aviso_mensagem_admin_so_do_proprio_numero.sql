-- Rollback de 20280210000000_aviso_mensagem_admin_so_do_proprio_numero.sql
-- Devolve fn_aviso_de_mensagem ao corpo de 20280209000000 (regras das admins
-- por dono do lead e das vendedoras por dono do lead) e tira a flag
-- aviso_mensagem_admin_so_do_proprio_numero. Nada de dado se perde: a função só
-- deixa de criar avisos. Para só desligar o comportamento, basta tirar a flag.

BEGIN;

CREATE OR REPLACE FUNCTION public.fn_aviso_de_mensagem()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_user uuid;
  v_name text;
  v_phone text;
  v_phone_norm text;
  v_admin_so_proprias boolean;
  v_vendedora_so_do_dono boolean;
BEGIN
  IF NEW.direction IS DISTINCT FROM 'incoming' OR NEW.instance_id IS NULL
    OR COALESCE(NEW.is_group, false) OR COALESCE(NEW.sent_by_ai, false)
    OR NEW.received_via = 'history_sync' THEN RETURN NEW; END IF;
  v_phone := regexp_replace(COALESCE(NEW.phone_number, ''), '[^0-9]', '', 'g');
  IF v_phone = '' THEN RETURN NEW; END IF;
  v_phone_norm := public.normalize_brazilian_phone(v_phone);
  SELECT name INTO v_name FROM public.leads
    WHERE id = NEW.lead_id AND organization_id = NEW.organization_id;

  SELECT COALESCE(o.feature_flags @> '{"aviso_mensagem_admin_so_proprias": true}'::jsonb, false),
         COALESCE(o.feature_flags @> '{"aviso_mensagem_vendedora_so_do_dono": true}'::jsonb, false)
    INTO v_admin_so_proprias, v_vendedora_so_do_dono
    FROM public.organizations o WHERE o.id = NEW.organization_id;

  FOR v_user IN
    -- Referenciada duas vezes: materializa, e o escopo roda uma vez por membro.
    WITH destinatarios AS (
      SELECT DISTINCT tm.id AS team_member_id, tm.user_id, (tm.role = 'admin') AS admin,
        EXISTS (
          SELECT 1 FROM public.leads l
          WHERE l.id = NEW.lead_id AND l.organization_id = NEW.organization_id
            AND (
              tm.id IN (l.sale_responsible_id, l.pre_sale_responsible_id,
                        l.closer_id, l.sdr_id, l.responsible_id)
              OR EXISTS (
                SELECT 1 FROM public.lead_owners lo
                WHERE lo.lead_id = l.id AND lo.team_member_id = tm.id
              )
            )
        ) AS dono
      FROM public.whatsapp_instance_allowed_members a
      JOIN public.whatsapp_instances wi ON wi.id = a.whatsapp_instance_id
      JOIN public.team_members tm ON tm.id = a.team_member_id
      WHERE wi.id = NEW.instance_id AND wi.organization_id = NEW.organization_id
        AND tm.organization_id = NEW.organization_id AND tm.is_active AND tm.user_id IS NOT NULL
        AND private.chat_scope_for_recipient(tm.user_id,NEW.organization_id,NEW.lead_id,v_phone_norm)
    )
    SELECT DISTINCT d.user_id
    FROM destinatarios d
    WHERE CASE
      WHEN d.admin THEN
        NOT COALESCE(v_admin_so_proprias, false)
        -- Sobre o grupo inteiro, antes do filtro da vendedora (ver cabeçalho).
        OR NOT EXISTS (SELECT 1 FROM destinatarios v WHERE NOT v.admin)
        OR d.dono
      ELSE
        NOT COALESCE(v_vendedora_so_do_dono, false) OR d.dono
    END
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
      1, COALESCE(NEW.timestamp, now()), NEW.instance_id, v_phone_norm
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
  'Inbound WhatsApp notifications belong to linked number users, grouped by org/number/contact, including conversations without leads. Flag aviso_mensagem_admin_so_proprias: admin só recebe conversa de lead dele ou que nenhum não-admin vinculado receberia. Flag aviso_mensagem_vendedora_so_do_dono: não-admin só recebe conversa de lead dele.';

REVOKE ALL ON FUNCTION public.fn_aviso_de_mensagem() FROM PUBLIC, anon, authenticated;

UPDATE public.organizations
   SET feature_flags = feature_flags - 'aviso_mensagem_admin_so_do_proprio_numero'
 WHERE feature_flags ? 'aviso_mensagem_admin_so_do_proprio_numero';

COMMIT;
