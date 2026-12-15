-- 20280219000000_metric_leads_por_responsavel.sql
--
-- "Quantos leads foram para cada usuário" — recorte `responsavel` na medida
-- `leads_criados`, liberado POR ORGANIZAÇÃO (v1: só JR Tex).
--
-- ── Por que existe ───────────────────────────────────────────────────────
-- O Estúdio de Métricas monta cada janela como MEDIDA × RECORTE. A medida
-- "Leads que entraram" (`leads_criados`) aceitava `total, tempo, origem, tag,
-- produto` — conferido em prod — e nenhum recorte por pessoa. O número existia
-- no banco e não tinha como chegar à tela: a Riofix/JR Tex só conseguia obtê-lo
-- filtrando a aba Leads por "Dono", um usuário de cada vez.
--
-- Os recortes por pessoa que já existem (`closer`, `sdr`) NÃO servem aqui. Eles
-- respondem "quem FECHOU" e "quem MARCOU" — leem `sale_responsible_id` e
-- `pre_sale_responsible_id` de venda e reunião. A pergunta do gestor é outra:
-- de quem é o lead, tenha ele vendido ou não. Dois recortes obrigariam a abrir
-- duas janelas e somar de cabeça, e nenhuma das duas responderia pelos leads
-- que ainda não viraram nada — que são a maioria.
--
-- ── O que é "o responsável" (e por que este COALESCE) ────────────────────
-- A tabela `leads` tem SEIS colunas de atribuição. A canônica é o par
-- `pre_sale_responsible_id` / `sale_responsible_id`, mantido em espelho com os
-- legados `sdr_id`/`closer_id`/`responsible_id` pelo trigger
-- `fn_sync_canonical_assignment` (20261125000003).
--
-- Este recorte agrupa por `COALESCE(sale_responsible_id, pre_sale_responsible_id,
-- responsible_id)`, que é EXATAMENTE o complemento da medida irmã
-- `leads_sem_responsavel` (20270812010000): ela conta o lead como órfão quando
-- as TRÊS são NULL. Com isso as duas medidas fecham por construção — o balde
-- "Sem responsável" deste recorte é, lead a lead, o total daquela medida.
--
-- 🚨 `leads.responsible_user_id` ficou DE FORA de propósito, e isso não é
-- detalhe: medido em prod em 2028-02-19, ela está preenchida em 6.585 dos
-- 97.205 leads vivos (6,8%), contra 48.485 (50%) do par canônico. Ela nasceu
-- para resolver instância de ESCRITA do WhatsApp (ver o COMMENT da coluna),
-- é alimentada só por um backfill antigo e pela RPC de distribuição regional, e
-- o trigger de espelhamento NÃO a mantém. Agrupar por ela mostraria 7% da
-- operação com cara de 100%.
--
-- ⚠ Fica registrado um defeito VIZINHO que esta migration NÃO conserta: o
-- filtro `member_id` desta mesma medida compara justamente com
-- `responsible_user_id`. Quem filtra a janela por um membro hoje recebe número
-- a menos. Conserto é fatia própria (muda número de janela existente); aqui
-- mexer nele faria uma entrega virar duas.
--
-- ── A trava por organização ──────────────────────────────────────────────
-- Pedido: só JR Tex agora, fácil de abrir depois. A trava NÃO é coluna em
-- `organizations` (o padrão de `composable_metrics_enabled`) porque o que se
-- libera aqui não é um produto, é um PAR (medida, recorte) — e o mesmo
-- mecanismo tem que servir ao próximo recorte sem outra coluna.
--
-- `metric_recorte_rollout` guarda só as EXCEÇÕES, e a leitura é:
--   • par SEM nenhuma linha  → liberado para TODAS as orgs;
--   • par COM linha(s)       → restrito às orgs listadas.
--
-- Abrir para mais uma org  = 1 INSERT.
-- Abrir para TODAS         = DELETE das linhas do par (sem DDL, sem deploy):
--
--     DELETE FROM public.metric_recorte_rollout
--      WHERE measure_id = 'leads_criados' AND recorte_id = 'responsavel';
--
-- A trava é conferida nos DOIS lados, porque esconder da lista não é impedir:
--   • `fn_metric_catalog(org)` deixa de listar o par → a barra lateral do
--     Estúdio não oferece a opção (é o próprio banco que decide o que aparece,
--     ver `filtrarPeloCatalogo` no front);
--   • `_metric_leaf_leads_criados` recusa o recorte com 22023 → painel salvo
--     levado para outra org, chamada direta de RPC ou MCP não devolvem número.
--
-- ── fn_metric_catalog ganhou parâmetro ───────────────────────────────────
-- Ela era `fn_metric_catalog()`, sem org, e o comentário de 20260723100000
-- prometia catálogo global. Deixou de ser verdade no momento em que um par
-- depende da org. Vira `fn_metric_catalog(p_org_id uuid DEFAULT NULL)`:
--   • DROP + CREATE porque criar a versão com default ao lado da sem argumento
--     deixaria a chamada sem argumento AMBÍGUA (PGRST203) — as duas casariam;
--   • com o DEFAULT, front antigo em cache (chamando sem argumento) continua
--     respondendo durante a janela de deploy, e p_org_id NULL FALHA PARA
--     FECHADO: nenhum par restrito é listado.
--
-- ROLLBACK pareado: supabase/migrations/rollback/20280219000000_metric_leads_por_responsavel.sql

