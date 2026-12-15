-- 20280219001000_leads_criados_filtro_de_vendedor_canonico.sql
--
-- "Leads que entraram" filtrada por vendedor passa a contar os leads DO vendedor.
--
-- O filtro `member_id` de `_metric_leaf_leads_criados` comparava com
-- `leads.responsible_user_id`, preenchida em 6,8% dos leads vivos em prod
-- (6.620 de 97.494, medido em 15/12/2026) contra 50% dos três papéis juntos
-- os três papéis do lead juntos (venda, pré-venda, responsável). Com o
-- vendedor marcado na barra do Estúdio, o card mostraria 7% da operação com
-- cara de 100%. A #2632 (20280219000000) registrou este defeito como vizinho e o
-- deixou para fatia própria — é esta.
--
-- DEPENDE DE 20280219000000_metric_leads_por_responsavel (#2632): o corpo abaixo
-- é o vigente dela, com o recorte `responsavel` e a trava por organização
-- (`fn_metric_recorte_liberado`). Por isso a versão é MAIOR que a dela e por isso
-- esta migration NÃO pode ser aplicada antes dela: sem a trava, o CREATE falha
-- ao resolver a função. O único byte que muda é o predicado de `member_id`.
--
-- Muda número de janela existente? Só de quem filtra por `member_id` — a UI não
-- enviava essa chave até o filtro de vendedor, e as personalizadas que a usam
-- passam a contar o que o nome promete.
--
-- DDL PURA. ROLLBACK: rollback/20280219001000_leads_criados_filtro_de_vendedor_canonico.sql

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
    AND ((p_filters->>'member_id')  IS NULL OR (l.sale_responsible_id = (p_filters->>'member_id')::uuid OR l.pre_sale_responsible_id = (p_filters->>'member_id')::uuid OR l.responsible_id = (p_filters->>'member_id')::uuid))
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
        AND ((p_filters->>'member_id') IS NULL OR (l.sale_responsible_id = (p_filters->>'member_id')::uuid OR l.pre_sale_responsible_id = (p_filters->>'member_id')::uuid OR l.responsible_id = (p_filters->>'member_id')::uuid))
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
        AND ((p_filters->>'member_id') IS NULL OR (l.sale_responsible_id = (p_filters->>'member_id')::uuid OR l.pre_sale_responsible_id = (p_filters->>'member_id')::uuid OR l.responsible_id = (p_filters->>'member_id')::uuid))
        AND ((p_filters->>'origin')    IS NULL OR l.origin = (p_filters->>'origin'))
      GROUP BY p.id, p.name
    ) g;
    RETURN jsonb_build_object('value', NULL, 'series', v_series,
      'empty_reason', CASE WHEN v_base_count = 0 THEN 'no_rows' ELSE NULL END);

  ELSIF p_recorte = 'responsavel' THEN
    -- A trava vive AQUI, e não só no catálogo: catálogo é vitrine, isto é porta.
    IF NOT public.fn_metric_recorte_liberado(p_org_id, 'leads_criados', 'responsavel') THEN
      RAISE EXCEPTION 'recorte responsavel not released for org %', p_org_id
        USING ERRCODE = '22023';
    END IF;

    -- Dono = COALESCE canônico (ver cabeçalho). O balde NULL é mostrado, não
    -- escondido: metade dos leads da base não tem dono, e omiti-lo faria a
    -- pizza somar um total que não é o da medida.
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
             'key', g.dono::text, 'label', COALESCE(tm.name, 'Sem responsável'), 'value', g.val
           ) ORDER BY g.val DESC), '[]'::jsonb)
    INTO v_series
    FROM (
      SELECT COALESCE(l.sale_responsible_id, l.pre_sale_responsible_id, l.responsible_id) AS dono,  -- metric-lint-allow: balde "Por responsável" da #2632 (partição por pessoa), copiado sem mudança
             COUNT(*) AS val
      FROM public.leads l
      WHERE l.organization_id = p_org_id AND public._metric_lead_na_coorte(l.deleted_at, l.is_shadow, l.id, p_org_id)
        AND COALESCE(l.metrics_period_at, l.created_at) <@ p_bounds
        AND ((p_filters->>'member_id')  IS NULL OR (l.sale_responsible_id = (p_filters->>'member_id')::uuid OR l.pre_sale_responsible_id = (p_filters->>'member_id')::uuid OR l.responsible_id = (p_filters->>'member_id')::uuid))
        AND ((p_filters->>'origin')     IS NULL OR l.origin = (p_filters->>'origin'))
        AND ((p_filters->>'tag_id')     IS NULL OR EXISTS (SELECT 1 FROM public.lead_tags lt
               WHERE lt.lead_id = l.id AND lt.tag_id = (p_filters->>'tag_id')::uuid))
        AND ((p_filters->>'product_id') IS NULL OR EXISTS (SELECT 1 FROM public.lead_products lp
               WHERE lp.lead_id = l.id AND lp.product_id = (p_filters->>'product_id')::uuid))
      GROUP BY 1
    ) g
    LEFT JOIN public.team_members tm ON tm.id = g.dono;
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
        AND ((p_filters->>'member_id') IS NULL OR (l.sale_responsible_id = (p_filters->>'member_id')::uuid OR l.pre_sale_responsible_id = (p_filters->>'member_id')::uuid OR l.responsible_id = (p_filters->>'member_id')::uuid))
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

DO $guard$
BEGIN
  IF position('responsible_user_id' IN pg_get_functiondef('public._metric_leaf_leads_criados(uuid, text, tstzrange, text, jsonb)'::regprocedure)) > 0 THEN
    RAISE EXCEPTION 'GUARDA: leads_criados filtra vendedor por responsible_user_id (cobre ~7%% dos leads)';
  END IF;
  IF has_function_privilege('authenticated', 'public._metric_leaf_leads_criados(uuid, text, tstzrange, text, jsonb)'::regprocedure, 'EXECUTE')
     OR has_function_privilege('anon', 'public._metric_leaf_leads_criados(uuid, text, tstzrange, text, jsonb)'::regprocedure, 'EXECUTE') THEN
    RAISE EXCEPTION 'GUARDA: leads_criados deixou de ser interna do motor';
  END IF;
END
$guard$;
