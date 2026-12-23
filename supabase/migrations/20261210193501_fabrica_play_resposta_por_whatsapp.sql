-- Admission and send binding for the two existing Fábrica Play workflows.
-- Preserve the WhatsApp ingress, lead registration and native workflow executor.
CREATE TABLE private.fabrica_play_whatsapp_replies (
  execution_id uuid PRIMARY KEY REFERENCES public.workflow_executions(id) ON DELETE CASCADE,
  message_id uuid NOT NULL UNIQUE,
  organization_id uuid NOT NULL,
  workflow_id uuid NOT NULL,
  instance_id uuid NOT NULL,
  phone_number text NOT NULL,
  normalized_phone text NOT NULL,
  lead_id uuid,
  received_at timestamptz NOT NULL,
  admitted_at timestamptz NOT NULL DEFAULT now(),
  send_started_at timestamptz
);

REVOKE ALL ON private.fabrica_play_whatsapp_replies FROM PUBLIC, anon, authenticated;
ALTER TABLE private.fabrica_play_whatsapp_replies ENABLE ROW LEVEL SECURITY;
CREATE INDEX fabrica_play_whatsapp_replies_cooldown
  ON private.fabrica_play_whatsapp_replies (instance_id, normalized_phone, admitted_at DESC);

CREATE FUNCTION private.enqueue_fabrica_play_whatsapp_reply()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
  v_workflow_id uuid;
  v_execution_id uuid;
  v_lead_id uuid;
BEGIN
  -- Authenticated CRM users may insert chat lines. Only the service's inbound
  -- writer may admit an automated reply, even when a client spoofs row fields.
  IF current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
    RETURN NEW;
  END IF;

  v_workflow_id := CASE NEW.instance_id
    WHEN '4bac9c33-033b-4d6d-b3bd-ce9f1c923ee9'::uuid THEN '39b51e4f-39f3-485d-a126-93bce3553430'::uuid
    WHEN '40068af0-7308-4a93-a602-37699156506a'::uuid THEN '86567b37-2f0f-4c42-a5d1-def2f5ef5c96'::uuid
  END;
  IF v_workflow_id IS NULL OR NEW.remote_jid !~ '^[0-9]{10,15}@s[.]whatsapp[.]net$'
     OR NEW.phone_number !~ '^[0-9]{10,15}$'
     OR NEW.normalized_phone !~ '^[0-9]{10,15}$'
     OR NEW."timestamp" NOT BETWEEN now() - interval '15 minutes' AND now() + interval '2 minutes'
     OR NOT EXISTS (
       SELECT 1 FROM public.whatsapp_instances i
       WHERE i.id = NEW.instance_id AND i.organization_id = NEW.organization_id
         AND i.provider = 'uazapi' AND i.reserved_for IS NULL
     )
     OR NOT EXISTS (
       SELECT 1 FROM public.workflows w
       WHERE w.id = v_workflow_id AND w.organization_id = NEW.organization_id AND w.is_active
         AND w.trigger_type = 'webhook_received'
         AND w.trigger_config->>'webhook_key' = 'fabrica_play_whatsapp_inbound'
         AND w.trigger_config->'source_ids' @> jsonb_build_array(NEW.instance_id::text)
     ) THEN
    RETURN NEW;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.instance_id::text || ':' || NEW.normalized_phone, 0));
  IF EXISTS (
    SELECT 1 FROM public.whatsapp_messages m
    WHERE m.id <> NEW.id AND m.organization_id = NEW.organization_id
      AND m.instance_id = NEW.instance_id AND m.normalized_phone = NEW.normalized_phone
      AND m.direction = 'incoming' AND m.received_via = 'webhook'
      AND m.deleted_at IS NULL AND m.is_group IS NOT TRUE
      AND m."timestamp" > NEW."timestamp" - interval '24 hours'
      AND (m."timestamp", m.created_at, m.id) < (NEW."timestamp", NEW.created_at, NEW.id)
  ) OR EXISTS (
    SELECT 1 FROM private.fabrica_play_whatsapp_replies r
    WHERE r.instance_id = NEW.instance_id AND r.normalized_phone = NEW.normalized_phone
      AND r.admitted_at > now() - interval '24 hours'
  ) THEN
    RETURN NEW;
  END IF;

  SELECT l.id INTO v_lead_id FROM public.leads l
  WHERE l.id = NEW.lead_id AND l.organization_id = NEW.organization_id AND l.deleted_at IS NULL;
  INSERT INTO public.workflow_executions
    (workflow_id, organization_id, lead_id, status, context, trigger_dedup_key)
  VALUES (v_workflow_id, NEW.organization_id, v_lead_id, 'running',
    jsonb_build_object('trigger_type', 'webhook_received', 'webhook_key', 'fabrica_play_whatsapp_inbound',
                       'instance_id', NEW.instance_id, 'inbound_at', NEW."timestamp"),
    'fabrica-play:' || NEW.id::text)
  RETURNING id INTO v_execution_id;

  INSERT INTO private.fabrica_play_whatsapp_replies
    (execution_id, message_id, organization_id, workflow_id, instance_id,
     phone_number, normalized_phone, lead_id, received_at)
  VALUES (v_execution_id, NEW.id, NEW.organization_id, v_workflow_id, NEW.instance_id,
          NEW.phone_number, NEW.normalized_phone, v_lead_id, NEW."timestamp")
  ON CONFLICT (message_id) DO NOTHING;
  IF NOT FOUND THEN
    DELETE FROM public.workflow_executions WHERE id = v_execution_id;
  END IF;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  -- The customer message remains visible if admission fails.
  RAISE LOG 'Fábrica Play WhatsApp workflow admission failed (SQLSTATE %)', SQLSTATE;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION private.enqueue_fabrica_play_whatsapp_reply() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER fabrica_play_whatsapp_reply_inbound
  AFTER INSERT ON public.whatsapp_messages
  FOR EACH ROW WHEN (
    NEW.organization_id = 'e50d1371-9c0d-40b7-b9b2-1213a74c167a'::uuid
    AND NEW.instance_id IN ('4bac9c33-033b-4d6d-b3bd-ce9f1c923ee9'::uuid, '40068af0-7308-4a93-a602-37699156506a'::uuid)
    AND NEW.direction = 'incoming' AND NEW.received_via = 'webhook'
    AND NEW.is_group IS NOT TRUE AND NEW.edited IS NOT TRUE AND NEW.deleted_at IS NULL
    AND NEW.remote_jid IS NOT NULL AND NEW.phone_number IS NOT NULL
    AND NEW.normalized_phone IS NOT NULL AND NEW."timestamp" IS NOT NULL
  ) EXECUTE FUNCTION private.enqueue_fabrica_play_whatsapp_reply();

