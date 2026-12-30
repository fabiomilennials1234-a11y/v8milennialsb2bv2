-- 20280227090000_admin_acompanha_leitura_da_equipe.sql
--
-- "A equipe lê, o admin acompanha" (pedido da Riofix, decisão do CTO 30/12/2026).
--
-- `conversation_read_state` é POR USUÁRIO: o vendedor abria a conversa e ela
-- continuava não lida para cada admin, até que o próprio admin abrisse.
--
-- Regra, só em org com a flag `admin_acompanha_leitura` (organizations.feature_flags):
--   * um membro da equipe (vendedor ou admin) abre a conversa → ela fica lida
--     também para os admins ativos da org;
--   * EXCEÇÃO: o admin que é responsável (ou co-dono) do lead da conversa só
--     deixa de vê-la como não lida quando ELE abrir;
--   * a leitura NUNCA é propagada para vendedor: um admin espiando não apaga o
--     aviso de quem atende;
--   * conta master (suporte Torque) abrindo não propaga nada.
--
-- Por que trigger na tabela: há três caminhos de gravação (RPC
-- mark_conversation_read e upserts diretos do canal oficial e do Instagram).
-- A regra num ponto só cobre os três sem mudar RPC quente nem o front.
--
-- Invariantes:
--   * só propaga leitura genuína (NEW.user_id = auth.uid()). O webhook
--     (service_role, sem auth.uid()) e as linhas que o próprio trigger grava não
--     propagam: não há recursão;
--   * quem lê precisa ser membro ativo da org, ler a caixa e ver a conversa. O
--     upsert direto aceita conversation_key arbitrária e não pode virar um jeito
--     de esconder dos admins uma conversa que a pessoa não vê;
--   * marca limitada a now(): last_read_at vem do cliente, e uma data futura
--     esconderia mensagens que ainda não chegaram;
--   * last_read_at do admin só avança; marked_unread (lembrete manual) intacto;
--   * falha na propagação nunca impede a pessoa de marcar a própria leitura.
--     lock_timeout < deadlock_timeout (1 s): dois admins abrindo a mesma conversa
--     ao mesmo tempo cedem aqui, em vez de derrubar a transação do outro.
--
-- Ligar numa org: supabase/ops/ligar-admin-acompanha-leitura.sql

-- Caixa da chave, ou NULL. Existem chaves antigas `whatsapp:unknown:<telefone>`:
-- um cast direto derrubaria a limpeza única inteira.
CREATE OR REPLACE FUNCTION private.caixa_da_chave_de_conversa(p_conversation_key text)
RETURNS uuid
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v_caixa text := split_part(p_conversation_key, ':', 2);
BEGIN
  IF v_caixa !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RETURN NULL;
  END IF;
  RETURN v_caixa::uuid;
END;
$$;

-- Leads vivos por trás de uma chave de leitura (`canal:caixa:interlocutor`).
-- Chave malformada ou de canal desconhecido → nenhum lead.
CREATE OR REPLACE FUNCTION private.leads_da_chave_de_conversa(p_org uuid, p_conversation_key text)
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT v.id
    FROM private.leads_vivos_do_numero(
           p_org,
           CASE split_part(p_conversation_key, ':', 1)
             WHEN 'whatsapp' THEN split_part(p_conversation_key, ':', 3)
             WHEN 'whatsapp_oficial' THEN public.normalize_brazilian_phone(split_part(p_conversation_key, ':', 3))
           END) AS v(id)
  UNION
  -- Lead que a LISTA mostra na conversa. O telefone do cadastro pode ter mudado,
  -- ou ter sido gravado com 0 no DDD, e a conversa segue vinculada ao lead.
  SELECT l.id
    FROM public.whatsapp_conversation_summary s
    JOIN public.leads l
      ON l.id = s.lead_id
     AND l.organization_id = p_org
     AND l.deleted_at IS NULL
   WHERE split_part(p_conversation_key, ':', 1) = 'whatsapp'
     AND s.organization_id = p_org
     AND s.instance_id = private.caixa_da_chave_de_conversa(p_conversation_key)
     AND s.normalized_phone = split_part(p_conversation_key, ':', 3)
  UNION
  SELECT l.id
    FROM public.lead_social_identities si
    JOIN public.leads l
      ON l.id = si.lead_id
     AND l.organization_id = p_org
     AND l.deleted_at IS NULL
   WHERE si.organization_id = p_org
     AND si.channel_type = CASE split_part(p_conversation_key, ':', 1)
                             WHEN 'whatsapp_oficial' THEN 'whatsapp'  -- vocabulário da tabela
                             WHEN 'whatsapp' THEN NULL
                             ELSE split_part(p_conversation_key, ':', 1)
                           END
     AND si.external_user_id = split_part(p_conversation_key, ':', 3);