-- ===========================================================================
-- 1. Vocabulário: o recorte novo
-- ===========================================================================
INSERT INTO public.metric_catalog_recortes (id, label, sort) VALUES
  ('responsavel', 'Por responsável', 45)
ON CONFLICT (id) DO UPDATE SET label = EXCLUDED.label, sort = EXCLUDED.sort;

INSERT INTO public.metric_catalog_measure_recortes (measure_id, recorte_id) VALUES
  ('leads_criados', 'responsavel')
ON CONFLICT (measure_id, recorte_id) DO NOTHING;

-- ===========================================================================
-- 2. A trava: só as exceções moram aqui
-- ===========================================================================
CREATE TABLE IF NOT EXISTS public.metric_recorte_rollout (
  measure_id      text NOT NULL REFERENCES public.metric_catalog_measures(id)  ON DELETE CASCADE,
  recorte_id      text NOT NULL REFERENCES public.metric_catalog_recortes(id)  ON DELETE CASCADE,
  organization_id uuid NOT NULL REFERENCES public.organizations(id)           ON DELETE CASCADE,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (measure_id, recorte_id, organization_id)
);

COMMENT ON TABLE public.metric_recorte_rollout IS
  'Rollout por organização de um PAR (medida, recorte) do catálogo de métricas. '
  'Guarda só EXCEÇÕES: par ausente desta tabela = liberado para todas as orgs; '
  'par presente = restrito às orgs listadas. Abrir para todas = DELETE das '
  'linhas do par (sem DDL). Lida só via fn_metric_recorte_liberado().';

-- Mesma disciplina das tabelas de catálogo: deny-all de escrita. A diferença é
-- que AQUI tem organization_id, então nem o SELECT é liberado a authenticated —
-- quem lê é a função DEFINER, e ela devolve um booleano, não a lista de orgs.
ALTER TABLE public.metric_recorte_rollout ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.metric_recorte_rollout FROM PUBLIC, anon, authenticated;
GRANT  SELECT, INSERT, UPDATE, DELETE ON TABLE public.metric_recorte_rollout TO service_role;

CREATE OR REPLACE FUNCTION public.fn_metric_recorte_liberado(
  p_org_id uuid, p_measure_id text, p_recorte_id text
) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = 'public'
AS $$
  -- Ponto ÚNICO de checagem da trava (o papel que fn_composable_metrics_enabled
  -- faz para o rollout do Estúdio). Org nula ou inexistente devolve false
  -- quando o par é restrito: falha para fechado.
  SELECT NOT EXISTS (
           SELECT 1 FROM public.metric_recorte_rollout r
            WHERE r.measure_id = p_measure_id AND r.recorte_id = p_recorte_id
         )
      OR EXISTS (
           SELECT 1 FROM public.metric_recorte_rollout r
            WHERE r.measure_id = p_measure_id AND r.recorte_id = p_recorte_id
              AND r.organization_id = p_org_id
         );
$$;

COMMENT ON FUNCTION public.fn_metric_recorte_liberado(uuid, text, text) IS
  'Esta org pode usar este (medida, recorte)? Par sem linha em '
  'metric_recorte_rollout = liberado para todas; com linha = só as listadas. '
  'SECURITY DEFINER para responder de dentro de fn_metric_catalog (INVOKER) '
  'sem abrir SELECT da tabela para authenticated.';

