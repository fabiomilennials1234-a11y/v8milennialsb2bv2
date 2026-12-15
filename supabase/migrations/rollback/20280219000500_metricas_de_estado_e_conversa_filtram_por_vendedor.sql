-- ROLLBACK de 20280219000500_metricas_de_estado_e_conversa_filtram_por_vendedor.sql
--
-- Restaura o corpo ANTERIOR de cada folha, copiado literalmente das migrations
-- que o definiram. Privilégios não mudam: CREATE OR REPLACE os preserva.

-- _metric_leaf_stage_snapshot (de 20270903000000_metrica_por_etapa_para_de_degradar.sql)
CREATE OR REPLACE FUNCTION public._metric_leaf_stage_snapshot(
  p_org_id uuid, p_recorte text, p_filters jsonb, p_unidade text
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = 'public'
AS $$
DECLARE
  v_val numeric; v_series jsonb; v_base_count bigint; v_scoped boolean;
BEGIN
  IF p_unidade NOT IN ('negocio', 'lead') THEN
    RAISE EXCEPTION 'unidade % desconhecida no snapshot de etapa', p_unidade
      USING ERRCODE = '22023';
  END IF;

  v_scoped := (p_filters->>'pipeline_id') IS NOT NULL;

  SELECT count(*) INTO v_base_count
  FROM public.pipeline_entries pe
  WHERE pe.organization_id = p_org_id
    AND pe.closed_at IS NULL
    AND ((p_filters->>'pipeline_id') IS NULL OR pe.pipeline_id = (p_filters->>'pipeline_id')::uuid);

  IF p_recorte = 'total' THEN
    -- COUNT(DISTINCT lead_id) ignora NULL por definição do SQL, e é o que se
    -- quer: entrada órfã de lead não é pessoa nenhuma.
    SELECT CASE p_unidade
             WHEN 'negocio' THEN count(*)
             ELSE                count(DISTINCT pe.lead_id)
           END
    INTO v_val
    FROM public.pipeline_entries pe
    WHERE pe.organization_id = p_org_id
      AND pe.closed_at IS NULL
      AND ((p_filters->>'pipeline_id') IS NULL OR pe.pipeline_id = (p_filters->>'pipeline_id')::uuid);

    RETURN jsonb_build_object('value', v_val, 'series', NULL,
      'empty_reason', CASE WHEN v_base_count = 0 THEN 'no_rows' ELSE NULL END,
      'effective_recorte', 'total');
  END IF;

  -- ⚠ Em `lead`, a soma da série NÃO é o total. Uma pessoa com negócio em duas
  -- etapas conta 1 em cada balde e 1 no total. É a aritmética correta de
  -- distinct por balde, e é por isso que a janela lê o escalar do motor em vez
  -- de somar a série (`headValueFromMeasure` só soma quando o escalar não veio
  -- — recorte não-total sempre traz série, então o caminho não se cruza).
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'key',   g.bucket_key,
           'label', COALESCE(g.bucket_label, 'Sem valor'),
           'value', g.val
         ) ORDER BY g.val DESC), '[]'::jsonb)
  INTO v_series
  FROM (
    SELECT
      CASE p_recorte
        WHEN 'pipeline' THEN pe.pipeline_id::text
        WHEN 'etapa'    THEN pe.pipeline_id::text || ':' || pe.stage_key
      END AS bucket_key,
      CASE p_recorte
        WHEN 'pipeline' THEN (SELECT p.name FROM public.pipelines p WHERE p.id = pe.pipeline_id)
        WHEN 'etapa'    THEN public._stage_bucket_label(
                               p_org_id, pe.pipeline_id, pe.stage_key, v_scoped)
      END AS bucket_label,
      CASE p_unidade
        WHEN 'negocio' THEN count(*)
        ELSE                count(DISTINCT pe.lead_id)
      END AS val
    FROM public.pipeline_entries pe
    WHERE pe.organization_id = p_org_id
      AND pe.closed_at IS NULL
      AND ((p_filters->>'pipeline_id') IS NULL OR pe.pipeline_id = (p_filters->>'pipeline_id')::uuid)
    GROUP BY 1, 2
  ) g;

  RETURN jsonb_build_object('value', NULL, 'series', v_series,
    'empty_reason', CASE WHEN v_base_count = 0 THEN 'no_rows' ELSE NULL END);
