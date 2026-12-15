-- 20280219000500_metricas_de_estado_e_conversa_filtram_por_vendedor.sql
--
-- O Estúdio de Métricas ganhou o filtro de VENDEDOR na barra. O motor já
-- aceitava `member_id` em `p_filters` (allowlist de fn_metric_measure e do
-- validador de métricas personalizadas), mas OITO folhas liam `p_filters` e
-- ignoravam essa chave — ou a comparavam com a coluna errada. Com o vendedor
-- escolhido, o card seguia mostrando a organização inteira (ou 7% dela).
--
-- QUEM É "O VENDEDOR" EM CADA FAMÍLIA
--
-- Não existe um "vendedor" único no modelo. A regra por família segue a que o
-- motor JÁ usa nas folhas irmãs, para que "João" signifique a mesma coisa em
-- dois cards lado a lado:
--
--   Família do LEAD (conversa e qualidade)
--     tempo_resposta_equipe, clientes_sem_resposta, disparos_*,
--     leads_avaliados, leads_nao_avaliados, boas_avaliacoes
--       dono = o vendedor ocupa QUALQUER dos três papéis do lead: venda,
--       pré-venda ou responsável — um predicado por papel, ligados por OR.
--     NUNCA cadeia de fallback entre as colunas (ADR-0017, regra R5): a cadeia
--     escolheria um papel por lead e tiraria o lead do SDR quando há closer. É
--     o mesmo critério do filtro `p_filter_member_id` do dashboard do Comando,
--     então "João" é a mesma pessoa nos dois lugares. O OR não duplica nada
--     aqui: o filtro é de UM vendedor por vez, cada lead é uma linha só.
--     É "a conversa dos leads do vendedor", NÃO "o que o vendedor respondeu":
--     quem respondeu vem de `whatsapp_messages.assigned_to`, outro conceito.
--
--     🚨 NÃO é `leads.responsible_user_id`. Medido em prod (15/12/2026): ela
--     está preenchida em 6.620 de 97.494 leads vivos (6,8%), contra 48.646
--     (50%) dos três papéis juntos. Nasceu para resolver instância de ESCRITA
--     do WhatsApp e o trigger de espelhamento não a mantém. Filtrar por ela
--     mostra 7% da operação com cara de 100% — foi o defeito de
--     `leads_avaliados` e companhia até esta migration, e a guarda abaixo
--     impede a volta.
--
--   Família do NEGÓCIO (estado do funil)
--     negocios_na_etapa, leads_na_etapa, negocios_abertos, tempo_medio_etapa,
--     curva_abc, conversao_entre_etapas
--       dono = deals.owner_id; sem ele, pipeline_entries.assigned_to; sem ele,
--              os papéis do lead (mesmo OR da família do lead)
--     Mesma coluna que `valor_em_aberto` (owner_id do negócio) quando há dono
--     no negócio; a atribuição da entrada cobre o card sem negócio; e o lead é
--     o último recurso. Medido em prod nas 84.295 entradas abertas: negócio +
--     atribuição cobrem 35%; com o lead como fallback, 57%. Quando negócio e
--     lead divergem (836 casos) o NEGÓCIO vence.

--
-- FORA DESTA MIGRATION, DE PROPÓSITO
--
--   leads_sem_responsavel — "sem dono" por vendedor é contradição.
--   leads_criados          — o corpo vigente vem da #2632 (20280219000000), que
--                            ainda não está em prod; o conserto do filtro dela é a
--                            migration seguinte, que depende desta ordem.
--   ganho_perda            — já respeita: compõe `_metric_leaf_sales` e
--                            `_metric_leaf_sales_lost` passando `p_filters`.
--
-- CONTRATO PRESERVADO
--
-- Sem `member_id`, cada função devolve o MESMO que devolvia (o predicado novo
-- é `(p_filters->>'member_id') IS NULL OR ...`). Assinaturas, GRANTs e
-- SECURITY DEFINER idênticos: CREATE OR REPLACE preserva os privilégios.
--
-- Custo: `negocios_na_etapa` e afins ganham um LEFT JOIN por PK em `deals`
-- (1:1, não multiplica linha). Medido antes de aplicar em prod — ver o PR.
--
-- DDL PURA (guarda F4): só substitui função. Nenhum dado é lido para escrita.
--
-- ROLLBACK pareado: rollback/20280219000500_metricas_de_estado_e_conversa_filtram_por_vendedor.sql

