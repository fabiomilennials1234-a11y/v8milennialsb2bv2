-- 20280227110000_conversa_apagada_volta_com_mensagem_nova.sql
--
-- Problema: `deleted_at` escondia a conversa para sempre. Se o cliente escrevia
-- de novo, a mensagem entrava no banco e não aparecia na lista de ninguém.
--
-- Regra nova, igual à de um app de mensagens: mensagem recebida DEPOIS da
-- exclusão traz a conversa de volta, só com o que chegou depois.
--
-- Por que uma coluna nova, e não só `deleted_at = NULL`: `deleted_at` é também a
-- marca do cron `purge-deleted-whatsapp-conversations`, que 30 dias depois apaga
-- de verdade as mensagens anteriores à exclusão. Zerar sem guardar a data
-- ressuscitaria na tela um histórico que o admin mandou apagar e cancelaria a
-- purga dele. A data passa para `historico_apagado_ate`: a thread esconde o que
-- é anterior a ela e o cron continua purgando no mesmo prazo.
--
-- Junto:
--   * `soft_delete_whatsapp_conversation` checava "é admin de ALGUMA org" e
--     confiava na org do parâmetro: admin de um cliente apagava conversa de
--     outro. Passa a exigir admin da org da conversa, e a caixa tem de ser dela.
--   * o contador de não lidas deixa de somar conversa apagada: só contava porque
--     era a única pista da mensagem nova (20280227100000).

-- ALTER preso atrás de uma query longa enfileiraria a lista e todo inbound.
SET LOCAL lock_timeout = '3s';

ALTER TABLE public.whatsapp_conversations
  ADD COLUMN IF NOT EXISTS historico_apagado_ate timestamptz;

COMMENT ON COLUMN public.whatsapp_conversations.historico_apagado_ate IS
  'Conversa apagada que voltou com mensagem nova: mensagens até esta data não são exibidas e são purgadas 30 dias depois dela.';

-- ─── 1. Mensagem recebida reabre arquivada E apagada ─────────────────────────
-- Tudo que 20271115000000 documenta segue valendo: nome do gatilho (ordem depois
-- dos `riofix_*`), cláusula WHEN, bloco EXCEPTION e nenhuma leitura fora dele.
CREATE OR REPLACE FUNCTION private.unarchive_conversation_on_inbound()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  BEGIN
    UPDATE public.whatsapp_conversations c
       SET archived_at = NULL,
           historico_apagado_ate = COALESCE(c.deleted_at, c.historico_apagado_ate),
           deleted_at = NULL,
           deleted_by = NULL
     WHERE c.organization_id = NEW.organization_id
       AND c.instance_id = NEW.instance_id
       AND c.normalized_phone = NEW.normalized_phone
       AND ((c.deleted_at IS NULL AND c.archived_at <= NEW."timestamp")
            OR c.deleted_at < NEW."timestamp");
  EXCEPTION WHEN others THEN
    RAISE WARNING 'unarchive_conversation_on_inbound: não aplicado (SQLSTATE %)', SQLSTATE;
  END;
  RETURN NULL;
END
$$;

REVOKE ALL ON FUNCTION private.unarchive_conversation_on_inbound()
  FROM PUBLIC, anon, authenticated, service_role;