END;
$$;

-- _metric_leaf_negocios_abertos (de 20270903000000_metrica_por_etapa_para_de_degradar.sql)
CREATE OR REPLACE FUNCTION public._metric_leaf_negocios_abertos(
  p_org_id uuid, p_recorte text, p_bounds tstzrange, p_tz text, p_filters jsonb
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = 'public'
AS $$
DECLARE
  v_series jsonb; v_base_count bigint; v_scoped boolean;
BEGIN
  v_scoped := (p_filters->>'pipeline_id') IS NOT NULL;

  SELECT count(*) INTO v_base_count
  FROM public.pipeline_entries pe
  LEFT JOIN public.leads l ON l.id = pe.lead_id
  WHERE pe.organization_id = p_org_id
    AND pe.entered_at <@ p_bounds
    AND ((p_filters->>'pipeline_id') IS NULL OR pe.pipeline_id = (p_filters->>'pipeline_id')::uuid)
    AND ((p_filters->>'origin')      IS NULL OR l.origin = (p_filters->>'origin'));

  IF p_recorte = 'total' THEN
    RETURN jsonb_build_object('value', v_base_count, 'series', NULL,
      'empty_reason', CASE WHEN v_base_count = 0 THEN 'no_rows' ELSE NULL END);
  END IF;

  -- pipeline | etapa | origem | tempo
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'key',   g.bucket_key,
           'label', COALESCE(g.bucket_label, 'Sem valor'),
           'value', g.val
         ) ORDER BY g.val DESC), '[]'::jsonb)
  INTO v_series
  FROM (
    SELECT
      CASE p_recorte
        WHEN 'pipeline' THEN pe.pipeline_id::text
        WHEN 'etapa'    THEN pe.pipeline_id::text || ':' || pe.stage_key
        WHEN 'origem'   THEN l.origin
        WHEN 'tempo'    THEN to_char(pe.entered_at AT TIME ZONE p_tz, 'YYYY-MM-DD')
      END AS bucket_key,
      CASE p_recorte
        WHEN 'pipeline' THEN (SELECT p.name FROM public.pipelines p WHERE p.id = pe.pipeline_id)
        WHEN 'etapa'    THEN public._stage_bucket_label(
                               p_org_id, pe.pipeline_id, pe.stage_key, v_scoped)
        WHEN 'origem'   THEN l.origin
        WHEN 'tempo'    THEN to_char(pe.entered_at AT TIME ZONE p_tz, 'DD/MM')
      END AS bucket_label,
      count(*) AS val
    FROM public.pipeline_entries pe
    LEFT JOIN public.leads l ON l.id = pe.lead_id
    WHERE pe.organization_id = p_org_id
      AND pe.entered_at <@ p_bounds
      AND ((p_filters->>'pipeline_id') IS NULL OR pe.pipeline_id = (p_filters->>'pipeline_id')::uuid)
      AND ((p_filters->>'origin')      IS NULL OR l.origin = (p_filters->>'origin'))
    GROUP BY 1, 2
  ) g;

  RETURN jsonb_build_object('value', NULL, 'series', v_series,
    'empty_reason', CASE WHEN v_base_count = 0 THEN 'no_rows' ELSE NULL END);
END;
$$;

