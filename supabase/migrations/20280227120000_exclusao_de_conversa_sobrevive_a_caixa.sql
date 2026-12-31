-- 20280227120000_exclusao_de_conversa_sobrevive_a_caixa.sql
--
-- Problema: a data de exclusão da conversa mora na linha de
-- `whatsapp_conversations`, e essa linha some em dois casos em que as mensagens
-- ficam: quando a caixa é excluída (DELETE do proxy + CASCADE da FK) e quando a
-- purga de 30 dias remove a conversa. Recriada a caixa com o mesmo número, o chat
-- junta as mensagens das caixas antigas (`whatsapp_chip_instance_ids`) e o
-- histórico que o admin apagou reaparecia.
--
-- A data passa a ser copiada para uma lápide quando a linha some, e
-- `cortes_de_historico` responde por ela, valendo para todas as caixas do mesmo
-- número. Nenhuma mensagem é apagada aqui, e a purga não muda.
--
-- Junto, os dois textos derivados que mantinham o apagado visível:
--   * `whatsapp_conversation_summary` (prévia da lista): a lista só esconde a
--     conversa enquanto a linha dela existe; sem a linha, a prévia voltava.
--   * `conversation_summaries` (resumo da IA na ficha do lead): sai na exclusão.
--
-- Aplicar em BEGIN … COMMIT: `SET LOCAL` não vale fora de transação.
SET LOCAL lock_timeout = '3s';

CREATE TABLE IF NOT EXISTS private.historico_apagado (
  organization_id  uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  -- Sem FK: é o uuid histórico da caixa, que sobrevive a ela.
  instance_id      uuid NOT NULL,
  normalized_phone text NOT NULL,
  apagado_ate      timestamptz NOT NULL,
  PRIMARY KEY (organization_id, normalized_phone, instance_id)
);
ALTER TABLE private.historico_apagado ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.historico_apagado FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.historico_apagado IS
  'Lápide da exclusão de conversa cuja linha em whatsapp_conversations não existe mais.';

CREATE INDEX IF NOT EXISTS idx_whatsapp_conversations_exclusao
  ON public.whatsapp_conversations (organization_id, normalized_phone)
  WHERE deleted_at IS NOT NULL OR historico_apagado_ate IS NOT NULL;

-- A própria caixa e as que têm (ou tiveram) o mesmo número na org. Lê as duas
-- tabelas porque a caixa pode estar viva (o proxy apaga as conversas antes dela)
-- ou já só na fila de reap (CASCADE).
CREATE OR REPLACE FUNCTION private.caixas_do_mesmo_numero(p_org uuid, p_instance uuid)
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  WITH caixas AS (
    SELECT w.id, regexp_replace(w.phone_number, '[^0-9]', '', 'g') AS numero
      FROM public.whatsapp_instances w WHERE w.organization_id = p_org
    UNION
    SELECT q.instance_id, regexp_replace(q.phone_number, '[^0-9]', '', 'g')
      FROM public.whatsapp_instance_reap_queue q WHERE q.organization_id = p_org
  )
  SELECT p_instance
  UNION
  SELECT irma.id
    FROM caixas dona JOIN caixas irma ON irma.numero = dona.numero
   WHERE dona.id = p_instance AND length(dona.numero) >= 10 AND irma.id IS NOT NULL
