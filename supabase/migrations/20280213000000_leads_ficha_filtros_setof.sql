-- 20280213000000_leads_ficha_filtros_setof.sql
--
-- CORREÇÃO DE DESEMPENHO de 20280212000000_leads_filtros_ficha_parceiro.sql.
-- Substitui os cinco campos calculados por UMA função que devolve `SETOF leads`.
--
-- ── O que estava errado ──────────────────────────────────────────────────
-- Medido em produção (Café Jurerê, 13 mil leads) como usuário `authenticated`,
-- com RLS, cada filtro limitado a 1.000 linhas como a lista faz:
--     campos calculados INVOKER ... negócios 17 s, etiquetas 14 s, cidade e
--                                   "mais de um negócio" estouraram 25 s
--     campos calculados DEFINER ... 3 a 7,5 s
--     varredura de `leads` sob RLS, filtro simples (linha de base) ... 1,6 s
-- Os ~130–210 ms da migration anterior foram medidos como `postgres`, sem RLS.
--
-- Causa: função ESCALAR com subconsulta não é inlinada pelo Postgres; roda uma
-- vez por lead (~0,4 ms de sobrecarga cada), e com SECURITY INVOKER a RLS das
-- tabelas internas chama `get_my_organization_ids()` a cada execução.
-- Seis consultas por tela (lista, quatro abas, cards) com `statement_timeout` de
-- 8 s não fecham essa conta.
--
-- ── A forma certa ────────────────────────────────────────────────────────
-- `leads_ficha(...)` é SQL INVOKER, STABLE, de um único SELECT e sem
-- `SET search_path`: o Postgres a INLINA na consulta de quem a chama, e as
-- subconsultas viram parte do plano (índices, RLS como InitPlan uma vez só). O
-- PostgREST a expõe como fonte: `supabase.rpc('leads_ficha', {...}).select(...)`
-- aceita os mesmos filtros, ordenação, paginação e embeds de `leads`, e a RLS
-- de `leads` e das tabelas internas continua sendo a do CHAMADOR.
-- Medido na mesma org, mesmo usuário, mesma forma de consulta (SQL equivalente):
--     situação ............ 1,3 s     mais de um negócio ... 1,5 s
--     etiqueta ............ 2,8 s     (linha de base: 1,6 s)
--
-- Parâmetro NULL = sem esse recorte. Todos juntos = E entre grupos; dentro de um
-- grupo, qualquer opção casa. As regras são as da ficha e da `relacao_negocios`:
--   • situação/cidade: cadastro do ERP antes da coluna (`erp_metadata.cadastro`,
--     depois `erp_metadata.<chave>`, depois `erp_status`/`erp_city`), cliente por
--     `external_id = btrim(erp_code)` e não por `lead_id`;
--   • negócio = card do lead em funil ATIVO; aberto = `deals.outcome`, e sem ele
--     a etapa `won`/`lost` encerra. Venda avulsa (deal sem card) não conta.
--
-- Remove os cinco campos calculados (nenhum chegou ao front; ver o PR).
-- Rollback: supabase/migrations/rollback/20280213000000_leads_ficha_filtros_setof.sql

BEGIN;

DROP FUNCTION IF EXISTS public.lead_erp_situacao(public.leads);
DROP FUNCTION IF EXISTS public.lead_erp_cidade(public.leads);
DROP FUNCTION IF EXISTS public.lead_negocios_abertos(public.leads);
DROP FUNCTION IF EXISTS public.lead_negocios_total(public.leads);
DROP FUNCTION IF EXISTS public.lead_tag_ids(public.leads);