-- ===========================================================================
-- 1 — NEGÓCIOS / LEADS NA ETAPA   (corpo vigente de 20270903000000)
-- ===========================================================================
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
  LEFT JOIN public.deals d ON d.id = pe.deal_id AND d.deleted_at IS NULL
  LEFT JOIN public.leads l ON l.id = pe.lead_id
  WHERE pe.organization_id = p_org_id
    AND pe.closed_at IS NULL
    AND ((p_filters->>'pipeline_id') IS NULL OR pe.pipeline_id = (p_filters->>'pipeline_id')::uuid)
    AND ((p_filters->>'member_id')   IS NULL OR (CASE WHEN COALESCE(d.owner_id, pe.assigned_to) IS NOT NULL THEN COALESCE(d.owner_id, pe.assigned_to) = (p_filters->>'member_id')::uuid ELSE (l.sale_responsible_id = (p_filters->>'member_id')::uuid OR l.pre_sale_responsible_id = (p_filters->>'member_id')::uuid OR l.responsible_id = (p_filters->>'member_id')::uuid) END));

  IF p_recorte = 'total' THEN
    -- COUNT(DISTINCT lead_id) ignora NULL por definição do SQL, e é o que se
    -- quer: entrada órfã de lead não é pessoa nenhuma.
    SELECT CASE p_unidade
             WHEN 'negocio' THEN count(*)
             ELSE                count(DISTINCT pe.lead_id)
           END
    INTO v_val
    FROM public.pipeline_entries pe
    LEFT JOIN public.deals d ON d.id = pe.deal_id AND d.deleted_at IS NULL
    LEFT JOIN public.leads l ON l.id = pe.lead_id
    WHERE pe.organization_id = p_org_id
      AND pe.closed_at IS NULL
      AND ((p_filters->>'pipeline_id') IS NULL OR pe.pipeline_id = (p_filters->>'pipeline_id')::uuid)
      AND ((p_filters->>'member_id')   IS NULL OR (CASE WHEN COALESCE(d.owner_id, pe.assigned_to) IS NOT NULL THEN COALESCE(d.owner_id, pe.assigned_to) = (p_filters->>'member_id')::uuid ELSE (l.sale_responsible_id = (p_filters->>'member_id')::uuid OR l.pre_sale_responsible_id = (p_filters->>'member_id')::uuid OR l.responsible_id = (p_filters->>'member_id')::uuid) END));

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
    LEFT JOIN public.deals d ON d.id = pe.deal_id AND d.deleted_at IS NULL
    LEFT JOIN public.leads l ON l.id = pe.lead_id
    WHERE pe.organization_id = p_org_id
      AND pe.closed_at IS NULL
      AND ((p_filters->>'pipeline_id') IS NULL OR pe.pipeline_id = (p_filters->>'pipeline_id')::uuid)
      AND ((p_filters->>'member_id')   IS NULL OR (CASE WHEN COALESCE(d.owner_id, pe.assigned_to) IS NOT NULL THEN COALESCE(d.owner_id, pe.assigned_to) = (p_filters->>'member_id')::uuid ELSE (l.sale_responsible_id = (p_filters->>'member_id')::uuid OR l.pre_sale_responsible_id = (p_filters->>'member_id')::uuid OR l.responsible_id = (p_filters->>'member_id')::uuid) END))
    GROUP BY 1, 2
  ) g;

  RETURN jsonb_build_object('value', NULL, 'series', v_series,
    'empty_reason', CASE WHEN v_base_count = 0 THEN 'no_rows' ELSE NULL END);