$$;

-- Admins que acompanham a leitura desta conversa: ativos, menos os responsáveis
-- pelo lead. Número repetido em vários cadastros protege o responsável de qualquer um.
CREATE OR REPLACE FUNCTION private.admins_que_acompanham_leitura(p_org uuid, p_conversation_key text)
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  WITH leads_da_conversa AS (
    SELECT c.id
      FROM private.leads_da_chave_de_conversa(p_org, p_conversation_key) AS c(id)
  ),
  responsaveis AS (
    SELECT r.team_member_id
      FROM leads_da_conversa c
      JOIN public.leads l ON l.id = c.id
      CROSS JOIN LATERAL (VALUES
        (l.pre_sale_responsible_id), (l.sale_responsible_id),
        (l.sdr_id), (l.closer_id), (l.responsible_id) -- metric-lint-allow: visibilidade por responsavel, nao atribuicao de receita
      ) AS r(team_member_id)
     WHERE r.team_member_id IS NOT NULL
    UNION
    SELECT o.team_member_id
      FROM leads_da_conversa c
      JOIN public.lead_owners o ON o.lead_id = c.id
  )
  SELECT DISTINCT tm.user_id
    FROM public.team_members tm
   WHERE tm.organization_id = p_org
     AND tm.is_active
     AND tm.role = 'admin'
     AND tm.user_id IS NOT NULL
     AND NOT EXISTS (
       SELECT 1
         FROM responsaveis r
         JOIN public.team_members dono ON dono.id = r.team_member_id
        WHERE dono.user_id = tm.user_id
     );
$$;

-- A pessoa logada enxerga esta conversa? Caixa legível + escopo por responsável.
CREATE OR REPLACE FUNCTION private.pode_ler_chave_de_conversa(p_org uuid, p_conversation_key text)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $$
DECLARE
  v_canal text := split_part(p_conversation_key, ':', 1);
  v_caixa uuid := private.caixa_da_chave_de_conversa(p_conversation_key);
  v_quem  text := split_part(p_conversation_key, ':', 3);
  v_fone  text;
BEGIN
  IF v_quem = '' OR v_caixa IS NULL THEN
    RETURN false;
  END IF;

  IF v_canal IN ('whatsapp', 'whatsapp_oficial') THEN
    IF cardinality(public.whatsapp_readable_instance_ids(p_org, ARRAY[v_caixa])) = 0 THEN
      RETURN false;
    END IF;
    v_fone := CASE v_canal WHEN 'whatsapp' THEN v_quem ELSE public.normalize_brazilian_phone(v_quem) END;
  ELSIF NOT EXISTS (
    SELECT 1 FROM public.messaging_channels mc
     WHERE mc.id = v_caixa AND mc.organization_id = p_org
  ) THEN
    RETURN false;
  END IF;

  RETURN COALESCE(public.can_see_chat_scope(p_org, NULL, v_fone), false)
      OR EXISTS (
           SELECT 1 FROM private.leads_da_chave_de_conversa(p_org, p_conversation_key) AS c(id)
            WHERE public.can_see_chat_scope(p_org, c.id, NULL));
END;
$$;