CREATE OR REPLACE FUNCTION public.leads_ficha(
  p_situacoes text[] DEFAULT NULL,
  p_cidades   text[] DEFAULT NULL,
  p_tag_ids   uuid[] DEFAULT NULL,
  p_negocios  text   DEFAULT NULL
)
RETURNS SETOF public.leads
LANGUAGE sql STABLE SECURITY INVOKER
AS $$
  SELECT l.*
  FROM public.leads l
  -- Negócios do lead, abertos e total numa passada só. `WHERE p_negocios IS NOT
  -- NULL` desliga a subconsulta inteira (filtro de uma vez, "One-Time Filter")
  -- quando não há recorte por negócios: quem filtra só por situação não paga
  -- uma sonda por lead. Antes isto era um EXISTS dentro de CASE, que o planner
  -- não vira junção: 5 a 9 s em 13 mil leads contra ~1,5 s agora.
  LEFT JOIN LATERAL (
    SELECT count(*) FILTER (WHERE CASE
             WHEN d.outcome IN ('won', 'lost', 'open') THEN d.outcome
             WHEN st.stage_role IN ('won', 'lost') THEN st.stage_role::text
             ELSE 'open'
           END = 'open')::integer AS abertos,
           count(*)::integer AS total
    FROM public.pipeline_entries pe
    JOIN public.pipelines p ON p.id = pe.pipeline_id
      AND p.organization_id = pe.organization_id AND p.is_active = true
    LEFT JOIN public.deals d ON d.id = pe.deal_id
      AND d.organization_id = pe.organization_id AND d.deleted_at IS NULL
    LEFT JOIN public.pipeline_stages st ON st.pipeline_id = pe.pipeline_id
      AND st.organization_id = pe.organization_id AND st.is_active = true
      AND (st.stage_key = pe.stage_key OR st.id::text = pe.stage_key)
    WHERE p_negocios IS NOT NULL
      AND pe.organization_id = l.organization_id AND pe.lead_id = l.id
      AND (pe.deal_id IS NULL OR d.id IS NOT NULL)
  ) n ON true
  WHERE (
      p_situacoes IS NULL
      OR coalesce((
        SELECT nullif(btrim(CASE
            WHEN jsonb_typeof(c.erp_metadata -> 'cadastro') = 'object'
             AND c.erp_metadata -> 'cadastro' <> '{}'::jsonb
              THEN c.erp_metadata -> 'cadastro' ->> 'situacaoParceiro'
            ELSE coalesce(c.erp_metadata ->> 'situacaoParceiro', c.erp_status)
          END), '')
        FROM public.upsell_clients c
        WHERE c.organization_id = l.organization_id
          AND c.external_source = 'toth'
          AND c.external_id = btrim(l.erp_code)
        LIMIT 1
      ), '-') = ANY (p_situacoes)
    )
    AND (
      p_cidades IS NULL
      OR (
        SELECT upper(nullif(btrim(CASE
            WHEN jsonb_typeof(c.erp_metadata -> 'cadastro') = 'object'
             AND c.erp_metadata -> 'cadastro' <> '{}'::jsonb
              THEN c.erp_metadata -> 'cadastro' ->> 'cidade'
            ELSE coalesce(c.erp_metadata ->> 'cidade', c.erp_city)
          END), ''))
        FROM public.upsell_clients c
        WHERE c.organization_id = l.organization_id
          AND c.external_source = 'toth'
          AND c.external_id = btrim(l.erp_code)
        LIMIT 1
      ) = ANY (p_cidades)
    )
    AND (
      p_tag_ids IS NULL
      OR EXISTS (
        SELECT 1 FROM public.lead_tags lt
        WHERE lt.lead_id = l.id AND lt.tag_id = ANY (p_tag_ids)
      )
    )
    AND (
      p_negocios IS NULL
      OR CASE p_negocios
        WHEN 'aberto' THEN n.abertos > 0
        WHEN 'sem-aberto' THEN n.abertos = 0
        WHEN 'varios' THEN n.total > 1
        WHEN 'nenhum' THEN n.total = 0
        ELSE true
      END
    );
$$;

COMMENT ON FUNCTION public.leads_ficha(text[], text[], uuid[], text) IS
  'Fonte de leads para a aba de filtros da Ficha do Parceiro: situação no ERP, cidade do ERP, etiquetas e negócios. Parâmetro NULL = sem recorte. INVOKER e inlinável; RLS do chamador. Use como rpc().select() no PostgREST.';

REVOKE ALL ON FUNCTION public.leads_ficha(text[], text[], uuid[], text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.leads_ficha(text[], text[], uuid[], text) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