END;
$$;

COMMENT ON FUNCTION public._metric_leaf_stage_snapshot(uuid, text, jsonb, text) IS
  'Negócios/leads abertos por etapa. Recorta por (funil, etapa) mesmo sem funil escolhido. Filtro member_id = dono do negócio (deals.owner_id, ou a atribuição da entrada quando não há negócio).';

-- ===========================================================================
-- 2 — NEGÓCIOS ABERTOS   (corpo vigente de 20270903000000)
-- ===========================================================================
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
  LEFT JOIN public.deals d ON d.id = pe.deal_id AND d.deleted_at IS NULL
  WHERE pe.organization_id = p_org_id
    AND pe.entered_at <@ p_bounds
    AND ((p_filters->>'pipeline_id') IS NULL OR pe.pipeline_id = (p_filters->>'pipeline_id')::uuid)
    AND ((p_filters->>'member_id')   IS NULL OR (CASE WHEN COALESCE(d.owner_id, pe.assigned_to) IS NOT NULL THEN COALESCE(d.owner_id, pe.assigned_to) = (p_filters->>'member_id')::uuid ELSE (l.sale_responsible_id = (p_filters->>'member_id')::uuid OR l.pre_sale_responsible_id = (p_filters->>'member_id')::uuid OR l.responsible_id = (p_filters->>'member_id')::uuid) END))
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
    LEFT JOIN public.deals d ON d.id = pe.deal_id AND d.deleted_at IS NULL
    WHERE pe.organization_id = p_org_id
      AND pe.entered_at <@ p_bounds
      AND ((p_filters->>'pipeline_id') IS NULL OR pe.pipeline_id = (p_filters->>'pipeline_id')::uuid)
      AND ((p_filters->>'member_id')   IS NULL OR (CASE WHEN COALESCE(d.owner_id, pe.assigned_to) IS NOT NULL THEN COALESCE(d.owner_id, pe.assigned_to) = (p_filters->>'member_id')::uuid ELSE (l.sale_responsible_id = (p_filters->>'member_id')::uuid OR l.pre_sale_responsible_id = (p_filters->>'member_id')::uuid OR l.responsible_id = (p_filters->>'member_id')::uuid) END))
      AND ((p_filters->>'origin')      IS NULL OR l.origin = (p_filters->>'origin'))
    GROUP BY 1, 2
  ) g;

  RETURN jsonb_build_object('value', NULL, 'series', v_series,
    'empty_reason', CASE WHEN v_base_count = 0 THEN 'no_rows' ELSE NULL END);
END;
$$;

COMMENT ON FUNCTION public._metric_leaf_negocios_abertos(uuid, text, tstzrange, text, jsonb) IS
  'Negócios que entraram na janela. Recorte etapa agrupa por (funil, etapa). Filtro member_id = dono do negócio (deals.owner_id, ou a atribuição da entrada quando não há negócio).';

