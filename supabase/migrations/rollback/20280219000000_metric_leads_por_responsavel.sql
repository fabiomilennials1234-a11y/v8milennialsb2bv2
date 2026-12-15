-- ROLLBACK de 20280219000000_metric_leads_por_responsavel.sql
--
-- Ordem inversa da ida. O ponto delicado é o nº 3: `fn_metric_catalog` volta a
-- NÃO ter parâmetro, e é preciso DROPar a versão com default antes de recriar a
-- sem argumento — as duas lado a lado deixariam a chamada sem argumento
-- ambígua (PGRST203), que é o mesmo motivo pelo qual a ida fez DROP + CREATE.
--
-- ⚠ Reverter com front novo no ar: o front passa p_org_id e a função sem
-- argumento recusaria a chamada. Reverta o DEPLOY antes, ou aceite o Estúdio
-- caindo para catálogo vazio — que, por `filtrarPeloCatalogo`, não oferece
-- métrica nenhuma (falha para fechado, não quebra a tela).

-- ===========================================================================
-- 1. O recorte sai do motor (volta ao corpo de 20270821135000)
-- ===========================================================================
CREATE OR REPLACE FUNCTION public._metric_leaf_leads_criados(
  p_org_id uuid, p_recorte text, p_bounds tstzrange, p_tz text, p_filters jsonb
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = 'public'
AS $$
DECLARE
  v_val numeric; v_series jsonb; v_base_count bigint;
BEGIN
  SELECT count(*) INTO v_base_count
  FROM public.leads l
  WHERE l.organization_id = p_org_id
    AND public._metric_lead_na_coorte(l.deleted_at, l.is_shadow, l.id, p_org_id)
    AND COALESCE(l.metrics_period_at, l.created_at) <@ p_bounds
    AND ((p_filters->>'member_id')  IS NULL OR l.responsible_user_id = (p_filters->>'member_id')::uuid)
    AND ((p_filters->>'origin')     IS NULL OR l.origin = (p_filters->>'origin'))
    AND ((p_filters->>'tag_id')     IS NULL OR EXISTS (SELECT 1 FROM public.lead_tags lt
           WHERE lt.lead_id = l.id AND lt.tag_id = (p_filters->>'tag_id')::uuid))
    AND ((p_filters->>'product_id') IS NULL OR EXISTS (SELECT 1 FROM public.lead_products lp
           WHERE lp.lead_id = l.id AND lp.product_id = (p_filters->>'product_id')::uuid));

  IF p_recorte = 'total' THEN
    v_val := v_base_count;
    RETURN jsonb_build_object('value', v_val, 'series', NULL,
      'empty_reason', CASE WHEN v_base_count = 0 THEN 'no_rows' ELSE NULL END);

  ELSIF p_recorte = 'tag' THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
             'key', g.tag_id, 'label', COALESCE(g.tag_name, 'Sem tag'), 'value', g.val
           ) ORDER BY g.val DESC), '[]'::jsonb)
    INTO v_series
    FROM (
      SELECT t.id AS tag_id, t.name AS tag_name, COUNT(*) AS val
      FROM public.leads l
      JOIN public.lead_tags lt ON lt.lead_id = l.id
      JOIN public.tags t ON t.id = lt.tag_id
      WHERE l.organization_id = p_org_id AND public._metric_lead_na_coorte(l.deleted_at, l.is_shadow, l.id, p_org_id)
        AND COALESCE(l.metrics_period_at, l.created_at) <@ p_bounds
        AND ((p_filters->>'member_id') IS NULL OR l.responsible_user_id = (p_filters->>'member_id')::uuid)
        AND ((p_filters->>'origin')    IS NULL OR l.origin = (p_filters->>'origin'))
      GROUP BY t.id, t.name
    ) g;
    RETURN jsonb_build_object('value', NULL, 'series', v_series,
      'empty_reason', CASE WHEN v_base_count = 0 THEN 'no_rows' ELSE NULL END);

  ELSIF p_recorte = 'produto' THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
             'key', g.product_id, 'label', COALESCE(g.product_name, 'Sem produto'), 'value', g.val
           ) ORDER BY g.val DESC), '[]'::jsonb)
    INTO v_series
    FROM (
      SELECT p.id AS product_id, p.name AS product_name, COUNT(DISTINCT l.id) AS val
      FROM public.leads l
      JOIN public.lead_products lp ON lp.lead_id = l.id
      JOIN public.products p ON p.id = lp.product_id
      WHERE l.organization_id = p_org_id AND public._metric_lead_na_coorte(l.deleted_at, l.is_shadow, l.id, p_org_id)
        AND COALESCE(l.metrics_period_at, l.created_at) <@ p_bounds
        AND ((p_filters->>'member_id') IS NULL OR l.responsible_user_id = (p_filters->>'member_id')::uuid)
        AND ((p_filters->>'origin')    IS NULL OR l.origin = (p_filters->>'origin'))
      GROUP BY p.id, p.name
    ) g;
    RETURN jsonb_build_object('value', NULL, 'series', v_series,
      'empty_reason', CASE WHEN v_base_count = 0 THEN 'no_rows' ELSE NULL END);

  ELSE
    -- origem | tempo
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
             'key', g.bucket_key,
             'label', COALESCE(
               CASE p_recorte WHEN 'tempo' THEN to_char(g.bucket_key::date, 'DD/MM') ELSE g.bucket_key END,
               'Sem valor'),
             'value', g.val
           ) ORDER BY g.val DESC), '[]'::jsonb)
    INTO v_series
    FROM (
      SELECT
        CASE p_recorte
          WHEN 'origem' THEN l.origin
          WHEN 'tempo'  THEN to_char(COALESCE(l.metrics_period_at, l.created_at) AT TIME ZONE p_tz, 'YYYY-MM-DD')
        END AS bucket_key,
        COUNT(*) AS val
      FROM public.leads l
      WHERE l.organization_id = p_org_id AND public._metric_lead_na_coorte(l.deleted_at, l.is_shadow, l.id, p_org_id)
        AND COALESCE(l.metrics_period_at, l.created_at) <@ p_bounds
        AND ((p_filters->>'member_id') IS NULL OR l.responsible_user_id = (p_filters->>'member_id')::uuid)
        AND ((p_filters->>'origin')    IS NULL OR l.origin = (p_filters->>'origin'))
        AND ((p_filters->>'tag_id')    IS NULL OR EXISTS (SELECT 1 FROM public.lead_tags lt
               WHERE lt.lead_id = l.id AND lt.tag_id = (p_filters->>'tag_id')::uuid))
        AND ((p_filters->>'product_id') IS NULL OR EXISTS (SELECT 1 FROM public.lead_products lp
               WHERE lp.lead_id = l.id AND lp.product_id = (p_filters->>'product_id')::uuid))
      GROUP BY 1
    ) g;
    RETURN jsonb_build_object('value', NULL, 'series', v_series,
      'empty_reason', CASE WHEN v_base_count = 0 THEN 'no_rows' ELSE NULL END);
  END IF;
