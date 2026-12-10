DROP TRIGGER IF EXISTS fabrica_play_whatsapp_reply_inbound ON public.whatsapp_messages;

UPDATE public.workflow_executions e
SET status = 'cancelled', completed_at = now(), error = 'Entrada de WhatsApp da Fábrica Play desativada'
FROM private.fabrica_play_whatsapp_replies r
WHERE e.id = r.execution_id AND e.status = 'running' AND r.send_started_at IS NULL;

WITH alvo AS (
  SELECT id, trigger_config - 'webhook_key' AS config
  FROM public.workflows
  WHERE organization_id = 'e50d1371-9c0d-40b7-b9b2-1213a74c167a'::uuid
    AND id IN ('39b51e4f-39f3-485d-a126-93bce3553430'::uuid, '86567b37-2f0f-4c42-a5d1-def2f5ef5c96'::uuid)
    AND trigger_type = 'webhook_received' AND trigger_config->>'webhook_key' = 'fabrica_play_whatsapp_inbound'
)
UPDATE public.workflows w
SET trigger_type = 'lead_replied', trigger_config = alvo.config, updated_at = now(),
    description = CASE WHEN w.id = '39b51e4f-39f3-485d-a126-93bce3553430'::uuid
      THEN 'Recepção de novas conversas reconhecidas no WhatsApp pela caixa Fábrica play - equipamentos. A janela usa horário de Brasília e encaminha o aviso de fim de semana ou a pergunta sobre equipamentos.'
      ELSE 'Recepção de novas conversas reconhecidas no WhatsApp pela caixa Play Pisos. A janela usa horário de Brasília e encaminha o aviso de fim de semana ou a pergunta sobre pisos.'
      END,
    definition = jsonb_set(w.definition, '{nodes}', (
      SELECT jsonb_agg(CASE WHEN item->>'id' = 'trigger-1' THEN
        item || jsonb_build_object('data', item->'data' ||
          jsonb_build_object('triggerType','lead_replied','config',alvo.config))
        ELSE item END ORDER BY ord)
      FROM jsonb_array_elements(w.definition->'nodes') WITH ORDINALITY AS t(item, ord)
    ))
FROM alvo WHERE w.id = alvo.id;

DROP FUNCTION IF EXISTS public.resolve_fabrica_play_whatsapp_reply(uuid, uuid, text, boolean);
DROP FUNCTION IF EXISTS private.enqueue_fabrica_play_whatsapp_reply();
DROP TABLE IF EXISTS private.fabrica_play_whatsapp_replies;
