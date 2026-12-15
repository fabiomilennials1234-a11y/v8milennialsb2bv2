-- 20280220000000_funil_qualificados_historico.sql
--
-- Histórico de QUALIFICADOS por etapa de funil (Café Jurerê, 15/12).
--
-- ── O problema ────────────────────────────────────────────────────────────
-- Na VAREJO - Prospecção, a etapa "✅ Qualificado" tem transição automática para
-- o funil de negociação. `mover_negocio` MOVE a mesma linha de `pipeline_entries`
-- (ADR-0023: "avançar é mover, não copiar"), então a coluna Qualificado nunca
-- acumula nada e ninguém consegue ver quantos foram qualificados por
-- dia/semana/mês, nem quem foram.
--
-- ── Por que NÃO um card-espelho em `pipeline_entries` ─────────────────────
-- A tabela tem 33 triggers e vários disparam em INSERT (workflows "entrou na
-- etapa"/"negócio criado", captura de evento, webhooks, Riofix, Romplas). Um
-- espelho faria as automações rodarem DE NOVO para o mesmo cliente, gravaria o
-- evento de qualificação em dobro e, ao ser arrastado, seria fundido no card vivo.
--
-- ── O conserto ────────────────────────────────────────────────────────────
-- Só leitura. `pipeline_stage_events` já é a fonte append-only de "quem passou
-- por esta etapa": 68 de 70 encaminhamentos dos últimos 90 dias na CJ têm o
-- evento de entrada; os outros 2 saltaram direto (automação), e entram pelo
-- evento de saída com `from_pipeline_id`/`from_stage_key`.
--
--   qualificacoes_da_etapa      as qualificações (lead, entrada, quando) de uma etapa
--                               que tenha transição automática (`target_pipeline_id`)
--   get_qualificados_contagem   leads distintos qualificados hoje / semana / mês / total
--   get_qualificados_lista      leads qualificados no período, com dados do lead e
--                               ONDE ELE ESTÁ AGORA (ex.: Negociação › Leads para Atendimento)
--
-- Todas SECURITY INVOKER: os leads passam pela RLS do usuário (INNER JOIN em
-- `leads`), então "só os meus" e o regime de dono estrito continuam valendo, e um
-- lead que o usuário não vê não entra nem na contagem. Sem flag no banco: quem
-- decide mostrar é o front (flag `funil_qualificados_historico`); sem ela, nada
-- chama estas funções.
--
-- Rollback: supabase/migrations/rollback/20280220000000_funil_qualificados_historico.sql

-- ── As qualificações de uma etapa ──────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.qualificacoes_da_etapa(
  p_pipeline_id uuid,
  p_stage_id uuid,
  p_org_id uuid
)
RETURNS TABLE(lead_id uuid, entry_id uuid, qualified_at timestamptz)
LANGUAGE sql
STABLE
SET search_path TO ''
AS $function$
  WITH etapa AS (
    -- Só etapa com transição automática: é nela que o card "some" para o outro funil.
    SELECT s.stage_key
      FROM public.pipeline_stages s
     WHERE s.id = p_stage_id
       AND s.pipeline_id = p_pipeline_id
       AND s.organization_id = p_org_id
       AND s.target_pipeline_id IS NOT NULL
  ),
  entrou AS (
    SELECT e.lead_id, e.entry_id, e.occurred_at
      FROM public.pipeline_stage_events e
      JOIN etapa ON e.to_stage_key = etapa.stage_key
     WHERE e.organization_id = p_org_id
       AND e.pipeline_id = p_pipeline_id
       AND e.lead_id IS NOT NULL
  ),
  saltou AS (
    -- Saiu da etapa direto para outro funil, sem evento de entrada no dia anterior
    -- (automação que move sem passar pela etapa).
    SELECT e.lead_id, e.entry_id, e.occurred_at
      FROM public.pipeline_stage_events e
      JOIN etapa ON e.from_stage_key = etapa.stage_key
     WHERE e.organization_id = p_org_id
       AND e.from_pipeline_id = p_pipeline_id
       AND e.pipeline_id IS DISTINCT FROM p_pipeline_id
       AND e.lead_id IS NOT NULL
       AND NOT EXISTS (
         SELECT 1
           FROM entrou x
          WHERE x.entry_id IS NOT DISTINCT FROM e.entry_id
            AND x.occurred_at <= e.occurred_at
            AND x.occurred_at > e.occurred_at - interval '1 day'
       )
  )
  SELECT entrou.lead_id, entrou.entry_id, entrou.occurred_at FROM entrou
  UNION ALL
  SELECT saltou.lead_id, saltou.entry_id, saltou.occurred_at FROM saltou
$function$;

-- ── Contagem: hoje / semana / mês / total, no fuso da org ──────────────────
CREATE OR REPLACE FUNCTION public.get_qualificados_contagem(
  p_pipeline_id uuid,
  p_stage_id uuid,
  p_org_id uuid
)
RETURNS TABLE(hoje bigint, semana bigint, mes bigint, total bigint)
LANGUAGE plpgsql
STABLE
SET search_path TO ''
AS $function$
DECLARE
  v_tz text;
  v_hoje timestamptz;
  v_semana timestamptz;
  v_mes timestamptz;
BEGIN
  SELECT COALESCE(NULLIF(o.timezone, ''), 'America/Sao_Paulo')
    INTO v_tz
    FROM public.organizations o
   WHERE o.id = p_org_id;
  v_tz := COALESCE(v_tz, 'America/Sao_Paulo');

  -- Início do dia / da semana (segunda, a semana de trabalho da CJ) / do mês, no
  -- fuso da org, devolvido como instante.
  v_hoje   := date_trunc('day',   now() AT TIME ZONE v_tz) AT TIME ZONE v_tz;
  v_semana := date_trunc('week',  now() AT TIME ZONE v_tz) AT TIME ZONE v_tz;
  v_mes    := date_trunc('month', now() AT TIME ZONE v_tz) AT TIME ZONE v_tz;

  RETURN QUERY
  SELECT
    count(DISTINCT q.lead_id) FILTER (WHERE q.qualified_at >= v_hoje),
    count(DISTINCT q.lead_id) FILTER (WHERE q.qualified_at >= v_semana),
    count(DISTINCT q.lead_id) FILTER (WHERE q.qualified_at >= v_mes),
    count(DISTINCT q.lead_id)
  FROM public.qualificacoes_da_etapa(p_pipeline_id, p_stage_id, p_org_id) q
  JOIN public.leads l
    ON l.id = q.lead_id
   AND l.organization_id = p_org_id
   AND l.deleted_at IS NULL;
END;
$function$;

-- ── Lista: um registro por lead, a qualificação mais recente do período ────
CREATE OR REPLACE FUNCTION public.get_qualificados_lista(
  p_pipeline_id uuid,
  p_stage_id uuid,
  p_org_id uuid,
  -- 'hoje' | 'semana' | 'mes' (cortados no fuso da org, como a contagem); NULL ou
  -- qualquer outro valor = todo o histórico.
  p_periodo text DEFAULT NULL,
  p_limit integer DEFAULT 30,
  p_offset integer DEFAULT 0
)
RETURNS TABLE(
  lead_id uuid,
  lead_name text,
  lead_company text,
  lead_phone text,
  responsavel text,
  qualified_at timestamptz,
  vezes bigint,
  atual_funil text,
  atual_etapa text,
  total bigint
)
LANGUAGE sql
STABLE
SET search_path TO ''
AS $function$
  WITH fuso AS (
    SELECT COALESCE(
      (SELECT NULLIF(o.timezone, '') FROM public.organizations o WHERE o.id = p_org_id),
      'America/Sao_Paulo'
    ) AS tz
  ),
  corte AS (
    -- Início do período no fuso da org, como instante; NULL = sem corte.
    SELECT CASE p_periodo
             WHEN 'hoje'   THEN date_trunc('day',   now() AT TIME ZONE fuso.tz) AT TIME ZONE fuso.tz
             WHEN 'semana' THEN date_trunc('week',  now() AT TIME ZONE fuso.tz) AT TIME ZONE fuso.tz
             WHEN 'mes'    THEN date_trunc('month', now() AT TIME ZONE fuso.tz) AT TIME ZONE fuso.tz
           END AS desde
      FROM fuso
  ),
  q AS (
    SELECT x.lead_id,
           max(x.qualified_at) AS qualified_at,
           count(*)            AS vezes
      FROM public.qualificacoes_da_etapa(p_pipeline_id, p_stage_id, p_org_id) x
      CROSS JOIN corte
     WHERE corte.desde IS NULL OR x.qualified_at >= corte.desde
     GROUP BY x.lead_id
  ),
  visiveis AS (
    -- INNER JOIN em leads: a RLS do usuário decide quem aparece.
    SELECT q.lead_id, q.qualified_at, q.vezes,
           l.name, l.company, l.phone, l.sale_responsible_id
      FROM q
      JOIN public.leads l
        ON l.id = q.lead_id
       AND l.organization_id = p_org_id
       AND l.deleted_at IS NULL
  ),
  pagina AS (
    SELECT v.*, count(*) OVER () AS total
      FROM visiveis v
     ORDER BY v.qualified_at DESC, v.lead_id
     LIMIT GREATEST(COALESCE(p_limit, 30), 1)
    OFFSET GREATEST(COALESCE(p_offset, 0), 0)
  )
  SELECT p.lead_id,
         p.name,
         p.company,
         p.phone,
         tm.name,
         p.qualified_at,
         p.vezes,
         atual.funil,
         atual.etapa,
         p.total
    FROM pagina p
    LEFT JOIN public.team_members tm ON tm.id = p.sale_responsible_id
    LEFT JOIN LATERAL (
      -- Onde o lead está agora: o card aberto mais recente em qualquer funil.
      SELECT pl.name AS funil, st.name AS etapa
        FROM public.pipeline_entries pe
        JOIN public.pipelines pl ON pl.id = pe.pipeline_id
        LEFT JOIN public.pipeline_stages st
          ON st.pipeline_id = pe.pipeline_id AND st.stage_key = pe.stage_key
       WHERE pe.lead_id = p.lead_id
         AND pe.organization_id = p_org_id
       ORDER BY (pe.closed_at IS NULL) DESC, pe.stage_changed_at DESC NULLS LAST, pe.created_at DESC
       LIMIT 1
    ) atual ON true
   ORDER BY p.qualified_at DESC, p.lead_id
$function$;

-- ── Grants: authenticated lê; anon e PUBLIC não ────────────────────────────
REVOKE ALL ON FUNCTION public.qualificacoes_da_etapa(uuid, uuid, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_qualificados_contagem(uuid, uuid, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_qualificados_lista(uuid, uuid, uuid, text, integer, integer) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.qualificacoes_da_etapa(uuid, uuid, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_qualificados_contagem(uuid, uuid, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_qualificados_lista(uuid, uuid, uuid, text, integer, integer) TO authenticated, service_role;

COMMENT ON FUNCTION public.qualificacoes_da_etapa(uuid, uuid, uuid) IS
  'Qualificações (lead, entrada, quando) de uma etapa com transição automática, lidas de pipeline_stage_events. Só leitura.';
COMMENT ON FUNCTION public.get_qualificados_contagem(uuid, uuid, uuid) IS
  'Leads distintos qualificados hoje/semana/mês/total numa etapa com transição automática, no fuso da org. INVOKER: a RLS de leads decide a visibilidade.';
COMMENT ON FUNCTION public.get_qualificados_lista(uuid, uuid, uuid, text, integer, integer) IS
  'Leads qualificados no período, um por lead, com dados do lead e onde ele está agora. INVOKER: a RLS de leads decide a visibilidade.';