$$;
REVOKE ALL ON FUNCTION private.caixas_do_mesmo_numero(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION private.guardar_exclusao_de_conversa()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  -- Org sendo excluída: a linha dela já não existe e a FK derrubaria a cascata.
  INSERT INTO private.historico_apagado AS h (organization_id, instance_id, normalized_phone, apagado_ate)
  SELECT o.id, OLD.instance_id, OLD.normalized_phone, GREATEST(OLD.deleted_at, OLD.historico_apagado_ate)
    FROM public.organizations o
   WHERE o.id = OLD.organization_id
  ON CONFLICT (organization_id, normalized_phone, instance_id)
  DO UPDATE SET apagado_ate = GREATEST(h.apagado_ate, EXCLUDED.apagado_ate);

  -- Só a prévia de mensagem apagada; se chegou algo depois, ela fica.
  DELETE FROM public.whatsapp_conversation_summary s
   WHERE s.organization_id = OLD.organization_id
     AND s.normalized_phone = OLD.normalized_phone
     AND s.instance_id IN (SELECT private.caixas_do_mesmo_numero(OLD.organization_id, OLD.instance_id))
     AND s.last_message_time <= GREATEST(OLD.deleted_at, OLD.historico_apagado_ate);
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION private.guardar_exclusao_de_conversa() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_guardar_exclusao_de_conversa ON public.whatsapp_conversations;
CREATE TRIGGER trg_guardar_exclusao_de_conversa
AFTER DELETE ON public.whatsapp_conversations
FOR EACH ROW
WHEN (OLD.normalized_phone IS NOT NULL
      AND (OLD.deleted_at IS NOT NULL OR OLD.historico_apagado_ate IS NOT NULL))
EXECUTE FUNCTION private.guardar_exclusao_de_conversa();

-- Resumo da IA escrito antes da exclusão conta o que foi apagado. É derivado: o
-- próximo é gerado só com o que veio depois.
CREATE OR REPLACE FUNCTION private.descartar_resumo_de_conversa_apagada()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.deleted_at IS NOT DISTINCT FROM OLD.deleted_at THEN RETURN NULL; END IF;
  DELETE FROM public.conversation_summaries r
   WHERE r.organization_id = NEW.organization_id
     AND (r.instance_id IS NULL
          OR r.instance_id IN (SELECT private.caixas_do_mesmo_numero(NEW.organization_id, NEW.instance_id)))
     AND r.lead_id IN (SELECT m.lead_id FROM public.whatsapp_messages m
                        WHERE m.organization_id = NEW.organization_id
                          AND m.normalized_phone = NEW.normalized_phone);
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION private.descartar_resumo_de_conversa_apagada() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_descartar_resumo_de_conversa_apagada ON public.whatsapp_conversations;
CREATE TRIGGER trg_descartar_resumo_de_conversa_apagada
AFTER INSERT OR UPDATE OF deleted_at ON public.whatsapp_conversations
FOR EACH ROW WHEN (NEW.deleted_at IS NOT NULL)
EXECUTE FUNCTION private.descartar_resumo_de_conversa_apagada();

-- DEFINER de propósito: se a RLS escondesse a linha da conversa de quem ainda lê
-- as mensagens, a ausência da data mostraria o histórico apagado.
CREATE OR REPLACE FUNCTION public.cortes_de_historico(p_org uuid, p_phones text[])
RETURNS TABLE (instance_id uuid, normalized_phone text, apagado_ate timestamptz)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM public.assert_org_access(p_org);
  RETURN QUERY
  WITH marcas AS (
    SELECT c.instance_id AS caixa, c.normalized_phone AS fone,
           GREATEST(c.deleted_at, c.historico_apagado_ate) AS ate
      FROM public.whatsapp_conversations c
     WHERE c.organization_id = p_org AND c.normalized_phone = ANY (p_phones)
       AND (c.deleted_at IS NOT NULL OR c.historico_apagado_ate IS NOT NULL)
    UNION ALL
    SELECT h.instance_id, h.normalized_phone, h.apagado_ate
      FROM private.historico_apagado h
     WHERE h.organization_id = p_org AND h.normalized_phone = ANY (p_phones)
  )
  SELECT irma.id, m.fone, max(m.ate)
    FROM marcas m
   CROSS JOIN LATERAL private.caixas_do_mesmo_numero(p_org, m.caixa) AS irma(id)
   GROUP BY irma.id, m.fone;
END
$$;
REVOKE ALL ON FUNCTION public.cortes_de_historico(uuid, text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cortes_de_historico(uuid, text[]) TO authenticated, service_role;