-- ===========================================================================
-- 3 — TEMPO MÉDIO NA ETAPA   (corpo vigente de 20270903000000)
-- ===========================================================================
-- O evento de etapa herda o dono da ENTRADA a que pertence (`entry_id`).
-- Evento sem `entry_id` (legado) não tem dono declarado e sai quando há
-- vendedor escolhido — melhor que atribuir a quem não é.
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
    LEFT JOIN public.pipeline_entries pe ON pe.id = pse.entry_id
    LEFT JOIN public.deals d ON d.id = pe.deal_id AND d.deleted_at IS NULL
    LEFT JOIN public.leads l ON l.id = pse.lead_id
    WHERE pse.organization_id = p_org_id
      AND ((p_filters->>'pipeline_id') IS NULL OR pse.pipeline_id = (p_filters->>'pipeline_id')::uuid)
      AND ((p_filters->>'member_id')   IS NULL OR (CASE WHEN COALESCE(d.owner_id, pe.assigned_to) IS NOT NULL THEN COALESCE(d.owner_id, pe.assigned_to) = (p_filters->>'member_id')::uuid ELSE (l.sale_responsible_id = (p_filters->>'member_id')::uuid OR l.pre_sale_responsible_id = (p_filters->>'member_id')::uuid OR l.responsible_id = (p_filters->>'member_id')::uuid) END))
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
      LEFT JOIN public.pipeline_entries pe ON pe.id = pse.entry_id
      LEFT JOIN public.deals d ON d.id = pe.deal_id AND d.deleted_at IS NULL
      LEFT JOIN public.leads l ON l.id = pse.lead_id
      WHERE pse.organization_id = p_org_id
        AND ((p_filters->>'pipeline_id') IS NULL OR pse.pipeline_id = (p_filters->>'pipeline_id')::uuid)
        AND ((p_filters->>'member_id')   IS NULL OR (CASE WHEN COALESCE(d.owner_id, pe.assigned_to) IS NOT NULL THEN COALESCE(d.owner_id, pe.assigned_to) = (p_filters->>'member_id')::uuid ELSE (l.sale_responsible_id = (p_filters->>'member_id')::uuid OR l.pre_sale_responsible_id = (p_filters->>'member_id')::uuid OR l.responsible_id = (p_filters->>'member_id')::uuid) END))
      ORDER BY pse.lead_id, pse.pipeline_id, pse.occurred_at DESC
    ) latest
    GROUP BY 1, 2
  ) g;

  RETURN jsonb_build_object('value', NULL, 'series', v_series,
    'empty_reason', CASE WHEN v_base_count = 0 THEN 'no_rows' ELSE NULL END);
END;
$$;

COMMENT ON FUNCTION public._metric_leaf_stage_duration(uuid, text, jsonb) IS
  'Dwell atual médio por etapa. Recorta por (funil, etapa) mesmo sem funil escolhido. Filtro member_id = dono da entrada do evento.';

-- ===========================================================================
-- 4 — TEMPO MÉDIO DE RESPOSTA   (corpo vigente de 20270811170001)
-- ===========================================================================
-- Dono = responsável do LEAD. Ver o cabeçalho: não é "quem respondeu".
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
      AND ((p_filters->>'member_id') IS NULL OR (l.sale_responsible_id = (p_filters->>'member_id')::uuid OR l.pre_sale_responsible_id = (p_filters->>'member_id')::uuid OR l.responsible_id = (p_filters->>'member_id')::uuid))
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

-- ===========================================================================
-- 5 — CLIENTES SEM RESPOSTA   (corpo vigente de 20270821210000)
-- ===========================================================================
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
  -- Fica da ORG de propósito: vendedor sem fila é "zero", não "sem WhatsApp".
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
      AND ((p_filters->>'member_id') IS NULL OR (l.sale_responsible_id = (p_filters->>'member_id')::uuid OR l.pre_sale_responsible_id = (p_filters->>'member_id')::uuid OR l.responsible_id = (p_filters->>'member_id')::uuid))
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
      AND ((p_filters->>'member_id') IS NULL OR (l.sale_responsible_id = (p_filters->>'member_id')::uuid OR l.pre_sale_responsible_id = (p_filters->>'member_id')::uuid OR l.responsible_id = (p_filters->>'member_id')::uuid))
    GROUP BY 1, 2
  ) g;

  RETURN jsonb_build_object('value', NULL, 'series', v_series,
    'empty_reason', CASE WHEN v_base = 0 THEN 'no_rows' ELSE NULL END);
END;
$$;

COMMENT ON FUNCTION public._metric_leaf_clientes_sem_resposta(uuid, text, jsonb) IS
  'SCRUM-419 — clientes cuja ÚLTIMA mensagem é nossa há 3 dias ou mais. Estado (âncora hoje), não fluxo. Filtro member_id = responsável do lead.';