-- _metric_leaf_stage_duration (de 20270903000000_metrica_por_etapa_para_de_degradar.sql)
CREATE OR REPLACE FUNCTION public._metric_leaf_stage_duration(
  p_org_id uuid, p_recorte text, p_filters jsonb
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = 'public'
AS $$
DECLARE
  v_series jsonb; v_base_count bigint; v_scoped boolean;
BEGIN
  IF p_recorte NOT IN ('etapa', 'pipeline') THEN
    RAISE EXCEPTION 'recorte % incompatible with measure tempo_medio_etapa', p_recorte
      USING ERRCODE = '22023';
  END IF;

  v_scoped := (p_filters->>'pipeline_id') IS NOT NULL;

  SELECT count(*) INTO v_base_count
  FROM (
    SELECT DISTINCT ON (pse.lead_id, pse.pipeline_id) pse.id
    FROM public.pipeline_stage_events pse
    WHERE pse.organization_id = p_org_id
      AND ((p_filters->>'pipeline_id') IS NULL OR pse.pipeline_id = (p_filters->>'pipeline_id')::uuid)
    ORDER BY pse.lead_id, pse.pipeline_id, pse.occurred_at DESC
  ) x;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'key',   g.bucket_key,
           'label', COALESCE(g.bucket_label, 'Sem valor'),
           'value', round(g.avg_secs)
         ) ORDER BY g.avg_secs DESC), '[]'::jsonb)
  INTO v_series
  FROM (
    SELECT
      CASE p_recorte
        WHEN 'pipeline' THEN latest.pipeline_id::text
        -- O par é a chave: `stage_key` sozinho colidiria entre funis.
        WHEN 'etapa'    THEN latest.pipeline_id::text || ':' || latest.to_stage_key
      END AS bucket_key,
      CASE p_recorte
        WHEN 'pipeline' THEN (SELECT p.name FROM public.pipelines p WHERE p.id = latest.pipeline_id)
        WHEN 'etapa'    THEN public._stage_bucket_label(
                               p_org_id, latest.pipeline_id, latest.to_stage_key, v_scoped)
      END AS bucket_label,
      avg(extract(epoch FROM (now() - latest.occurred_at))) AS avg_secs
    FROM (
      SELECT DISTINCT ON (pse.lead_id, pse.pipeline_id)
        pse.pipeline_id, pse.to_stage_key, pse.occurred_at
      FROM public.pipeline_stage_events pse
      WHERE pse.organization_id = p_org_id
        AND ((p_filters->>'pipeline_id') IS NULL OR pse.pipeline_id = (p_filters->>'pipeline_id')::uuid)
      ORDER BY pse.lead_id, pse.pipeline_id, pse.occurred_at DESC
    ) latest
    GROUP BY 1, 2
  ) g;

  RETURN jsonb_build_object('value', NULL, 'series', v_series,
    'empty_reason', CASE WHEN v_base_count = 0 THEN 'no_rows' ELSE NULL END);
END;
$$;