CREATE OR REPLACE FUNCTION private.fn_admin_acompanha_leitura()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET lock_timeout = '300ms'
AS $$
BEGIN
  IF auth.uid() IS NULL OR NEW.user_id IS DISTINCT FROM auth.uid() THEN
    RETURN NULL;
  END IF;

  -- Sem avanço não há leitura nova (ex.: seed_conversation_read_state em lote).
  IF TG_OP = 'UPDATE' AND NEW.last_read_at <= OLD.last_read_at THEN
    RETURN NULL;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.organizations o
     WHERE o.id = NEW.organization_id
       AND o.feature_flags @> '{"admin_acompanha_leitura": true}'::jsonb
  ) THEN
    RETURN NULL;
  END IF;

  IF public.is_master_user(NEW.user_id) OR NOT EXISTS (
    SELECT 1 FROM public.team_members tm
     WHERE tm.organization_id = NEW.organization_id
       AND tm.user_id = NEW.user_id
       AND tm.is_active
  ) THEN
    RETURN NULL;
  END IF;

  IF NOT private.pode_ler_chave_de_conversa(NEW.organization_id, NEW.conversation_key) THEN
    RETURN NULL;
  END IF;

  INSERT INTO public.conversation_read_state AS s
    (organization_id, user_id, conversation_key, last_read_at, updated_at)
  SELECT NEW.organization_id, a.user_id, NEW.conversation_key, LEAST(NEW.last_read_at, now()), now()
    FROM private.admins_que_acompanham_leitura(NEW.organization_id, NEW.conversation_key) AS a(user_id)
   WHERE a.user_id <> NEW.user_id
   ORDER BY a.user_id
  ON CONFLICT (organization_id, user_id, conversation_key)
  DO UPDATE SET last_read_at = EXCLUDED.last_read_at, updated_at = now()
   WHERE s.last_read_at < EXCLUDED.last_read_at;

  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  -- Acompanhamento é acessório: a leitura da própria pessoa já está gravada.
  RAISE WARNING 'admin_acompanha_leitura: propagacao falhou (org %, sqlstate %)', NEW.organization_id, SQLSTATE;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_admin_acompanha_leitura ON public.conversation_read_state;
CREATE TRIGGER trg_admin_acompanha_leitura
  AFTER INSERT OR UPDATE OF last_read_at ON public.conversation_read_state
  FOR EACH ROW
  WHEN (NOT NEW.marked_unread)
  EXECUTE FUNCTION private.fn_admin_acompanha_leitura();

-- Limpeza única do acúmulo, ao ligar a flag: leva os admins até onde alguém da
-- equipe já leu, com a mesma exceção do responsável. O que ninguém abriu continua
-- não lido. Linha com marked_unread não serve de fonte: o last_read_at dela pode
-- ser o marcador sintético de `mark_conversation_unread`, não uma leitura.
CREATE OR REPLACE FUNCTION private.aplicar_leitura_da_equipe_aos_admins(p_org uuid)
RETURNS integer
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_rows integer;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.organizations o
     WHERE o.id = p_org AND o.feature_flags @> '{"admin_acompanha_leitura": true}'::jsonb
  ) THEN
    RAISE EXCEPTION 'org % sem a flag admin_acompanha_leitura', p_org USING ERRCODE = '22023';
  END IF;

  WITH lidas AS (
    SELECT r.conversation_key, LEAST(max(r.last_read_at), now()) AS lida_ate
      FROM public.conversation_read_state r
     WHERE r.organization_id = p_org
       AND NOT r.marked_unread
       AND NOT public.is_master_user(r.user_id)
       AND EXISTS (
         SELECT 1 FROM public.team_members tm
          WHERE tm.organization_id = p_org AND tm.user_id = r.user_id AND tm.is_active)
     GROUP BY r.conversation_key
  )
  INSERT INTO public.conversation_read_state AS s
    (organization_id, user_id, conversation_key, last_read_at, updated_at)
  SELECT p_org, a.user_id, l.conversation_key, l.lida_ate, now()
    FROM lidas l
    CROSS JOIN LATERAL private.admins_que_acompanham_leitura(p_org, l.conversation_key) AS a(user_id)
   ORDER BY a.user_id, l.conversation_key
  ON CONFLICT (organization_id, user_id, conversation_key)
  DO UPDATE SET last_read_at = EXCLUDED.last_read_at, updated_at = now()
   WHERE s.last_read_at < EXCLUDED.last_read_at;

  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows;
END;
$$;

COMMENT ON FUNCTION private.fn_admin_acompanha_leitura() IS
  'Org com flag admin_acompanha_leitura: leitura de um membro da equipe vale para os admins ativos, menos os responsáveis pelo lead. Nunca propaga para vendedor.';
COMMENT ON FUNCTION private.aplicar_leitura_da_equipe_aos_admins(uuid) IS
  'Limpeza única ao ligar admin_acompanha_leitura. Uso manual: supabase/ops/ligar-admin-acompanha-leitura.sql.';

REVOKE ALL ON FUNCTION private.caixa_da_chave_de_conversa(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.leads_da_chave_de_conversa(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.admins_que_acompanham_leitura(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.pode_ler_chave_de_conversa(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.fn_admin_acompanha_leitura() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.aplicar_leitura_da_equipe_aos_admins(uuid) FROM PUBLIC, anon, authenticated, service_role;
