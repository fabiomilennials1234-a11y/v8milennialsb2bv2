-- 20280216000000_whatsapp_oficial_vinculo_por_telefone.sql
--
-- Liga a conversa do WhatsApp OFICIAL (NotificaMe/Meta) ao lead da org por
-- telefone, de forma automática, para a resposta do cliente aparecer na ficha do
-- lead e entrar na fila "clientes esperando".
--
-- ── O problema, medido (Emdisa, 11/12/2026) ──────────────────────────────
--   • `lead_social_identities`: 0 linhas na org (o CHECK só aceitava
--     'instagram' e 'facebook').
--   • 130 mensagens do canal (15 recebidas, 115 enviadas): 0 com `lead_id`.
--   • 11 das 15 respostas casariam com um lead pelo telefone.
--   • "Clientes esperando" do Comando: 0, apesar das respostas.
-- Um disparo para ~850 leads geraria dezenas de respostas sem dono.
--
-- ── A decisão (CTO, 11/12/2026) ──────────────────────────────────────────
-- O desenho original manda vincular só no clique de um humano, porque o fornecedor
-- NÃO assina o corpo do webhook: quem descobrisse o secret poderia postar mensagem
-- forjada. Para o canal oficial a decisão foi vincular por telefone, com estas
-- mitigações, que são o que mantém a premissa de segurança em pé:
--   1. O webhook continua SÓ RESOLVE, NUNCA CRIA. Quem escreve o vínculo é esta
--      migration (função e gatilho em `leads`), a partir de leads que a org JÁ TEM.
--      Mensagem forjada não cria lead nem cria vínculo.
--   2. Telefone que aparece em MAIS DE UM lead da org NÃO é vinculado.
--   3. Vínculo que já aponta para OUTRO lead não é sobrescrito.
--   4. Só orgs com instância NotificaMe de WhatsApp (as demais não são tocadas).
--   5. Cada vínculo novo grava `lead_history` ('social_identity_linked', source
--      'automation'), então dá para auditar quem foi ligado a quê e quando.
--   6. Reversível: DELETE FROM lead_social_identities WHERE provider='notificame'
--      AND channel_type='whatsapp' AND linked_by IS NULL.
-- O que a premissa NÃO cobre, dito com todas as letras: quem tiver o secret do
-- webhook ainda pode injetar TEXTO na conversa de um lead cujo telefone conheça.
-- Não cria lead, não altera dado do lead, não lê nada. Risco aceito.
--
-- ── O que esta migration faz ─────────────────────────────────────────────
--   1. Abre o CHECK de `channel_type` para 'whatsapp'.
--   2. `vincular_conversas_whatsapp_leads(org, dry_run)`: backfill idempotente.
--   3. Gatilho em `leads`: lead novo (ou telefone alterado) é vinculado sozinho.
--
-- ⚠️ `channel_messages` está em supabase_realtime: o backfill vira eventos de
--    postgres_changes. Volume da Emdisa: ~130 linhas.

-- Lock curto: o gatilho em `leads`/`channel_messages` e o ALTER TABLE disputam lock com o
-- tráfego de produção. Melhor falhar em 5 s e repetir do que travar o webhook ou
-- cair em deadlock (visto no teste, 11/12/2026).
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

-- ─── 1. CHECK ───────────────────────────────────────────────────────────────

ALTER TABLE public.lead_social_identities
  DROP CONSTRAINT IF EXISTS lead_social_identities_channel_type_check;
ALTER TABLE public.lead_social_identities
  ADD CONSTRAINT lead_social_identities_channel_type_check
  CHECK (channel_type = ANY (ARRAY['instagram'::text, 'facebook'::text, 'whatsapp'::text]));

