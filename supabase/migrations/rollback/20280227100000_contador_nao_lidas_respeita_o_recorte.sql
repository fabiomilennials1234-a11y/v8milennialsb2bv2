-- Rollback de 20280227100000_contador_nao_lidas_respeita_o_recorte.sql
-- Volta a contagem ao corpo de 20271103100000 (recorte só por org).

CREATE OR REPLACE FUNCTION public.get_unread_counts(p_instance_ids uuid[])
RETURNS TABLE(instance_id uuid, normalized_phone text, unread integer)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
-- (org, caixa) pedidas que a pessoa alcança. O gate de org é este produto:
-- caixa de org alheia não forma par com nenhuma org do usuário.
WITH scope AS (
  SELECT DISTINCT o.org_id, x.inst, x.inst::text AS inst_txt
  FROM public.get_my_organization_ids() AS o(org_id)
  CROSS JOIN unnest(p_instance_ids) AS x(inst)
  WHERE x.inst IS NOT NULL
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
  SELECT i.id, split_part(r.conversation_key, ':', 3), 1
  FROM public.conversation_read_state r
  JOIN public.whatsapp_instances i
    ON r.conversation_key LIKE 'whatsapp:' || i.id::text || ':%'
   AND i.organization_id = r.organization_id
  WHERE r.user_id = auth.uid() AND r.marked_unread
    AND r.organization_id IN (SELECT public.get_my_organization_ids())
    AND i.id = ANY(p_instance_ids)
)
SELECT c.instance_id, c.normalized_phone, max(c.unread)::integer AS unread
FROM combined c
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
  FOREACH v_rel IN ARRAY ARRAY['conversation_read_state', 'whatsapp_messages'] LOOP
    IF to_regclass('private.' || v_rel) IS NOT NULL THEN
      v_def := replace(v_def, 'FROM public.' || v_rel || ' ', 'FROM private.' || v_rel || ' ');
    END IF;
  END LOOP;
  EXECUTE v_def;
END
$views$;

REVOKE ALL ON FUNCTION public.get_unread_counts(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_unread_counts(uuid[]) TO authenticated, service_role;

DROP FUNCTION IF EXISTS private.escopo_de_nao_lidas(uuid[]);