-- ─── 2. Apagar exige admin da org dona da conversa ───────────────────────────
CREATE OR REPLACE FUNCTION public.soft_delete_whatsapp_conversation(
  p_instance_id uuid, p_phone_number text, p_organization_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_conversation_id uuid;
BEGIN
  -- Membro ativo de org não suspensa (ou master); depois, admin dela.
  PERFORM public.assert_org_access(p_organization_id);
  IF NOT COALESCE(public.is_org_admin(p_organization_id), false) THEN
    RAISE EXCEPTION 'Apenas administradores podem excluir conversas' USING ERRCODE = '42501';
  END IF;

  -- A caixa pode já não existir (número recriado): nesse caso só a linha da
  -- conversa diz de quem ela é, e o WHERE do upsert abaixo cobre.
  IF EXISTS (SELECT 1 FROM public.whatsapp_instances i
             WHERE i.id = p_instance_id AND i.organization_id <> p_organization_id) THEN
    RAISE EXCEPTION 'Conversa não encontrada' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.whatsapp_conversations AS c
    (organization_id, instance_id, phone_number, deleted_at, deleted_by)
  VALUES (p_organization_id, p_instance_id, p_phone_number, now(), auth.uid())
  ON CONFLICT (instance_id, phone_number)
  DO UPDATE SET deleted_at = now(), deleted_by = auth.uid()
    WHERE c.organization_id = p_organization_id
  RETURNING c.id INTO v_conversation_id;

  IF v_conversation_id IS NULL THEN
    RAISE EXCEPTION 'Conversa não encontrada' USING ERRCODE = '42501';
  END IF;

  RETURN v_conversation_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.soft_delete_whatsapp_conversation(uuid, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.soft_delete_whatsapp_conversation(uuid, text, uuid) TO authenticated, service_role;

-- As colunas de exclusão mandam na purga definitiva, e a RLS deixa qualquer membro
-- dar UPDATE na linha (é como se arquiva). Só as funções DEFINER acima as gravam.
-- INVOKER de propósito: `current_user` é o papel de quem escreve.
CREATE OR REPLACE FUNCTION private.guarda_exclusao_de_conversa()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.deleted_at IS NULL AND NEW.deleted_by IS NULL AND NEW.historico_apagado_ate IS NULL THEN
      RETURN NEW;
    END IF;
  ELSIF NEW.deleted_at IS NOT DISTINCT FROM OLD.deleted_at
    AND NEW.deleted_by IS NOT DISTINCT FROM OLD.deleted_by
    AND NEW.historico_apagado_ate IS NOT DISTINCT FROM OLD.historico_apagado_ate
    -- Linha marcada não muda de conversa: levaria a purga para outro cliente.
    AND ((OLD.deleted_at IS NULL AND OLD.historico_apagado_ate IS NULL)
         OR (NEW.organization_id, NEW.instance_id, NEW.phone_number, NEW.normalized_phone)
            IS NOT DISTINCT FROM
            (OLD.organization_id, OLD.instance_id, OLD.phone_number, OLD.normalized_phone)) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Exclusão de conversa só por soft_delete_whatsapp_conversation' USING ERRCODE = '42501';
END
$$;

REVOKE ALL ON FUNCTION private.guarda_exclusao_de_conversa() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_guarda_exclusao_de_conversa ON public.whatsapp_conversations;
CREATE TRIGGER trg_guarda_exclusao_de_conversa
BEFORE INSERT OR UPDATE ON public.whatsapp_conversations
FOR EACH ROW EXECUTE FUNCTION private.guarda_exclusao_de_conversa();

-- ─── 3. Contador: apagada sai, como a arquivada ──────────────────────────────
DO $contador$
DECLARE
  v_def text := pg_get_functiondef('public.get_unread_counts(uuid[])'::regprocedure);
  v_old text := 'SELECT w.archived_at IS NOT NULL AND w.deleted_at IS NULL';
  v_new text := 'SELECT w.archived_at IS NOT NULL OR w.deleted_at IS NOT NULL';
BEGIN
  IF strpos(v_def, v_new) > 0 THEN RETURN; END IF;
  IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'get_unread_counts: trecho esperado não aparece exatamente uma vez';
  END IF;
  EXECUTE replace(v_def, v_old, v_new);
END
$contador$;

-- ─── 4. Purga: a conversa que voltou não escapa do prazo ─────────────────────
-- `organization_id` no join é barreira de segurança: a RLS deixa um membro gravar
-- linha da própria org apontando para caixa alheia, e o cron roda como postgres.
DO $cron$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule('purge-deleted-whatsapp-conversations', '0 3 * * *', $purga$
DELETE FROM public.whatsapp_messages m USING public.whatsapp_conversations c
 WHERE c.deleted_at IS NOT NULL AND c.deleted_at < now() - interval '30 days'
   AND m.organization_id = c.organization_id
   AND m.instance_id = c.instance_id AND m.phone_number = c.phone_number
   AND m."timestamp" <= c.deleted_at;
DELETE FROM public.whatsapp_messages m USING public.whatsapp_conversations c
 WHERE c.historico_apagado_ate IS NOT NULL AND c.historico_apagado_ate < now() - interval '30 days'
   AND m.organization_id = c.organization_id
   AND m.instance_id = c.instance_id AND m.phone_number = c.phone_number
   AND m."timestamp" <= c.historico_apagado_ate;
DELETE FROM public.whatsapp_conversations c
 WHERE c.deleted_at IS NOT NULL AND c.deleted_at < now() - interval '30 days'
   AND NOT EXISTS (SELECT 1 FROM public.whatsapp_messages m
                    WHERE m.organization_id = c.organization_id
                      AND m.instance_id = c.instance_id AND m.phone_number = c.phone_number
                      AND m."timestamp" > c.deleted_at);
$purga$);
  END IF;
END
$cron$;

-- ─── 5. Traz de volta quem escreveu nos últimos 30 dias e ficou escondido ────
UPDATE public.whatsapp_conversations c
   SET historico_apagado_ate = c.deleted_at, deleted_at = NULL, deleted_by = NULL, archived_at = NULL
 WHERE c.deleted_at IS NOT NULL
   AND EXISTS (
     SELECT 1 FROM public.whatsapp_messages m
      WHERE m.organization_id = c.organization_id AND m.instance_id = c.instance_id
        AND m.normalized_phone = c.normalized_phone AND m.direction = 'incoming'
        AND m.received_via IS DISTINCT FROM 'history_sync'
        AND NOT COALESCE(m.is_group, false) AND m.remote_jid NOT LIKE '%@g.us'
        AND m.deleted_at IS NULL
        AND m."timestamp" > c.deleted_at AND m."timestamp" > now() - interval '30 days');