-- _metric_leaf_tempo_resposta (de 20270811170001_metric_tempo_resposta_equipe.sql)
CREATE OR REPLACE FUNCTION public._metric_leaf_tempo_resposta(
  p_org_id uuid, p_recorte text, p_bounds tstzrange, p_tz text, p_filters jsonb
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = 'public'
AS $$
DECLARE
  v_val numeric; v_series jsonb; v_pares bigint;
BEGIN
  WITH recebidas AS (
    SELECT wm.id, wm.lead_id, wm.timestamp::timestamptz AS ts
    FROM public.whatsapp_messages wm
    WHERE wm.organization_id = p_org_id
      AND wm.direction = 'incoming'
      AND wm.lead_id IS NOT NULL
      AND wm.timestamp IS NOT NULL
      AND wm.timestamp::timestamptz <@ p_bounds
      -- Expediente no fuso da ORG. O legado fazia isto em UTC.
      AND EXTRACT(HOUR FROM (wm.timestamp::timestamptz AT TIME ZONE p_tz)) BETWEEN 8 AND 18
  ),
  enviadas AS (
    SELECT wm.lead_id, wm.timestamp::timestamptz AS ts
    FROM public.whatsapp_messages wm
    WHERE wm.organization_id = p_org_id
      AND wm.direction = 'outgoing'
      AND wm.lead_id IS NOT NULL
      AND wm.timestamp IS NOT NULL
  ),
  pares AS (
    SELECT DISTINCT ON (r.id)
      r.id AS inbound_id,
      l.origin,
      to_char(r.ts AT TIME ZONE p_tz, 'YYYY-MM-DD') AS dia,
      EXTRACT(EPOCH FROM (e.ts - r.ts)) AS segundos
    FROM recebidas r
    JOIN public.leads l ON l.id = r.lead_id AND l.deleted_at IS NULL
    JOIN enviadas e
      ON  e.lead_id = r.lead_id
      AND e.ts > r.ts
      AND e.ts < r.ts + interval '12 hours'
    WHERE ((p_filters->>'origin') IS NULL OR l.origin = (p_filters->>'origin'))
      AND ((p_filters->>'tag_id') IS NULL OR EXISTS (SELECT 1 FROM public.lead_tags lt
             WHERE lt.lead_id = r.lead_id AND lt.tag_id = (p_filters->>'tag_id')::uuid))
    ORDER BY r.id, e.ts
  )
  SELECT count(*),
         ROUND(AVG(segundos)),
         COALESCE(
           (SELECT jsonb_agg(jsonb_build_object(
              'key', g.bucket_key,
              'label', COALESCE(
                CASE p_recorte WHEN 'tempo' THEN to_char(g.bucket_key::date, 'DD/MM') ELSE g.bucket_key END,
                'Sem valor'),
              'value', g.val) ORDER BY g.val DESC)
            FROM (
              SELECT CASE p_recorte WHEN 'origem' THEN origin ELSE dia END AS bucket_key,
                     ROUND(AVG(segundos)) AS val
              FROM pares GROUP BY 1
            ) g),
           '[]'::jsonb)
  INTO v_pares, v_val, v_series
  FROM pares;

  IF p_recorte = 'total' THEN
    RETURN jsonb_build_object('value', v_val, 'series', NULL,
      'empty_reason', CASE WHEN v_pares = 0 THEN 'no_rows' ELSE NULL END);
  END IF;

  RETURN jsonb_build_object('value', NULL, 'series', v_series,
    'empty_reason', CASE WHEN v_pares = 0 THEN 'no_rows' ELSE NULL END);
END;
$$;

-- _metric_leaf_clientes_sem_resposta (de 20270821210000_metric_clientes_sem_resposta.sql)
CREATE OR REPLACE FUNCTION public._metric_leaf_clientes_sem_resposta(
  p_org_id uuid, p_recorte text, p_filters jsonb
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = 'public'
AS $$
DECLARE
  v_dias int;
  v_val bigint;
  v_series jsonb;
  v_base bigint;
BEGIN
  IF p_recorte NOT IN ('total', 'origem', 'tag') THEN
    RAISE EXCEPTION 'recorte % incompatible with measure clientes_sem_resposta', p_recorte
      USING ERRCODE = '22023';
  END IF;

  -- Janela padrão de 3 dias (decisão do CTO). Fica como constante nomeada em
  -- vez de literal solto: quando alguém quiser tornar isso configurável por
  -- org, há UM lugar para mexer.
  v_dias := 3;

  -- Quantos leads da coorte têm conversa? É a base de `empty_reason`: "nenhum
  -- cliente esperando" é resposta; "esta org não usa WhatsApp" é ausência.
  SELECT count(DISTINCT m.lead_id) INTO v_base
  FROM public.whatsapp_messages m
  WHERE m.organization_id = p_org_id
    AND m.lead_id IS NOT NULL
    AND m.deleted_at IS NULL;

  IF p_recorte = 'total' THEN
    SELECT count(*) INTO v_val
    FROM (
      SELECT DISTINCT ON (m.lead_id) m.lead_id, m.direction, m.timestamp
      FROM public.whatsapp_messages m
      WHERE m.organization_id = p_org_id
        AND m.lead_id IS NOT NULL
        AND m.deleted_at IS NULL
      ORDER BY m.lead_id, m.timestamp DESC
    ) u
    JOIN public.leads l ON l.id = u.lead_id
    WHERE u.direction = 'outgoing'
      AND u.timestamp < now() - make_interval(days => v_dias)
      AND public._metric_lead_na_coorte(l.deleted_at, l.is_shadow, l.id, p_org_id)
      AND ((p_filters->>'origin') IS NULL OR l.origin = (p_filters->>'origin'))
      AND ((p_filters->>'tag_id') IS NULL OR EXISTS (SELECT 1 FROM public.lead_tags lt
             WHERE lt.lead_id = l.id AND lt.tag_id = (p_filters->>'tag_id')::uuid));

    RETURN jsonb_build_object('value', v_val, 'series', NULL,
      'empty_reason', CASE WHEN v_base = 0 THEN 'no_rows' ELSE NULL END);
  END IF;

  -- origem | tag
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'key', g.bucket_key, 'label', g.bucket_label, 'value', g.val
         ) ORDER BY g.val DESC), '[]'::jsonb)
  INTO v_series
  FROM (
    SELECT
      CASE p_recorte WHEN 'origem' THEN COALESCE(l.origin, 'sem_origem') ELSE t.id::text END AS bucket_key,
      CASE p_recorte WHEN 'origem' THEN COALESCE(l.origin, 'Sem origem') ELSE COALESCE(t.name, 'Sem tag') END AS bucket_label,
      count(DISTINCT l.id) AS val
    FROM (
      SELECT DISTINCT ON (m.lead_id) m.lead_id, m.direction, m.timestamp
      FROM public.whatsapp_messages m
      WHERE m.organization_id = p_org_id
        AND m.lead_id IS NOT NULL
        AND m.deleted_at IS NULL
      ORDER BY m.lead_id, m.timestamp DESC
    ) u
    JOIN public.leads l ON l.id = u.lead_id
    LEFT JOIN public.lead_tags lt ON p_recorte = 'tag' AND lt.lead_id = l.id
    LEFT JOIN public.tags t ON t.id = lt.tag_id
    WHERE u.direction = 'outgoing'
      AND u.timestamp < now() - make_interval(days => v_dias)
      AND public._metric_lead_na_coorte(l.deleted_at, l.is_shadow, l.id, p_org_id)
      AND ((p_filters->>'origin') IS NULL OR l.origin = (p_filters->>'origin'))
    GROUP BY 1, 2
  ) g;

  RETURN jsonb_build_object('value', NULL, 'series', v_series,
    'empty_reason', CASE WHEN v_base = 0 THEN 'no_rows' ELSE NULL END);