-- ─── 2. Backfill ────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.vincular_conversas_whatsapp_leads(
  p_org      uuid,
  p_dry_run  boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_com_fone   int;
  v_ambiguos   int;
  v_candidatos int;
  v_conflitos  int;
  v_novos      int := 0;
  v_backfill   int := 0;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM organizations WHERE id = p_org) THEN
    RAISE EXCEPTION 'organização % não existe', p_org USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM whatsapp_instances WHERE organization_id = p_org AND provider = 'notificame') THEN
    RAISE EXCEPTION 'a organização % não tem instância NotificaMe de WhatsApp', p_org USING ERRCODE = '22023';
  END IF;

  DROP TABLE IF EXISTS pg_temp._cand;
  DROP TABLE IF EXISTS pg_temp._amb;

  CREATE TEMP TABLE _cand ON COMMIT DROP AS
  SELECT l.id AS lead_id, l.name,
         public.canonical_br_whatsapp_id(l.phone_digits) AS chave
    FROM leads l
   WHERE l.organization_id = p_org
     AND l.deleted_at IS NULL
     AND COALESCE(l.phone_digits, '') <> '';
  DELETE FROM _cand WHERE chave !~ '^55[0-9]{10,11}$';
  SELECT count(*) INTO v_com_fone FROM _cand;

  CREATE TEMP TABLE _amb ON COMMIT DROP AS
  SELECT chave FROM _cand GROUP BY chave HAVING count(*) > 1;
  SELECT count(*) INTO v_ambiguos FROM _amb;
  DELETE FROM _cand WHERE chave IN (SELECT chave FROM _amb);
  SELECT count(*) INTO v_candidatos FROM _cand;

  SELECT count(*) INTO v_conflitos
    FROM _cand c
    JOIN lead_social_identities si
      ON si.organization_id = p_org AND si.channel_type = 'whatsapp'
     AND si.external_user_id = c.chave AND si.lead_id <> c.lead_id;

  IF NOT p_dry_run THEN
    WITH ins AS (
      INSERT INTO lead_social_identities
        (organization_id, lead_id, provider, channel_type, external_user_id, display_name, linked_by)
      SELECT p_org, c.lead_id, 'notificame', 'whatsapp', c.chave, c.name, NULL
        FROM _cand c
      ON CONFLICT (organization_id, channel_type, external_user_id) DO NOTHING
      RETURNING lead_id, external_user_id
    )
    INSERT INTO lead_history (lead_id, organization_id, action, description, created_by, source, metadata)
    SELECT i.lead_id, p_org, 'social_identity_linked',
           'Conversa de whatsapp vinculada a este lead (telefone)', NULL, 'automation',
           jsonb_build_object('channel_type', 'whatsapp', 'external_user_id', i.external_user_id,
                              'origem', 'telefone')
      FROM ins i;
    GET DIAGNOSTICS v_novos = ROW_COUNT;

    UPDATE channel_messages m
       SET lead_id = si.lead_id
      FROM lead_social_identities si
     WHERE si.organization_id = p_org
       AND si.channel_type = 'whatsapp'
       AND m.organization_id = p_org
       AND m.channel = 'whatsapp'
       AND m.contact_external_id = si.external_user_id
       AND m.lead_id IS DISTINCT FROM si.lead_id;
    GET DIAGNOSTICS v_backfill = ROW_COUNT;
  END IF;

  RETURN jsonb_build_object(
    'dry_run',            p_dry_run,
    'leads_com_telefone', v_com_fone,
    'vinculaveis',        v_candidatos,
    'ambiguos',           v_ambiguos,
    'conflitos',          v_conflitos,
    'vinculos_novos',     v_novos,
    'mensagens_ligadas',  v_backfill
  );
END
$fn$;

COMMENT ON FUNCTION public.vincular_conversas_whatsapp_leads(uuid, boolean) IS
  'Liga conversas do WhatsApp oficial aos leads da org por telefone (lead_social_identities + cache channel_messages.lead_id). Idempotente; telefone ambíguo e vínculo em outro lead não são tocados; audita em lead_history. Só service_role.';

REVOKE ALL ON FUNCTION public.vincular_conversas_whatsapp_leads(uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.vincular_conversas_whatsapp_leads(uuid, boolean) TO service_role;

-- ─── 3. Gatilho: lead novo / telefone alterado ──────────────────────────────
--
-- Cobre o que o backfill não alcança: os leads que entram todo dia (formulário da
-- Meta). Falha aqui NUNCA pode impedir a criação do lead: o corpo é protegido por
-- EXCEPTION e só emite WARNING.

CREATE OR REPLACE FUNCTION public.trg_lead_vincula_whatsapp_oficial()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_chave text;
BEGIN
  BEGIN
    IF NEW.deleted_at IS NOT NULL OR COALESCE(NEW.phone_digits, '') = '' THEN
      RETURN NEW;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM whatsapp_instances w
                    WHERE w.organization_id = NEW.organization_id AND w.provider = 'notificame') THEN
      RETURN NEW;
    END IF;

    v_chave := public.canonical_br_whatsapp_id(NEW.phone_digits);
    IF v_chave !~ '^55[0-9]{10,11}$' THEN
      RETURN NEW;
    END IF;

    -- Telefone que já existe em OUTRO lead ativo da org: ambíguo, não vincula.
    IF EXISTS (SELECT 1 FROM leads o
                WHERE o.organization_id = NEW.organization_id AND o.deleted_at IS NULL
                  AND o.id <> NEW.id
                  AND public.canonical_br_whatsapp_id(o.phone_digits) = v_chave) THEN
      RETURN NEW;
    END IF;

    INSERT INTO lead_social_identities
      (organization_id, lead_id, provider, channel_type, external_user_id, display_name, linked_by)
    VALUES (NEW.organization_id, NEW.id, 'notificame', 'whatsapp', v_chave, NEW.name, NULL)
    ON CONFLICT (organization_id, channel_type, external_user_id) DO NOTHING;

    IF FOUND THEN
      INSERT INTO lead_history (lead_id, organization_id, action, description, created_by, source, metadata)
      VALUES (NEW.id, NEW.organization_id, 'social_identity_linked',
              'Conversa de whatsapp vinculada a este lead (telefone)', NULL, 'automation',
              jsonb_build_object('channel_type', 'whatsapp', 'external_user_id', v_chave, 'origem', 'telefone'));
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'trg_lead_vincula_whatsapp_oficial: % (%)', SQLERRM, SQLSTATE;
  END;
  RETURN NEW;
END
$fn$;

REVOKE ALL ON FUNCTION public.trg_lead_vincula_whatsapp_oficial() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_lead_vincula_whatsapp_oficial ON public.leads;
CREATE TRIGGER trg_lead_vincula_whatsapp_oficial
  -- `phone_digits` é coluna GERADA a partir de `phone`: `UPDATE OF` só dispara pela
  -- coluna que está no SET, então observamos `phone`.
  AFTER INSERT OR UPDATE OF phone ON public.leads
  FOR EACH ROW
  WHEN (NEW.deleted_at IS NULL AND COALESCE(NEW.phone_digits, '') <> '')
  EXECUTE FUNCTION public.trg_lead_vincula_whatsapp_oficial();

NOTIFY pgrst, 'reload schema';