-- The executor receives only the immutable destination admitted by the service.
-- Recheck the active workflow and fixed outbound node immediately before send.
CREATE FUNCTION public.resolve_fabrica_play_whatsapp_reply(
  p_execution_id uuid, p_organization_id uuid, p_node_id text, p_claim boolean DEFAULT false
)
RETURNS TABLE (instance_id uuid, phone_number text, lead_id uuid, message_text text, admitted_at timestamptz)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = ''
AS $function$
  WITH ready AS (
  SELECT r.execution_id, r.instance_id, r.phone_number, l.id AS lead_id,
         n->'data'->>'messageTemplate' AS message_text, r.admitted_at
  FROM private.fabrica_play_whatsapp_replies r
  JOIN public.workflow_executions e ON e.id = r.execution_id
    AND e.organization_id = r.organization_id AND e.workflow_id = r.workflow_id AND e.status = 'processing'
  JOIN public.workflows w ON w.id = r.workflow_id AND w.organization_id = r.organization_id AND w.is_active
    AND w.trigger_type = 'webhook_received' AND w.trigger_config->>'webhook_key' = 'fabrica_play_whatsapp_inbound'
    AND w.trigger_config->'source_ids' @> jsonb_build_array(r.instance_id::text)
  JOIN public.whatsapp_instances i ON i.id = r.instance_id AND i.organization_id = r.organization_id
    AND i.provider = 'uazapi' AND i.reserved_for IS NULL
  LEFT JOIN public.leads l ON l.id = r.lead_id AND l.organization_id = r.organization_id AND l.deleted_at IS NULL
  CROSS JOIN LATERAL jsonb_array_elements(w.definition->'nodes') AS n
  WHERE r.execution_id = p_execution_id AND r.organization_id = p_organization_id
    AND r.organization_id = 'e50d1371-9c0d-40b7-b9b2-1213a74c167a'::uuid
    AND r.admitted_at >= now() - interval '15 minutes'
    AND p_node_id = CASE WHEN extract(isodow FROM r.received_at AT TIME ZONE 'America/Sao_Paulo') IN (6, 7)
                         THEN 'aviso-fim-de-semana' ELSE 'pergunta-produto' END
    AND n->>'id' = p_node_id AND n->>'type' = 'action'
    AND n->'data'->>'actionType' = 'send_whatsapp_message'
    AND n->'data'->>'messageType' = 'texto' AND n->'data'->>'templateMode' = 'free'
    AND n->'data'->>'instanceRoutingPolicy' = 'fixed'
    AND n->'data'->>'whatsappInstanceId' = r.instance_id::text
    AND nullif(btrim(n->'data'->>'messageTemplate'), '') IS NOT NULL
  ), claimed AS (
    UPDATE private.fabrica_play_whatsapp_replies r SET send_started_at = now()
    FROM ready
    WHERE p_claim AND r.execution_id = ready.execution_id AND r.send_started_at IS NULL
    RETURNING r.execution_id
  )
  SELECT ready.instance_id, ready.phone_number, ready.lead_id, ready.message_text, ready.admitted_at
  FROM ready WHERE NOT p_claim OR EXISTS (SELECT 1 FROM claimed);
$function$;
REVOKE ALL ON FUNCTION public.resolve_fabrica_play_whatsapp_reply(uuid, uuid, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_fabrica_play_whatsapp_reply(uuid, uuid, text, boolean) TO service_role;

WITH alvo AS (
  SELECT id, trigger_config || '{"webhook_key":"fabrica_play_whatsapp_inbound"}'::jsonb AS config
  FROM public.workflows
  WHERE organization_id = 'e50d1371-9c0d-40b7-b9b2-1213a74c167a'::uuid
    AND id IN ('39b51e4f-39f3-485d-a126-93bce3553430'::uuid, '86567b37-2f0f-4c42-a5d1-def2f5ef5c96'::uuid)
    AND trigger_type = 'lead_replied'
)
UPDATE public.workflows w
SET trigger_type = 'webhook_received', trigger_config = alvo.config, updated_at = now(),
    description = 'Resposta à primeira mensagem no WhatsApp ou após 24 horas de silêncio. Usa a caixa de origem e o dia da mensagem no horário de Brasília.',
    definition = jsonb_set(w.definition, '{nodes}', (
      SELECT jsonb_agg(CASE WHEN item->>'id' = 'trigger-1' THEN
        item || jsonb_build_object('data', item->'data' ||
          jsonb_build_object('triggerType','webhook_received','config',alvo.config))
        ELSE item END ORDER BY ord)
      FROM jsonb_array_elements(w.definition->'nodes') WITH ORDINALITY AS t(item, ord)
    ))
FROM alvo WHERE w.id = alvo.id;