END;
$$;

-- _metric_leaf_automacao (de 20270821220000_metric_taxa_resposta_automacao.sql)
CREATE OR REPLACE FUNCTION public._metric_leaf_automacao(
  p_org_id uuid, p_recorte text, p_bounds tstzrange, p_tz text,
  p_filters jsonb, p_criterio text
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = 'public'
AS $$
DECLARE
  v_val bigint; v_series jsonb; v_base bigint;
BEGIN
  IF p_criterio NOT IN ('entregues', 'respondidos') THEN
    RAISE EXCEPTION 'unknown criterio % for automacao', p_criterio USING ERRCODE = '22023';
  END IF;
  IF p_recorte NOT IN ('total', 'tempo', 'origem') THEN
    RAISE EXCEPTION 'recorte % incompatible with measure automacao', p_recorte
      USING ERRCODE = '22023';
  END IF;

  -- Base para `empty_reason`: houve disparo de automação na janela? "Nenhuma
  -- resposta" é resposta; "esta org não usa automação" é ausência.
  SELECT count(*) INTO v_base
  FROM public.whatsapp_messages m
  WHERE m.organization_id = p_org_id
    AND m.direction = 'outgoing'
    AND m.sent_source IN ('workflow', 'copilot')
    AND m.deleted_at IS NULL
    AND m.timestamp <@ p_bounds;

  IF p_recorte = 'total' THEN
    SELECT count(*) INTO v_val
    FROM public.whatsapp_messages m
    LEFT JOIN public.leads l ON l.id = m.lead_id
    WHERE m.organization_id = p_org_id
      AND m.direction = 'outgoing'
      AND m.sent_source IN ('workflow', 'copilot')
      AND m.status IN ('delivered', 'read')
      AND m.deleted_at IS NULL
      AND m.timestamp <@ p_bounds
      AND ((p_filters->>'origin') IS NULL OR l.origin = (p_filters->>'origin'))
      AND (p_criterio = 'entregues' OR EXISTS (
            SELECT 1 FROM public.whatsapp_messages r
            WHERE r.organization_id = m.organization_id
              AND r.lead_id = m.lead_id
              AND r.direction = 'incoming'
              AND r.deleted_at IS NULL
              AND r.timestamp > m.timestamp
              AND r.timestamp <= m.timestamp + interval '72 hours'));

    RETURN jsonb_build_object('value', v_val, 'series', NULL,
      'empty_reason', CASE WHEN v_base = 0 THEN 'no_rows' ELSE NULL END);
  END IF;

  -- tempo | origem
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'key', g.bucket_key, 'label', g.bucket_label, 'value', g.val
         ) ORDER BY g.val DESC), '[]'::jsonb)
  INTO v_series
  FROM (
    SELECT
      CASE p_recorte
        WHEN 'tempo'  THEN to_char((m.timestamp AT TIME ZONE p_tz)::date, 'YYYY-MM-DD')
        ELSE               COALESCE(l.origin, 'sem_origem')
      END AS bucket_key,
      CASE p_recorte
        WHEN 'tempo'  THEN to_char((m.timestamp AT TIME ZONE p_tz)::date, 'DD/MM')
        ELSE               COALESCE(l.origin, 'Sem origem')
      END AS bucket_label,
      count(*) AS val
    FROM public.whatsapp_messages m
    LEFT JOIN public.leads l ON l.id = m.lead_id
    WHERE m.organization_id = p_org_id
      AND m.direction = 'outgoing'
      AND m.sent_source IN ('workflow', 'copilot')
      AND m.status IN ('delivered', 'read')
      AND m.deleted_at IS NULL
      AND m.timestamp <@ p_bounds
      AND ((p_filters->>'origin') IS NULL OR l.origin = (p_filters->>'origin'))
      AND (p_criterio = 'entregues' OR EXISTS (
            SELECT 1 FROM public.whatsapp_messages r
            WHERE r.organization_id = m.organization_id
              AND r.lead_id = m.lead_id
              AND r.direction = 'incoming'
              AND r.deleted_at IS NULL
              AND r.timestamp > m.timestamp
              AND r.timestamp <= m.timestamp + interval '72 hours'))
    GROUP BY 1, 2
  ) g;

  RETURN jsonb_build_object('value', NULL, 'series', v_series,
    'empty_reason', CASE WHEN v_base = 0 THEN 'no_rows' ELSE NULL END);