-- ===========================================================================
-- 6 — DISPAROS DE AUTOMAÇÃO   (corpo vigente de 20270821220000)
-- ===========================================================================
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
  -- resposta" é resposta; "esta org não usa automação" é ausência. Fica da ORG
  -- de propósito: vendedor sem disparo é "zero", não "org sem automação".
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
      AND ((p_filters->>'member_id') IS NULL OR (l.sale_responsible_id = (p_filters->>'member_id')::uuid OR l.pre_sale_responsible_id = (p_filters->>'member_id')::uuid OR l.responsible_id = (p_filters->>'member_id')::uuid))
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
      AND ((p_filters->>'member_id') IS NULL OR (l.sale_responsible_id = (p_filters->>'member_id')::uuid OR l.pre_sale_responsible_id = (p_filters->>'member_id')::uuid OR l.responsible_id = (p_filters->>'member_id')::uuid))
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

COMMENT ON FUNCTION public._metric_leaf_automacao(uuid, text, tstzrange, text, jsonb, text) IS
  'SCRUM-421 — disparos de automação (workflow/copilot) ENTREGUES, e os que receberam resposta em 72h. Um leaf para as duas: numerador tem que ser subconjunto do denominador. Filtro member_id = responsável do lead.';

-- ===========================================================================
-- 7 — CURVA ABC   (corpo vigente de 20270908010000)
-- ===========================================================================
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
  LEFT JOIN public.leads l ON l.id = pe.lead_id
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
    AND COALESCE(pe.closed_at, pe.entered_at) <@ p_bounds
    AND ((p_filters->>'member_id') IS NULL OR (CASE WHEN COALESCE(d.owner_id, pe.assigned_to) IS NOT NULL THEN COALESCE(d.owner_id, pe.assigned_to) = (p_filters->>'member_id')::uuid ELSE (l.sale_responsible_id = (p_filters->>'member_id')::uuid OR l.pre_sale_responsible_id = (p_filters->>'member_id')::uuid OR l.responsible_id = (p_filters->>'member_id')::uuid) END));

  WITH por_produto AS (
    SELECT
      p.id AS product_id,
      p.name AS product_name,
      SUM(it.valor) AS receita
    FROM public.pipeline_entries pe
    LEFT JOIN public.deals d ON d.id = pe.deal_id AND d.deleted_at IS NULL
    LEFT JOIN public.leads l ON l.id = pe.lead_id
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
      AND ((p_filters->>'member_id') IS NULL OR (CASE WHEN COALESCE(d.owner_id, pe.assigned_to) IS NOT NULL THEN COALESCE(d.owner_id, pe.assigned_to) = (p_filters->>'member_id')::uuid ELSE (l.sale_responsible_id = (p_filters->>'member_id')::uuid OR l.pre_sale_responsible_id = (p_filters->>'member_id')::uuid OR l.responsible_id = (p_filters->>'member_id')::uuid) END))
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

-- ===========================================================================
-- 8 — CONVERSÃO ENTRE ETAPAS   (corpo vigente de 20270918000030)
-- ===========================================================================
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
      -- Vendedor: a coorte é de ENTRADAS, e a entrada tem dono (negócio ou
      -- atribuição). Filtrar aqui, antes do agrupamento, mantém numerador e
      -- denominador na mesma população.
      AND ((p_filters->>'member_id') IS NULL OR EXISTS (
            SELECT 1
            FROM public.pipeline_entries pe5
            LEFT JOIN public.deals d5 ON d5.id = pe5.deal_id AND d5.deleted_at IS NULL
            LEFT JOIN public.leads l5 ON l5.id = pe5.lead_id
            WHERE pe5.id = e.entry_id
              AND pe5.organization_id = p_org_id
              AND (CASE WHEN COALESCE(d5.owner_id, pe5.assigned_to) IS NOT NULL THEN COALESCE(d5.owner_id, pe5.assigned_to) = (p_filters->>'member_id')::uuid ELSE (l5.sale_responsible_id = (p_filters->>'member_id')::uuid OR l5.pre_sale_responsible_id = (p_filters->>'member_id')::uuid OR l5.responsible_id = (p_filters->>'member_id')::uuid) END)))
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

-- ===========================================================================
-- 9 — LEADS AVALIADOS / NÃO AVALIADOS / BOAS AVALIAÇÕES   (corpo vigente de 20270821135000)
-- ===========================================================================
-- O filtro `member_id` desta folha comparava com `leads.responsible_user_id`,
-- preenchida em ~7% dos leads vivos (medido em prod): o vendedor via 7% da
-- operação com cara de 100%. Passa a ser o responsável CANÔNICO — o mesmo
-- COALESCE de `leads_sem_responsavel`, que fecha com ela por construção.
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
    AND ((p_filters->>'member_id')  IS NULL OR (l.sale_responsible_id = (p_filters->>'member_id')::uuid OR l.pre_sale_responsible_id = (p_filters->>'member_id')::uuid OR l.responsible_id = (p_filters->>'member_id')::uuid))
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
        AND public._metric_qualidade_casa(
              COALESCE(l.qualification_tier, l.pre_qualification_tier), p_criterio)
        AND ((p_filters->>'member_id') IS NULL OR (l.sale_responsible_id = (p_filters->>'member_id')::uuid OR l.pre_sale_responsible_id = (p_filters->>'member_id')::uuid OR l.responsible_id = (p_filters->>'member_id')::uuid))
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

-- ===========================================================================
-- 10 — GUARDA
-- ===========================================================================
-- Cada folha acima tem que LER `member_id`. Se alguém a reescrever de uma
-- versão antiga e perder o predicado, o card volta a mostrar a organização
-- inteira com o vendedor marcado — sem erro nenhum. Os privilégios também
-- não podem ter mudado: são internas do motor.
DO $guard$
DECLARE
  v_fn regprocedure;
  v_fns regprocedure[] := ARRAY[
    'public._metric_leaf_stage_snapshot(uuid, text, jsonb, text)'::regprocedure,
    'public._metric_leaf_negocios_abertos(uuid, text, tstzrange, text, jsonb)'::regprocedure,
    'public._metric_leaf_stage_duration(uuid, text, jsonb)'::regprocedure,
    'public._metric_leaf_tempo_resposta(uuid, text, tstzrange, text, jsonb)'::regprocedure,
    'public._metric_leaf_clientes_sem_resposta(uuid, text, jsonb)'::regprocedure,
    'public._metric_leaf_automacao(uuid, text, tstzrange, text, jsonb, text)'::regprocedure,
    'public._metric_leaf_curva_abc(uuid, text, tstzrange, text, jsonb)'::regprocedure,
    'public._metric_leaf_coorte_etapa(uuid, text, tstzrange, text, jsonb, text)'::regprocedure,
    'public._metric_leaf_leads_qualidade(uuid, text, tstzrange, text, jsonb, text)'::regprocedure
  ];
BEGIN
  FOREACH v_fn IN ARRAY v_fns LOOP
    IF position('member_id' IN pg_get_functiondef(v_fn)) = 0 THEN
      RAISE EXCEPTION 'GUARDA: % não lê member_id — o filtro de vendedor voltaria a ser ignorado', v_fn;
    END IF;
    -- `responsible_user_id` cobre ~7% dos leads: filtro de vendedor por ela
    -- volta a mostrar uma fração da operação como se fosse tudo.
    IF position('responsible_user_id' IN pg_get_functiondef(v_fn)) > 0 THEN
      RAISE EXCEPTION 'GUARDA: % filtra vendedor por leads.responsible_user_id (cobre ~7%% dos leads)', v_fn;
    END IF;
    IF has_function_privilege('anon', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'GUARDA: anon executa % — interno do motor não pode', v_fn;
    END IF;
    IF has_function_privilege('authenticated', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'GUARDA: authenticated executa % — interno do motor não pode', v_fn;
    END IF;
  END LOOP;
END
$guard$;