REVOKE EXECUTE ON FUNCTION public.fn_metric_recorte_liberado(uuid, text, text) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.fn_metric_recorte_liberado(uuid, text, text) TO authenticated, service_role;

-- ===========================================================================
-- 3. v1: só JR Tex
-- ===========================================================================
INSERT INTO public.metric_recorte_rollout (measure_id, recorte_id, organization_id)
SELECT 'leads_criados', 'responsavel', o.id
  FROM public.organizations o
 WHERE o.slug = 'jrtex'
ON CONFLICT (measure_id, recorte_id, organization_id) DO NOTHING;

-- Por slug, não por uuid cravado: a mesma migration roda em efêmera/staging,
-- onde o id é outro. Org ausente = zero linhas = par RESTRITO sem ninguém
-- liberado, que é o estado seguro (ninguém vê a opção).

-- ===========================================================================
-- 4. O recorte no motor
-- ===========================================================================
-- Corpo idêntico ao vigente (20270821135000), com um ramo a mais ANTES do
-- ELSE. O ramo precisa ser explícito: o ELSE atende `origem|tempo` por um CASE
-- sem default, e um recorte desconhecido caindo lá produziria série de chaves
-- nulas em vez de erro.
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
      SELECT COALESCE(l.sale_responsible_id, l.pre_sale_responsible_id, l.responsible_id) AS dono,
             COUNT(*) AS val
      FROM public.leads l
      WHERE l.organization_id = p_org_id AND public._metric_lead_na_coorte(l.deleted_at, l.is_shadow, l.id, p_org_id)
        AND COALESCE(l.metrics_period_at, l.created_at) <@ p_bounds
        AND ((p_filters->>'member_id')  IS NULL OR l.responsible_user_id = (p_filters->>'member_id')::uuid)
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

-- Sem índice novo, de propósito: o ramo usa o MESMO acesso dos outros
-- (organization_id + janela sobre COALESCE(metrics_period_at, created_at),
-- vivos), já servido por `idx_leads_org_metric_period` (20260723100400). O que
-- o recorte acrescenta é um GROUP BY sobre colunas das linhas que já vieram —
-- índice a mais aqui seria custo de escrita sem leitura que o use.

-- ===========================================================================
-- 5. O catálogo passa a saber de quem está perguntando
-- ===========================================================================
DROP FUNCTION IF EXISTS public.fn_metric_catalog();

CREATE OR REPLACE FUNCTION public.fn_metric_catalog(p_org_id uuid DEFAULT NULL)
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
          WHERE mr.measure_id = m.id
            -- Único ponto novo: par restrito some para quem não foi liberado.
            AND public.fn_metric_recorte_liberado(p_org_id, mr.measure_id, mr.recorte_id)),
          '[]'::jsonb),
        'compatible_formats', COALESCE((
          SELECT jsonb_agg(mf.format_id ORDER BY f.sort)
          FROM public.metric_catalog_measure_formats mf
          JOIN public.metric_catalog_formats f ON f.id = mf.format_id
          WHERE mf.measure_id = m.id), '[]'::jsonb)
      ) ORDER BY m.sort)
      FROM public.metric_catalog_measures m), '[]'::jsonb),
    -- A lista de recortes segue GLOBAL de propósito: ela é dicionário de
    -- rótulo (id → label), não concessão. Quem concede é compatible_recortes.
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
    -- Renderers: o Composer usa is_legacy para NÃO oferecer célula reservada
    -- como composível.
    'renderers', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', rd.id, 'label', rd.label, 'description', rd.description, 'is_legacy', rd.is_legacy
      ) ORDER BY rd.sort)
      FROM public.metric_catalog_renderers rd), '[]'::jsonb)
  );
$$;

COMMENT ON FUNCTION public.fn_metric_catalog(uuid) IS
  'Catálogo do motor de métricas servido para a UI de composição. Deixou de ser '
  'global em 20280219000000: compatible_recortes passa pela trava por org de '
  'metric_recorte_rollout. p_org_id NULL (chamador antigo, em cache durante o '
  'deploy) esconde todo par restrito — falha para fechado.';

REVOKE EXECUTE ON FUNCTION public.fn_metric_catalog(uuid) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.fn_metric_catalog(uuid) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
