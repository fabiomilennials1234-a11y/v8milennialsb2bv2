-- 20280227100000_contador_nao_lidas_respeita_o_recorte.sql
--
-- O contador de não lidas passa a somar só o que a pessoa vê na lista.
--
-- Defeito: `get_unread_counts` (e `get_unread_total`, que é a soma dela) recortava
-- por ORG e mais nada. A lista (`get_whatsapp_conversation_list_multi`) recorta
-- também pela caixa que a pessoa pode ler e, em org com `chat_restrict_to_owner`,
-- pelo responsável do lead. Medido na Riofix em 30/12/2026: vendedor com 144 no
-- contador e nenhuma conversa não lida na lista. Além do número errado, a RPC
-- devolvia o telefone de conversas que a pessoa não tem permissão de ver.
--
-- Correção: os dois recortes da lista, na contagem. Quem não está sob recorte
-- (admin, master, `leads.view_all`, balcão da Riofix, org sem a restrição)
-- continua contando a caixa inteira.
--
-- Conversa ARQUIVADA deixa de contar, para todos: a tela já não a conta, e
-- mensagem nova a desarquiva (trg_unarchive_on_inbound), então nada se perde.
-- Conversa APAGADA continua contando, de propósito: mensagem nova não a reabre
-- na lista, e tirá-la daqui esconderia a única pista de que o cliente escreveu.
--
-- O desenho de custo de 20271103100000 (incidente de 02/10/2026) fica intacto.
-- Assinatura, SECURITY DEFINER e grants não mudam.

-- Caixas pedidas que o usuário da sessão pode ler e o recorte dele em cada org.
-- plpgsql com EXECUTE porque o balcão da Riofix só existe em prod; sem a função,
-- não há bypass (falha fechada), como na lista.
--
-- ROWS 1000 é de propósito: com estimativa baixa o planner troca o hash join do
-- read-state por nested loop e o relê uma vez por caixa (medido em prod com 59
-- caixas: 2,6 s contra 2,0 s).
CREATE OR REPLACE FUNCTION private.escopo_de_nao_lidas(p_instance_ids uuid[])
RETURNS TABLE(org_id uuid, inst uuid, restrito boolean, membro_id uuid, ve_sem_dono boolean)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
ROWS 1000
AS $function$
DECLARE
  v_org    uuid;
  v_balcao boolean := false;
BEGIN
  IF auth.uid() IS NULL OR COALESCE(cardinality(p_instance_ids), 0) = 0 THEN
    RETURN;
  END IF;

  IF to_regprocedure('private.riofix_balcao_current_scope()') IS NOT NULL THEN
    EXECUTE 'SELECT private.riofix_balcao_current_scope() IS NOT NULL' INTO v_balcao;
  END IF;

  -- Só as orgs das caixas pedidas: master alcança todas as orgs.
  FOR v_org IN
    SELECT DISTINCT i.organization_id
    FROM public.whatsapp_instances i
    WHERE i.id = ANY(p_instance_ids)
      AND i.organization_id IN (SELECT public.get_my_organization_ids())
  LOOP
    SELECT tm.id INTO membro_id
    FROM public.team_members tm
    WHERE tm.user_id = auth.uid() AND tm.organization_id = v_org AND tm.is_active
    LIMIT 1;

    restrito :=
      COALESCE((SELECT o.chat_restrict_to_owner FROM public.organizations o WHERE o.id = v_org), false)
      AND NOT COALESCE(v_balcao, false)
      AND NOT COALESCE(public.is_org_admin(v_org), false)
      AND NOT EXISTS (
        SELECT 1 FROM public.member_feature_permissions p
        WHERE p.team_member_id = membro_id AND p.feature_key = 'leads.view_all' AND p.enabled);

    ve_sem_dono := EXISTS (
      SELECT 1 FROM public.member_feature_permissions p
      WHERE p.team_member_id = membro_id AND p.feature_key = 'leads.view_unassigned' AND p.enabled);

    org_id := v_org;
    FOREACH inst IN ARRAY public.whatsapp_readable_instance_ids(v_org, p_instance_ids) LOOP
      RETURN NEXT;
    END LOOP;
  END LOOP;
END;
$function$;

