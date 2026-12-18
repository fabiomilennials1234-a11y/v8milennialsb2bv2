-- 20280225110000_informar_valor_da_venda_da_entrada.sql
--
-- Valor da venda editável DEPOIS do ganho, também para o card que ganhou SEM
-- negócio (`pipeline_entries.deal_id` NULL).
--
-- ── O buraco ──────────────────────────────────────────────────────────────
-- A tela só oferece "Corrigir data e valor da venda" / "Ajustar pedido ganho"
-- quando há `deal_id`, e `corrigir_venda_ganha` / `ajustar_pedido_ganho` exigem
-- UMA venda ativa com `sale_events.deal_id = <negócio>`. Card que entrou numa
-- etapa `won` pelo kanban, sem negócio, grava a venda "órfã"
-- (`deal_id IS NULL`, `fn_capture_sale_event`) e, sem valor, fica sem caminho:
-- `onEditarValor` só existe com o negócio ABERTO. Medido em produção (18/12):
-- 6 dos 7 cards em "Vendido" do charger-JRtex e os 4 de "Ganhou" do funil
-- JRtex, todos sem `deal_id` e sem valor.
--
-- ── O que esta RPC faz ────────────────────────────────────────────────────
-- Uma transação, um caminho só, o mesmo de "reabrir e ganhar de novo" mas sem
-- o card sair da etapa e sem perder a data da venda:
--   1. materializa o negócio (`garantir_negocio_da_entrada`) quando falta;
--   2. se há venda órfã ativa do lead neste funil, ESTORNA (evento novo —
--      `sale_events` é append-only, ADR-0017) ligando o estorno ao negócio;
--   3. grava o valor em `deals.value` e no metadata do card e marca o negócio
--      `won` — o trigger `fn_deal_outcome_para_caderno` escreve a venda nova,
--      JÁ com `deal_id` e valor, e é dela que as próximas correções partem;
--   4. a data: a venda órfã (ou `p_date`) volta a valer via
--      `corrigir_venda_ganha`, que já sabe reescrever `sold_at` e o pedido da
--      carteira. Sem `p_date`, vale o dia da venda órfã; sem órfã, hoje.
--
-- ── Por que não reaproveitar `adjusts_sale_id` na venda órfã ───────────────
-- `fn_sale_events_force_sold_at` só deixa o ajuste trocar o `deal_id` de um
-- `sale_lost` órfão. Para `sale` o negócio TEM de ser o mesmo: por isso o
-- estorno é comum (como no desfazer/ganhar de novo) e a data é recuperada
-- depois.
--
-- ── O que NÃO faz ─────────────────────────────────────────────────────────
-- Entrada com negócio já ganho (use `corrigir_venda_ganha`), entrada fora de
-- etapa `won`, e vínculo com ERP (Toth/Tiny/Omie): erro, nunca escrita parcial.
-- Quem pode: admin/member da org (ou master) que enxerga o lead — a mesma
-- régua de `corrigir_venda_ganha`.

