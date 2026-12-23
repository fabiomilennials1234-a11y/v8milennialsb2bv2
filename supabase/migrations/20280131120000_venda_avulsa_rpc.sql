-- 20280131120000_venda_avulsa_rpc.sql
--
-- Venda avulsa (venda ganha SEM lead, lançada à mão num funil) passa a ser
-- gravada e lida só por RPC, com a permissão conferida no banco.
--
-- ── Por quê ──────────────────────────────────────────────────────────────
-- O #2569 gravava direto em `deals` pelo PostgREST (upsert) e lia com
-- `.from('deals')`. A permissão (`pipeline.move_cards`) e o escopo do vendedor
-- (`pipeline.view_all`) eram conferidos só na tela. A RLS de `deals` checa só a
-- org, então qualquer membro dela podia:
--   • gravar venda avulsa sem ter `pipeline.move_cards`;
--   • lançar a venda no nome de OUTRO vendedor (owner_id livre);
--   • ler as vendas avulsas de todo mundo — a restritiva
--     `strict_owner_related_select` passa sempre que `source_lead_id` é nulo.
-- O gate do recurso também era um par de UUIDs fixos no front.
--
-- ── O que muda ───────────────────────────────────────────────────────────
-- 1. Gate no banco, em dois níveis:
--      organizations.feature_flags -> 'venda_avulsa' = true    liga em TODOS os funis da org
--      pipelines.config            -> 'venda_avulsa' = false   desliga um funil específico
--    Todos os funis por padrão é o comportamento do #2591; o `false` por funil
--    é a exceção. `private.venda_avulsa_org_do_funil` confere os dois e
--    devolve a org do funil.
-- 2. `registrar_venda_avulsa`: exige `pipeline.move_cards`. Quem tem
--    `pipeline.view_all` escolhe o vendedor (ou nenhum); os demais lançam
--    sempre em nome próprio. Valor, data e nome validados aqui, não só na tela.
--    O id do formulário é o PK do negócio: reenvio devolve a mesma venda.
-- 3. `listar_vendas_avulsas`: vendas do mês (no fuso da org) com total e
--    quantidade calculados no banco. Sem `pipeline.view_all`, só as próprias.
--
-- Este arquivo é o EXPAND: não muda nada do que existe, e o front de antes
-- segue funcionando. A trava que tira o acesso direto a venda avulsa em `deals`
-- é o CONTRACT, 20280131120100_venda_avulsa_so_pela_rpc.sql, aplicada DEPOIS
-- que o front novo estiver no ar.
--
-- Ordem: esta migration → ligar a flag da org → merge do front → conferir o
-- bundle → 20280131120100.
--
-- O formato da linha é o mesmo do #2569 (outcome 'won', source 'human',
-- outcome_source 'ui', metadata {venda_avulsa, pipeline_id}): as 9 linhas já
-- gravadas continuam aparecendo. Nada vai para `pipeline_entries` nem para
-- `sale_events` — venda avulsa segue fora do caderno e das métricas oficiais.
-- `closed_at` passa a ser meio-dia no fuso da org (o #2569 usava meia-noite),
-- como em `corrigir_venda_ganha`: a venda não muda de dia em fuso vizinho.
--
-- Rollback: supabase/migrations/rollback/20280131120000_venda_avulsa_rpc.sql

BEGIN;

-- ── Gate: org com o recurso + funil não desligado ──────────────────────────
-- Funil inexistente e funil de outra org dão o mesmo `access_denied`: a resposta
-- não revela se o uuid existe.
CREATE OR REPLACE FUNCTION private.venda_avulsa_org_do_funil(p_pipeline_id uuid)
RETURNS uuid
LANGUAGE plpgsql
STABLE
SET search_path TO ''
AS $function$
DECLARE
  v_org       uuid;
  v_desligado boolean;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'access_denied' USING ERRCODE = '42501';
  END IF;

  SELECT p.organization_id, COALESCE(p.config -> 'venda_avulsa' = 'false'::jsonb, false)
    INTO v_org, v_desligado
    FROM public.pipelines p
   WHERE p.id = p_pipeline_id;

  -- Mesma regra de `assert_org_member` (membro de org não bloqueada, ou
  -- master), escrita aqui para todo acesso negado sair com o mesmo 42501.
  IF v_org IS NULL OR NOT (
       COALESCE(public.is_master_user(), false)
       OR EXISTS (SELECT 1 FROM public.get_my_organization_ids() AS t(org_id) WHERE t.org_id = v_org)
     ) THEN
    RAISE EXCEPTION 'access_denied' USING ERRCODE = '42501';
  END IF;

  IF v_desligado OR NOT COALESCE((
       SELECT o.feature_flags -> 'venda_avulsa' = 'true'::jsonb
         FROM public.organizations o
        WHERE o.id = v_org), false) THEN
    RAISE EXCEPTION 'feature_disabled' USING ERRCODE = '42501';
  END IF;

  RETURN v_org;
END;
$function$;

REVOKE ALL ON FUNCTION private.venda_avulsa_org_do_funil(uuid) FROM PUBLIC, anon, authenticated;

-- ── Registrar ───────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.registrar_venda_avulsa(
  p_pipeline_id uuid,
  p_request_id  uuid,
  p_title       text,
  p_value       numeric,
  p_sold_on     date,
  p_owner_id    uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_org       uuid;
  v_tz        text;
  v_title     text := btrim(COALESCE(p_title, ''));
  v_me        uuid;
  v_owner     uuid;
  v_sold_at   timestamptz;
  v_deal      public.deals%ROWTYPE;
  v_replay    boolean := false;
BEGIN
  v_org := private.venda_avulsa_org_do_funil(p_pipeline_id);

  IF NOT public.has_feature_permission('pipeline.move_cards', v_org) THEN
    RAISE EXCEPTION 'access_denied' USING ERRCODE = '42501';
  END IF;

  IF p_request_id IS NULL THEN
    RAISE EXCEPTION 'invalid_request' USING ERRCODE = '22023';
  END IF;
  IF length(v_title) NOT BETWEEN 1 AND 160 THEN
    RAISE EXCEPTION 'invalid_sale_title' USING ERRCODE = '22023';
  END IF;
  IF p_value IS NULL OR NOT (p_value > 0 AND p_value <= 9999999999.99) OR round(p_value, 2) <> p_value THEN
    RAISE EXCEPTION 'invalid_sale_value' USING ERRCODE = '22023';
  END IF;

  SELECT COALESCE(NULLIF(o.timezone, ''), 'America/Sao_Paulo') INTO v_tz
    FROM public.organizations o WHERE o.id = v_org;
  IF p_sold_on IS NULL OR p_sold_on > (now() AT TIME ZONE v_tz)::date THEN
    RAISE EXCEPTION 'invalid_sale_date' USING ERRCODE = '22023';
  END IF;

  SELECT tm.id INTO v_me
    FROM public.team_members tm
   WHERE tm.user_id = auth.uid() AND tm.organization_id = v_org AND tm.is_active
   LIMIT 1;

  -- Quem vê o time inteiro escolhe o vendedor (nulo = sem vendedor). Quem não
  -- vê lança só em nome próprio: o vendedor é ele, e pedir outro é recusado
  -- em vez de corrigido em silêncio.
  IF public.has_feature_permission('pipeline.view_all', v_org) THEN
    v_owner := p_owner_id;
    IF v_owner IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.team_members tm
       WHERE tm.id = v_owner AND tm.organization_id = v_org AND tm.is_active
    ) THEN
      RAISE EXCEPTION 'invalid_seller' USING ERRCODE = '22023';
    END IF;
  ELSE
    IF v_me IS NULL OR (p_owner_id IS NOT NULL AND p_owner_id <> v_me) THEN
      RAISE EXCEPTION 'invalid_seller' USING ERRCODE = '42501';
    END IF;
    v_owner := v_me;
  END IF;

  v_sold_at := (p_sold_on + time '12:00') AT TIME ZONE v_tz;

  INSERT INTO public.deals (
    id, organization_id, title, value, currency, source_lead_id, owner_id,
    created_by, source, won, outcome, closed_at, outcome_at, outcome_source, metadata
  ) VALUES (
    p_request_id, v_org, v_title, p_value, 'BRL', NULL, v_owner,
    auth.uid(), 'human', true, 'won', v_sold_at, v_sold_at, 'ui',
    jsonb_build_object('venda_avulsa', true, 'pipeline_id', p_pipeline_id)
  )
  ON CONFLICT (id) DO NOTHING
  RETURNING * INTO v_deal;

  -- Reenvio do mesmo formulário (resposta perdida): devolve a venda gravada na
  -- primeira vez. Um id que pertence a outra coisa não é reenvio.
  IF v_deal.id IS NULL THEN
    SELECT * INTO v_deal FROM public.deals d WHERE d.id = p_request_id;
    IF v_deal.organization_id IS DISTINCT FROM v_org
       OR v_deal.created_by IS DISTINCT FROM auth.uid()
       OR (v_deal.metadata ->> 'venda_avulsa') IS DISTINCT FROM 'true'
       OR (v_deal.metadata ->> 'pipeline_id') IS DISTINCT FROM p_pipeline_id::text THEN
      RAISE EXCEPTION 'request_conflict' USING ERRCODE = 'PT409';
    END IF;
    v_replay := true;
  END IF;

  RETURN jsonb_build_object(
    'id', v_deal.id,
    'title', v_deal.title,
    'value', v_deal.value,
    'closed_at', v_deal.closed_at,
    'owner_id', v_deal.owner_id,
    'replay', v_replay
  );
END;
$function$;

COMMENT ON FUNCTION public.registrar_venda_avulsa(uuid, uuid, text, numeric, date, uuid) IS
  'Venda ganha sem lead num funil de org com venda avulsa ligada (config.venda_avulsa = false desliga o funil). Exige pipeline.move_cards; sem pipeline.view_all o vendedor é sempre quem lança. p_request_id é o id do negócio (reenvio devolve a mesma venda).';

REVOKE ALL ON FUNCTION public.registrar_venda_avulsa(uuid, uuid, text, numeric, date, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.registrar_venda_avulsa(uuid, uuid, text, numeric, date, uuid) TO authenticated, service_role;

-- ── Listar ──────────────────────────────────────────────────────────────────
-- Devolve jsonb, não SETOF: o max-rows do PostgREST não corta a lista, e o
-- total sai do banco em vez de ser somado sobre o que a tela recebeu.
CREATE OR REPLACE FUNCTION public.listar_vendas_avulsas(
  p_pipeline_id  uuid,
  p_mes          date,
  p_owner_id     uuid DEFAULT NULL,
  p_sem_vendedor boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_org       uuid;
  v_tz        text;
  v_view_all  boolean;
  v_me        uuid;
  v_ini       timestamptz;
  v_fim       timestamptz;
  v_result    jsonb;
BEGIN
  v_org := private.venda_avulsa_org_do_funil(p_pipeline_id);

  IF p_mes IS NULL THEN
    RAISE EXCEPTION 'invalid_month' USING ERRCODE = '22023';
  END IF;

  SELECT COALESCE(NULLIF(o.timezone, ''), 'America/Sao_Paulo') INTO v_tz
    FROM public.organizations o WHERE o.id = v_org;
  -- `::timestamp` antes do date_trunc: sem ele o date vira timestamptz no fuso
  -- da SESSÃO, e o início do mês dependeria de quem chama.
  v_ini := date_trunc('month', p_mes::timestamp) AT TIME ZONE v_tz;
  v_fim := (date_trunc('month', p_mes::timestamp) + interval '1 month') AT TIME ZONE v_tz;

  v_view_all := public.has_feature_permission('pipeline.view_all', v_org);
  IF NOT v_view_all THEN
    SELECT tm.id INTO v_me
      FROM public.team_members tm
     WHERE tm.user_id = auth.uid() AND tm.organization_id = v_org AND tm.is_active
     LIMIT 1;
    IF v_me IS NULL THEN
      RETURN jsonb_build_object('total', 0, 'quantidade', 0, 'vendas', '[]'::jsonb);
    END IF;
  END IF;

  SELECT jsonb_build_object(
           'total', COALESCE(sum(d.value), 0),
           'quantidade', count(*),
           'vendas', COALESCE(jsonb_agg(jsonb_build_object(
               'id', d.id, 'title', d.title, 'value', d.value,
               'closed_at', d.closed_at, 'owner_id', d.owner_id)
             ORDER BY d.closed_at DESC, d.id DESC), '[]'::jsonb))
    INTO v_result
    FROM public.deals d
   WHERE d.organization_id = v_org
     AND d.deleted_at IS NULL
     AND d.source_lead_id IS NULL
     AND d.outcome = 'won'
     AND d.metadata ->> 'venda_avulsa' = 'true'
     AND d.metadata ->> 'pipeline_id' = p_pipeline_id::text
     AND d.closed_at >= v_ini AND d.closed_at < v_fim
     AND CASE
           WHEN NOT v_view_all THEN d.owner_id = v_me
           WHEN COALESCE(p_sem_vendedor, false) THEN d.owner_id IS NULL
           WHEN p_owner_id IS NOT NULL THEN d.owner_id = p_owner_id
           ELSE true
         END;

  RETURN v_result;
END;
$function$;

COMMENT ON FUNCTION public.listar_vendas_avulsas(uuid, date, uuid, boolean) IS
  'Vendas avulsas do mês de p_mes (fuso da org) num funil com o recurso ligado, com total e quantidade. Sem pipeline.view_all, só as do próprio vendedor.';

REVOKE ALL ON FUNCTION public.listar_vendas_avulsas(uuid, date, uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.listar_vendas_avulsas(uuid, date, uuid, boolean) TO authenticated, service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