-- Peça interna: só a contagem (DEFINER, mesmo dono) a chama.
REVOKE ALL ON FUNCTION private.escopo_de_nao_lidas(uuid[]) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_unread_counts(p_instance_ids uuid[])
RETURNS TABLE(instance_id uuid, normalized_phone text, unread integer)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
-- (org, caixa) pedidas que a pessoa PODE LER, com o recorte dela em cada org.
WITH scope AS MATERIALIZED (
  SELECT e.org_id, e.inst, e.inst::text AS inst_txt,
         e.restrito, e.membro_id, e.ve_sem_dono
  FROM private.escopo_de_nao_lidas(p_instance_ids) e
),
rs AS (
  SELECT s.org_id, s.inst,
         substr(r.conversation_key, 47) AS np,
         r.last_read_at
  FROM public.conversation_read_state r
  JOIN scope s
    ON s.org_id = r.organization_id
   AND left(r.conversation_key, 46) = 'whatsapp:' || s.inst_txt || ':'
  WHERE r.user_id = auth.uid()
),
fresh AS (
  SELECT s.inst AS instance_id, f.normalized_phone, f.unread
  FROM scope s
  CROSS JOIN LATERAL (
    SELECT m.normalized_phone, count(*)::int AS unread
    FROM public.whatsapp_messages m
    WHERE m.organization_id = s.org_id
      AND m.instance_id = s.inst
      AND m.direction = 'incoming' AND m.deleted_at IS NULL AND m.is_group = false
      AND m."timestamp" > now() - interval '7 days'
    GROUP BY m.normalized_phone
  ) f
  WHERE NOT EXISTS (
    SELECT 1 FROM rs
    WHERE rs.org_id = s.org_id
      AND rs.inst = s.inst
      AND rs.np = f.normalized_phone)
),
seen AS (
  SELECT rs.inst AS instance_id, rs.np AS normalized_phone, c.unread
  FROM rs
  CROSS JOIN LATERAL (
    SELECT count(*)::int AS unread
    FROM public.whatsapp_messages m
    WHERE m.organization_id = rs.org_id
      AND m.normalized_phone = rs.np
      AND m.instance_id = rs.inst
      AND m.direction = 'incoming' AND m.deleted_at IS NULL AND m.is_group = false
      AND m."timestamp" > now() - interval '30 days'
      AND m."timestamp" > COALESCE(rs.last_read_at, now() - interval '7 days')
  ) c
  WHERE c.unread > 0
),
natural_unread AS (
  SELECT u.instance_id, u.normalized_phone, sum(u.unread)::int AS unread
  FROM (SELECT * FROM fresh UNION ALL SELECT * FROM seen) u
  GROUP BY u.instance_id, u.normalized_phone
),
combined AS (
  SELECT * FROM natural_unread
  UNION ALL
  SELECT s.inst, substr(r.conversation_key, 47), 1
  FROM public.conversation_read_state r
  JOIN scope s
    ON s.org_id = r.organization_id
   AND left(r.conversation_key, 46) = 'whatsapp:' || s.inst_txt || ':'
  WHERE r.user_id = auth.uid() AND r.marked_unread
)
SELECT c.instance_id, c.normalized_phone, max(c.unread)::integer AS unread
FROM combined c
JOIN scope s ON s.inst = c.instance_id
-- Os dois filtros rodam no fim, sobre conversas já agregadas: uma sonda de
-- índice por conversa não lida, nunca por mensagem.
--
-- Arquivada fora, com o mesmo desempate da lista quando há duas linhas.
WHERE NOT COALESCE((
     SELECT w.archived_at IS NOT NULL AND w.deleted_at IS NULL
     FROM public.whatsapp_conversations w
     WHERE w.organization_id = s.org_id
       AND w.instance_id = c.instance_id
       AND w.normalized_phone = c.normalized_phone
     ORDER BY w.created_at DESC NULLS LAST, w.id
     LIMIT 1), false)
-- Recorte por responsável: a MESMA condição de get_whatsapp_conversation_list_multi.
  AND (NOT s.restrito OR EXISTS (
     SELECT 1
     FROM public.leads l
     WHERE l.organization_id = s.org_id
       AND l.normalized_phone = c.normalized_phone
       AND l.deleted_at IS NULL
       AND (
         s.membro_id IN (l.pre_sale_responsible_id, l.sale_responsible_id, l.sdr_id, l.closer_id)
         OR public.rls_lead_co_owned(l.id, ARRAY[s.membro_id])
         OR (s.ve_sem_dono
             AND l.pre_sale_responsible_id IS NULL AND l.sale_responsible_id IS NULL
             AND l.sdr_id IS NULL AND l.closer_id IS NULL)
       )
   ))
GROUP BY c.instance_id, c.normalized_phone
;
$function$;

-- Em prod as leituras passam pelas views private.* (recorte strict_lead_owner,
-- criadas fora deste repo). O corpo acima usa as tabelas, para existir num banco
-- montado só do repo; aqui ele é apontado para as views onde elas existem.
DO $views$
DECLARE
  v_def text := pg_get_functiondef('public.get_unread_counts(uuid[])'::regprocedure);
  v_rel text;
BEGIN
  FOREACH v_rel IN ARRAY ARRAY['conversation_read_state', 'whatsapp_messages', 'leads'] LOOP
    IF to_regclass('private.' || v_rel) IS NOT NULL THEN
      v_def := replace(v_def, 'FROM public.' || v_rel || ' ', 'FROM private.' || v_rel || ' ');
    END IF;
  END LOOP;
  -- Falha fechada: onde o recorte strict existe, nenhuma leitura fica fora dele.
  IF to_regprocedure('private.strict_lead_member_orgs()') IS NOT NULL
     AND v_def ~ 'public\.(conversation_read_state|whatsapp_messages|leads)\y' THEN
    RAISE EXCEPTION 'get_unread_counts leria tabela fora das views private.*';
  END IF;
  EXECUTE v_def;
END
$views$;

REVOKE ALL ON FUNCTION public.get_unread_counts(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_unread_counts(uuid[]) TO authenticated, service_role;