END;
$$;

-- ===========================================================================
-- 2. O catálogo volta a ser global (sem argumento)
-- ===========================================================================
DROP FUNCTION IF EXISTS public.fn_metric_catalog(uuid);

CREATE OR REPLACE FUNCTION public.fn_metric_catalog()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = 'public'
AS $$
  SELECT jsonb_build_object(
    'measures', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', m.id, 'label', m.label, 'unit', m.unit, 'anchor', m.anchor,
        'description', m.description,
        'compatible_recortes', COALESCE((
          SELECT jsonb_agg(mr.recorte_id ORDER BY r.sort)
          FROM public.metric_catalog_measure_recortes mr
          JOIN public.metric_catalog_recortes r ON r.id = mr.recorte_id
          WHERE mr.measure_id = m.id), '[]'::jsonb),
        'compatible_formats', COALESCE((
          SELECT jsonb_agg(mf.format_id ORDER BY f.sort)
          FROM public.metric_catalog_measure_formats mf
          JOIN public.metric_catalog_formats f ON f.id = mf.format_id
          WHERE mf.measure_id = m.id), '[]'::jsonb)
      ) ORDER BY m.sort)
      FROM public.metric_catalog_measures m), '[]'::jsonb),
    'recortes', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('id', r.id, 'label', r.label) ORDER BY r.sort)
      FROM public.metric_catalog_recortes r), '[]'::jsonb),
    'formats', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('id', f.id, 'label', f.label) ORDER BY f.sort)
      FROM public.metric_catalog_formats f), '[]'::jsonb),
    'ratios', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', ra.id, 'label', ra.label,
        'num', ra.num_measure_id, 'den', ra.den_measure_id, 'format', ra.format_id,
        'unit', CASE
          WHEN mn.unit = 'count'    AND md.unit = 'count' THEN 'percent'
          WHEN mn.unit = 'currency' AND md.unit = 'count' THEN 'currency'
          ELSE 'ratio' END
      ) ORDER BY ra.sort)
      FROM public.metric_catalog_ratios ra
      JOIN public.metric_catalog_measures mn ON mn.id = ra.num_measure_id
      JOIN public.metric_catalog_measures md ON md.id = ra.den_measure_id), '[]'::jsonb),
    'renderers', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', rd.id, 'label', rd.label, 'description', rd.description, 'is_legacy', rd.is_legacy
      ) ORDER BY rd.sort)
      FROM public.metric_catalog_renderers rd), '[]'::jsonb)
  );
$$;

REVOKE EXECUTE ON FUNCTION public.fn_metric_catalog() FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.fn_metric_catalog() TO authenticated, service_role;

-- ===========================================================================
-- 3. Trava e vocabulário saem
-- ===========================================================================
DROP FUNCTION IF EXISTS public.fn_metric_recorte_liberado(uuid, text, text);
DROP TABLE IF EXISTS public.metric_recorte_rollout;

-- O par sai antes do recorte (FK ON DELETE CASCADE cobriria, mas explícito
-- documenta a ordem).
DELETE FROM public.metric_catalog_measure_recortes
 WHERE measure_id = 'leads_criados' AND recorte_id = 'responsavel';

DELETE FROM public.metric_catalog_recortes WHERE id = 'responsavel';

NOTIFY pgrst, 'reload schema';
