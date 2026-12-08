-- 20280210000000_aviso_mensagem_admin_so_do_proprio_numero.sql
--
-- Aviso de mensagem: admin só é interrompida pelo NÚMERO dela (pedido do CTO
-- para a Café Jurerê, 08/12).
--
-- O PROBLEMA
--   20280201000000 deixou a admin receber o aviso quando é dona do lead, mesmo
--   no número de uma vendedora. Na prática as duas admins seguem recebendo
--   conversa de todos os números a que estão vinculadas para supervisionar:
--   12 de 31 avisos da Carolini e 9 de 59 da Fernanda, em 7 dias, vieram de
--   número de vendedora. A queixa é que elas só devem ouvir o próprio número.
--
-- A REGRA (flag aviso_mensagem_admin_so_do_proprio_numero, só na org que a liga)
--   "Número da admin" = número SEM nenhum não-admin ativo vinculado
--   (whatsapp_instance_allowed_members). Admin só recebe aviso de mensagem de
--   número assim. Em número com vendedora vinculada a admin nunca é avisada,
--   seja o lead dela ou não.
--
--   Por que não whatsapp_instances.owner_team_member_id: é o eixo de ENVIO
--   (get_user_write_instance, can_user_write_instance, set_instance_owner). Está
--   vazio na Café Jurerê, e preenchê-lo só para filtrar aviso mudaria de qual
--   número cada pessoa envia.
--
--   Com a flag ligada ela substitui a regra de 20280201000000
--   (aviso_mensagem_admin_so_proprias). Desligada, o corpo se comporta como o de
--   20280209000000.
--
-- O QUE NÃO MUDA
--   - Quem pode LER a conversa: chat, RLS e notifications_whatsapp_scope.
--   - Sino em visão "Todos" (flag visao_meu_todos): a supervisão segue a um clique.
--   - Regra da vendedora (aviso_mensagem_vendedora_so_do_dono).
--   - Push: fn_avisos_pendentes_de_push lê as linhas que nascem aqui.
--
-- Depende de 20280201000000 e 20280209000000.
-- Rollback: supabase/migrations/rollback/20280210000000_aviso_mensagem_admin_so_do_proprio_numero.sql

BEGIN;

SET LOCAL lock_timeout = '3s';

CREATE OR REPLACE FUNCTION public.fn_aviso_de_mensagem()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_user uuid;
  v_name text;
  v_phone text;
  v_phone_norm text;
  v_admin_so_proprias boolean;
  v_vendedora_so_do_dono boolean;
  v_admin_so_do_numero boolean;
  v_numero_tem_vendedora boolean;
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
         COALESCE(o.feature_flags @> '{"aviso_mensagem_vendedora_so_do_dono": true}'::jsonb, false),
         COALESCE(o.feature_flags @> '{"aviso_mensagem_admin_so_do_proprio_numero": true}'::jsonb, false)
    INTO v_admin_so_proprias, v_vendedora_so_do_dono, v_admin_so_do_numero
    FROM public.organizations o WHERE o.id = NEW.organization_id;

  -- Número com vendedora vinculada: independe do escopo e da regra da vendedora.
  SELECT EXISTS (
    SELECT 1
    FROM public.whatsapp_instance_allowed_members a
    JOIN public.team_members tm ON tm.id = a.team_member_id
    WHERE a.whatsapp_instance_id = NEW.instance_id
      AND tm.organization_id = NEW.organization_id
      AND tm.is_active AND tm.role <> 'admin'
  ) INTO v_numero_tem_vendedora;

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
      WHEN d.admin AND v_admin_so_do_numero THEN
        NOT v_numero_tem_vendedora
      WHEN d.admin THEN
        NOT COALESCE(v_admin_so_proprias, false)
        -- Sobre o grupo inteiro, antes do filtro da vendedora (ver 20280209000000).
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
  'Inbound WhatsApp notifications belong to linked number users, grouped by org/number/contact, including conversations without leads. Flag aviso_mensagem_admin_so_do_proprio_numero: admin só recebe de número sem não-admin vinculado. Flag aviso_mensagem_admin_so_proprias (legada): admin só recebe conversa de lead dele ou que nenhum não-admin vinculado receberia. Flag aviso_mensagem_vendedora_so_do_dono: não-admin só recebe conversa de lead dele.';

-- Trigger-only entry point; no client needs to invoke this definer as an RPC.
REVOKE ALL ON FUNCTION public.fn_aviso_de_mensagem() FROM PUBLIC, anon, authenticated;

-- Liga para a Café Jurerê (único pedido).
UPDATE public.organizations
   SET feature_flags = COALESCE(feature_flags, '{}'::jsonb) || '{"aviso_mensagem_admin_so_do_proprio_numero": true}'::jsonb
 WHERE id = '4922638c-4909-494e-ba10-12282ec0b161'
   AND slug = 'cafejurere';

COMMIT;