END;
$$;

-- _metric_leaf_curva_abc (de 20270908010000_metricas_de_produto_leem_deal_items.sql)
CREATE OR REPLACE FUNCTION public._metric_leaf_curva_abc(
  p_org_id uuid,
  p_recorte text,
  p_bounds tstzrange,
  p_tz text,
  p_filters jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_series jsonb;
  v_base bigint;
BEGIN
  IF p_recorte <> 'produto' THEN
    RAISE EXCEPTION 'recorte % incompatible with measure curva_abc', p_recorte
      USING ERRCODE = '22023';
  END IF;

  -- `v_base` responde "houve linha na janela?" para distinguir "zero vendas" de
  -- "vendas sem produto". Conta pela mesma preferência da série, senão a org
  -- que só tem item no caderno novo leria `empty_reason = 'no_rows'` tendo dado.
  SELECT count(*) INTO v_base
  FROM public.pipeline_entries pe
  LEFT JOIN public.deals d ON d.id = pe.deal_id AND d.deleted_at IS NULL
  CROSS JOIN LATERAL (
    SELECT di.id
    FROM public.deal_items di
    WHERE di.deal_id = d.id
    UNION ALL
    SELECT ppi.id
    FROM public.pipe_proposta_items ppi
    WHERE ppi.pipe_proposta_id = pe.id
      AND NOT EXISTS (SELECT 1 FROM public.deal_items di2 WHERE di2.deal_id = d.id)
  ) it
  WHERE pe.organization_id = p_org_id
    AND pe.stage_key = 'vendido'
    AND COALESCE(pe.closed_at, pe.entered_at) <@ p_bounds;

  WITH por_produto AS (
    SELECT
      p.id AS product_id,
      p.name AS product_name,
      SUM(it.valor) AS receita
    FROM public.pipeline_entries pe
    LEFT JOIN public.deals d ON d.id = pe.deal_id AND d.deleted_at IS NULL
    CROSS JOIN LATERAL (
      SELECT di.product_id, di.total AS valor
      FROM public.deal_items di
      WHERE di.deal_id = d.id
      UNION ALL
      SELECT ppi.product_id, COALESCE(ppi.sale_value, 0)
      FROM public.pipe_proposta_items ppi
      WHERE ppi.pipe_proposta_id = pe.id
        AND NOT EXISTS (SELECT 1 FROM public.deal_items di2 WHERE di2.deal_id = d.id)
    ) it
    JOIN public.products p ON p.id = it.product_id
    WHERE pe.organization_id = p_org_id
      AND pe.stage_key = 'vendido'
      AND COALESCE(pe.closed_at, pe.entered_at) <@ p_bounds
      AND ((p_filters->>'product_id') IS NULL OR p.id = (p_filters->>'product_id')::uuid)
    GROUP BY p.id, p.name
    HAVING SUM(it.valor) > 0
  ),
  acumulado AS (
    SELECT
      product_id, product_name, receita,
      -- Acumulado APÓS incluir este produto. É o que faz o produto que cruza a
      -- fronteira pertencer à classe de cima.
      SUM(receita) OVER (ORDER BY receita DESC, product_name)
        / NULLIF(SUM(receita) OVER (), 0) AS fracao
    FROM por_produto
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'key', a.product_id,
           'label', a.classe || ' · ' || a.product_name,
           'value', a.receita
         ) ORDER BY a.receita DESC), '[]'::jsonb)
  INTO v_series
  FROM (
    SELECT
      product_id, product_name, receita,
      CASE
        WHEN fracao <= 0.80 THEN 'A'
        WHEN fracao <= 0.95 THEN 'B'
        ELSE 'C'
      END AS classe
    FROM acumulado
  ) a;

  RETURN jsonb_build_object('value', NULL, 'series', v_series,
    'empty_reason', CASE WHEN v_base = 0 THEN 'no_rows' ELSE NULL END);