CREATE OR REPLACE FUNCTION public.informar_valor_da_venda_da_entrada(
  p_entry_id uuid,
  p_value numeric,
  p_date date,
  p_reason text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_entry public.pipeline_entries%ROWTYPE;
  v_deal public.deals%ROWTYPE;
  v_deal_id uuid;
  v_old public.sale_events%ROWTYPE;
  v_has_old boolean := false;
  v_new_id uuid;
  v_new_sold_at timestamptz;
  v_timezone text;
  v_today date;
  v_date date;
  v_updated_at timestamptz;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'access_denied' USING ERRCODE = '42501'; END IF;

  -- Mesma trava de funil da JR Tex que `definir_desfecho_da_entrada` carrega.
  IF private.jrtex_pipeline_scoped() THEN
    IF NOT EXISTS (SELECT 1 FROM public.pipeline_entries WHERE id = p_entry_id
        AND pipeline_id = ANY(private.jrtex_visible_pipeline_ids())) THEN
      RAISE EXCEPTION 'access_denied' USING ERRCODE = '42501';
    END IF;
  END IF;

  SELECT * INTO v_entry FROM public.pipeline_entries WHERE id = p_entry_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'entry_not_found' USING ERRCODE = 'P0002'; END IF;

  PERFORM public.assert_org_member(v_entry.organization_id);
  IF NOT COALESCE(public.is_master_user(), false) AND NOT EXISTS (
    SELECT 1 FROM public.team_members m WHERE m.user_id = auth.uid()
      AND m.organization_id = v_entry.organization_id AND m.is_active AND m.role IN ('admin', 'member')
  ) THEN RAISE EXCEPTION 'access_denied' USING ERRCODE = '42501'; END IF;
  IF NOT COALESCE(public.can_link_or_read_lead(v_entry.lead_id, v_entry.organization_id), false) THEN
    RAISE EXCEPTION 'access_denied' USING ERRCODE = '42501';
  END IF;

  IF p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 1 AND 1000 THEN
    RAISE EXCEPTION 'correction_reason_required' USING ERRCODE = '22023';
  END IF;
  IF p_value IS NULL OR NOT (p_value > 0 AND p_value <= 9999999999.99) OR round(p_value, 2) <> p_value THEN
    RAISE EXCEPTION 'invalid_sale_value' USING ERRCODE = '22023';
  END IF;

  SELECT COALESCE(NULLIF(timezone, ''), 'America/Sao_Paulo') INTO v_timezone
    FROM public.organizations WHERE id = v_entry.organization_id;
  v_today := (now() AT TIME ZONE v_timezone)::date;
  IF p_date IS NOT NULL AND p_date > v_today THEN
    RAISE EXCEPTION 'invalid_sale_date' USING ERRCODE = '22023';
  END IF;

  -- Só etapa de ganho: fora dela não há venda a corrigir (a trava de valor da
  -- própria etapa cuida da ENTRADA).
  IF public.metric_stage_role(v_entry.organization_id, v_entry.pipeline_id, v_entry.stage_key)
       IS DISTINCT FROM 'won' THEN
    RAISE EXCEPTION 'entry_not_won' USING ERRCODE = '22023';
  END IF;

  -- Pedido do ERP manda no valor: nunca sobrescrever.
  IF NULLIF(v_entry.metadata->>'tiny_order_id', '') IS NOT NULL
     OR v_entry.metadata->>'external_source' IN ('toth', 'tiny', 'omie') THEN
    RAISE EXCEPTION 'order_erp_linked' USING ERRCODE = '42501';
  END IF;

  IF v_entry.deal_id IS NOT NULL THEN
    SELECT * INTO v_deal FROM public.deals
     WHERE id = v_entry.deal_id AND deleted_at IS NULL FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'sale_not_found' USING ERRCODE = 'P0002'; END IF;
    -- Negócio já ganho tem caminho próprio (e a venda já tem `deal_id`).
    IF v_deal.outcome = 'won' THEN
      RAISE EXCEPTION 'sale_already_linked' USING ERRCODE = '22023';
    END IF;
    v_deal_id := v_deal.id;
  ELSE
    v_deal_id := public.garantir_negocio_da_entrada(p_entry_id);
  END IF;

  -- Venda órfã (sem negócio) mais próxima do momento em que o card chegou na
  -- etapa. Lead com dois cards no mesmo funil (dois "Vendido") tem duas: cada
  -- chamada leva a sua e a outra continua disponível para o outro card.
  SELECT s.* INTO v_old FROM public.sale_events s
   WHERE s.organization_id = v_entry.organization_id
     AND s.lead_id = v_entry.lead_id
     AND s.pipeline_id IS NOT DISTINCT FROM v_entry.pipeline_id
     AND s.event_type = 'sale'
     AND s.deal_id IS NULL
     AND NOT EXISTS (SELECT 1 FROM public.sale_events r
                      WHERE r.event_type = 'sale_reversed' AND r.reversed_event_id = s.id)
   ORDER BY abs(extract(epoch FROM s.sold_at - COALESCE(v_entry.stage_changed_at, v_entry.updated_at))),
            s.created_at DESC
   LIMIT 1
   FOR UPDATE;
  v_has_old := FOUND;

  IF v_has_old THEN
    -- Estorno comum (não `adjusts_sale_id`: ver o cabeçalho), ligado ao negócio.
    INSERT INTO public.sale_events
      (organization_id, lead_id, pipeline_id, stage_key, stage_event_id, event_type,
       reversed_event_id, sold_at, sale_value, currency, revenue_stream,
       sale_responsible_id, pre_sale_responsible_id, actor, source, deal_id, producer)
    VALUES
      (v_old.organization_id, v_old.lead_id, v_old.pipeline_id, v_old.stage_key, NULL, 'sale_reversed',
       v_old.id, now(), v_old.sale_value, v_old.currency, v_old.revenue_stream,
       v_old.sale_responsible_id, v_old.pre_sale_responsible_id, auth.uid(), 'ui', v_deal_id, 'funnel');
  END IF;

  -- Valor ANTES do desfecho: `fn_exige_valor_no_negocio` é BEFORE UPDATE OF
  -- outcome e olha `value`. O metadata acompanha para o board e para a trava de
  -- valor da etapa (`fn_exige_valor_na_venda`) enxergarem o mesmo número.
  UPDATE public.pipeline_entries
     SET metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('sale_value', p_value)
   WHERE id = p_entry_id;
  UPDATE public.deals SET value = p_value WHERE id = v_deal_id;
  UPDATE public.deals
     SET outcome = 'won', outcome_source = 'ui', outcome_at = now()
   WHERE id = v_deal_id;

  SELECT s.id, s.sold_at INTO v_new_id, v_new_sold_at FROM public.sale_events s
   WHERE s.deal_id = v_deal_id AND s.organization_id = v_entry.organization_id
     AND s.event_type = 'sale'
     AND NOT EXISTS (SELECT 1 FROM public.sale_events r
                      WHERE r.event_type = 'sale_reversed' AND r.reversed_event_id = s.id)
   ORDER BY s.created_at DESC LIMIT 1;
  IF v_new_id IS NULL THEN RAISE EXCEPTION 'sale_link_ambiguous' USING ERRCODE = '22023'; END IF;

  IF v_has_old THEN
    INSERT INTO public.deal_sale_corrections
      (organization_id, deal_id, original_sale_id, replacement_sale_id, actor_id, reason,
       before_value, after_value, before_sold_at, after_sold_at)
    VALUES
      (v_entry.organization_id, v_deal_id, v_old.id, v_new_id, auth.uid(), btrim(p_reason),
       COALESCE(v_old.sale_value, 0), p_value, v_old.sold_at, v_new_sold_at);
  END IF;

  -- A data: a informada; senão a da venda órfã; senão hoje.
  v_date := COALESCE(p_date,
                     CASE WHEN v_has_old THEN (v_old.sold_at AT TIME ZONE v_timezone)::date END,
                     v_today);
  IF v_date <> (v_new_sold_at AT TIME ZONE v_timezone)::date THEN
    SELECT updated_at INTO v_updated_at FROM public.deals WHERE id = v_deal_id;
    PERFORM public.corrigir_venda_ganha(v_deal_id, v_updated_at, p_value, v_date, p_reason);
  END IF;

  RETURN jsonb_build_object('deal_id', v_deal_id, 'value', p_value, 'date', v_date,
                            'linked_sale_id', CASE WHEN v_has_old THEN v_old.id END, 'changed', true);
END;
$function$;

-- Nada de anon/PUBLIC: a função escreve na receita.
REVOKE ALL ON FUNCTION public.informar_valor_da_venda_da_entrada(uuid, numeric, date, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.informar_valor_da_venda_da_entrada(uuid, numeric, date, text) TO authenticated, service_role;

COMMENT ON FUNCTION public.informar_valor_da_venda_da_entrada(uuid, numeric, date, text) IS
  'Informa/corrige o valor (e a data) da venda de um card em etapa won, inclusive sem negócio. Estorna a venda órfã e regrava com deal_id; append-only.';

NOTIFY pgrst, 'reload schema';