END;
$function$;

-- _metric_leaf_coorte_etapa (de 20270918000030_o_cabecalho_do_funil_le_o_desfecho.sql)
CREATE OR REPLACE FUNCTION public._metric_leaf_coorte_etapa(p_org_id uuid, p_recorte text, p_bounds tstzrange, p_tz text, p_filters jsonb, p_modo text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_from text := p_filters->>'from_stage_key';
  v_to   text := p_filters->>'to_stage_key';
  v_pipe uuid := NULLIF(p_filters->>'pipeline_id', '')::uuid;
  v_base bigint; v_val bigint;
BEGIN
  -- Sem as duas etapas a pergunta não existe. Falhar ALTO — devolver 0 aqui
  -- seria um zero que parece resposta (obrigação da Emenda 1).
  IF v_from IS NULL OR v_to IS NULL THEN
    RAISE EXCEPTION
      'conversão entre etapas exige os filtros from_stage_key e to_stage_key'
      USING ERRCODE = '22023';
  END IF;
  IF v_from = v_to THEN
    RAISE EXCEPTION 'origem e destino são a mesma etapa (%)', v_from USING ERRCODE = '22023';
  END IF;

  -- p_modo é interno (só o despachante o escreve), e mesmo assim é conferido
  -- AQUI. Motivo mecânico: o `CASE` do FILTER abaixo não tem ELSE, então modo
  -- desconhecido devolveria NULL, e `FILTER (WHERE NULL)` EXCLUI a linha — a
  -- função retornaria 0 calada. Zero que parece resposta é o defeito que a
  -- Emenda 1 manda evitar, e não deixa de ser defeito por ser interno.
  IF p_modo NOT IN ('origem','convertidos','em_aberto') THEN
    RAISE EXCEPTION 'modo de coorte desconhecido: %', p_modo USING ERRCODE = '22023';
  END IF;

  -- STABLE é somente-leitura: CTE, nunca CREATE TEMP TABLE (levanta 25006).
  WITH coorte AS (
    SELECT e.entry_id, min(e.occurred_at) AS entrou_em
    FROM public.pipeline_stage_events e
    WHERE e.organization_id = p_org_id
      AND e.to_stage_key = v_from
      AND e.entry_id IS NOT NULL
      AND (v_pipe IS NULL OR e.pipeline_id = v_pipe)
    GROUP BY e.entry_id
    -- PRIMEIRA chegada dentro da janela. Quem já estava na etapa antes não
    -- entra: a coorte é de quem CHEGOU no período, não de quem estava lá.
    HAVING min(e.occurred_at) <@ p_bounds
  ),
  classificada AS (
    SELECT
      c.entry_id,
      EXISTS (
        SELECT 1 FROM public.pipeline_stage_events e2
        WHERE e2.organization_id = p_org_id
          AND e2.entry_id = c.entry_id
          AND e2.to_stage_key = v_to
          AND e2.occurred_at >= c.entrou_em
      ) AS chegou,
      -- B2d: "teve desfecho" passou a ser propriedade do NEGÓCIO, não do
      -- caminho que o card fez pelas etapas. Antes se perguntava se ele
      -- ENCOSTOU numa etapa governada como won/lost; agora se pergunta se o
      -- negócio foi decidido — que é a pergunta que a coorte sempre quis fazer.
      --
      -- Muda um caso real: o negócio fechado pelo botão, sem o card sair do
      -- lugar, contava como "em aberto" na coorte. Contava errado.
      EXISTS (
        SELECT 1
        FROM public.pipeline_entries pe4
        JOIN public.deals d ON d.id = pe4.deal_id
        WHERE pe4.id = c.entry_id
          AND pe4.organization_id = p_org_id
          AND d.outcome IN ('won','lost')
      ) AS teve_desfecho
    FROM coorte c
  )
  SELECT
    count(*),
    count(*) FILTER (
      WHERE CASE p_modo
              WHEN 'origem'      THEN true
              WHEN 'convertidos' THEN chegou
              WHEN 'em_aberto'   THEN NOT chegou AND NOT teve_desfecho
            END
    )
  INTO v_base, v_val
  FROM classificada;

  RETURN jsonb_build_object(
    'value', v_val,
    'series', NULL,
    -- `no_rows` é da COORTE, não do recorte: coorte vazia significa que ninguém
    -- entrou na etapa de origem na janela, e aí a conversão não tem denominador.
    -- Sem isto, 0 ÷ 0 apareceria como 0% em vez de travessão.
    'empty_reason', CASE WHEN v_base = 0 THEN 'no_rows' ELSE NULL END
  );
END;
$function$
;

-- _metric_leaf_leads_qualidade (de 20270821135000_metric_coorte_canonica_leads.sql)
CREATE OR REPLACE FUNCTION public._metric_leaf_leads_qualidade(
  p_org_id uuid, p_recorte text, p_bounds tstzrange, p_tz text,
  p_filters jsonb, p_criterio text
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = 'public'
AS $$
DECLARE
  v_series jsonb; v_base_count bigint;
BEGIN
  -- Conjunto fechado, verificado. Sem isto, um critério digitado errado numa
  -- migration futura cairia em "nenhum predicado casou" e devolveria a coorte
  -- inteira como se fosse a fatia — número maior, plausível, e errado.
  IF p_criterio NOT IN ('avaliados', 'nao_avaliados', 'bons') THEN
    RAISE EXCEPTION 'unknown criterio % for leads_qualidade', p_criterio
      USING ERRCODE = '22023';
  END IF;

  SELECT count(*) INTO v_base_count
  FROM public.leads l
  WHERE l.organization_id = p_org_id
    AND public._metric_lead_na_coorte(l.deleted_at, l.is_shadow, l.id, p_org_id)
    AND COALESCE(l.metrics_period_at, l.created_at) <@ p_bounds
    AND public._metric_qualidade_casa(
          COALESCE(l.qualification_tier, l.pre_qualification_tier), p_criterio)
    AND ((p_filters->>'member_id')  IS NULL OR l.responsible_user_id = (p_filters->>'member_id')::uuid)
    AND ((p_filters->>'origin')     IS NULL OR l.origin = (p_filters->>'origin'))
    AND ((p_filters->>'tag_id')     IS NULL OR EXISTS (SELECT 1 FROM public.lead_tags lt
           WHERE lt.lead_id = l.id AND lt.tag_id = (p_filters->>'tag_id')::uuid))
    AND ((p_filters->>'product_id') IS NULL OR EXISTS (SELECT 1 FROM public.lead_products lp
           WHERE lp.lead_id = l.id AND lp.product_id = (p_filters->>'product_id')::uuid));

  IF p_recorte = 'total' THEN
    RETURN jsonb_build_object('value', v_base_count, 'series', NULL,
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
        AND public._metric_qualidade_casa(
              COALESCE(l.qualification_tier, l.pre_qualification_tier), p_criterio)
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
        AND public._metric_qualidade_casa(
              COALESCE(l.qualification_tier, l.pre_qualification_tier), p_criterio)
        AND ((p_filters->>'member_id') IS NULL OR l.responsible_user_id = (p_filters->>'member_id')::uuid)
        AND ((p_filters->>'origin')    IS NULL OR l.origin = (p_filters->>'origin'))
      GROUP BY p.id, p.name
    ) g;
    RETURN jsonb_build_object('value', NULL, 'series', v_series,
      'empty_reason', CASE WHEN v_base_count = 0 THEN 'no_rows' ELSE NULL END);

  ELSE
    -- origem | tempo. Mesma forma do `_metric_leaf_leads_criados`, incluindo a
    -- ordenação por valor desc, que é invariante do motor e vale para `tempo`
    -- também — quem desenha linha reordena por data antes.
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
        AND public._metric_qualidade_casa(
              COALESCE(l.qualification_tier, l.pre_qualification_tier), p_criterio)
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
