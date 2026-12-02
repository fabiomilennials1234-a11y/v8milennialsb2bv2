-- O closer preenchido no lead DEPOIS do lançamento retroativo chega às vendas.
--
-- registrar_vendas_historicas grava sale_events.sale_responsible_id copiando o
-- closer que o lead tem NO INSTANTE do lançamento. Lead sem closer naquele
-- momento -> evento nasce nulo -> o Estúdio de Métricas mostra a receita como
-- "Sem atribuição". Preencher o closer no lead logo depois não tinha efeito: o
-- caderno é append-only (ADR-0017) e nada refazia o evento.
--
-- Correção: quando leads.sale_responsible_id passa a ter valor, cada venda viva
-- do lead lançada pelo caminho retroativo (producer 'carteira', source
-- 'backfill') que ainda não tem closer é refeita por estorno + venda nova, na
-- mesma instrução — o padrão de corrigir_venda_historica.
--
-- Limites deliberados:
--  * só PREENCHE closer nulo. Closer já gravado é atribuição histórica e nunca
--    é reescrita por troca de dono do lead.
--  * só o caminho retroativo. Venda do funil (producer 'funnel') dispara
--    comissão e pedido de carteira no INSERT; refazê-la não é neutro e tem
--    semântica própria (closer no momento da mudança de etapa).
--  * não corrige o passado: o trigger só vê edições futuras. Os eventos que já
--    existem nulos se corrigem chamando fn_sale_events_preencher_closer por lead.
BEGIN;

CREATE FUNCTION public.fn_sale_events_preencher_closer(
  p_organization_id uuid, p_lead_id uuid, p_closer_id uuid
) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_old public.sale_events%ROWTYPE;
  v_reversal public.sale_events%ROWTYPE;
  v_replacement public.sale_events%ROWTYPE;
  v_count integer := 0;
BEGIN
  IF p_closer_id IS NULL THEN RETURN 0; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.team_members m
                  WHERE m.id = p_closer_id AND m.organization_id = p_organization_id) THEN
    RETURN 0;
  END IF;

  FOR v_old IN
    SELECT s.* FROM public.sale_events s
     WHERE s.organization_id = p_organization_id
       AND s.lead_id = p_lead_id
       AND s.event_type = 'sale'
       AND s.producer = 'carteira' AND s.source = 'backfill'
       AND s.sale_responsible_id IS NULL
       AND s.adjusts_sale_id IS NULL
       AND NOT EXISTS (SELECT 1 FROM public.sale_events r
                        WHERE r.event_type = 'sale_reversed' AND r.reversed_event_id = s.id)
     ORDER BY s.sold_at, s.id
     FOR UPDATE
  LOOP
    v_reversal := v_old;
    v_reversal.id := gen_random_uuid(); v_reversal.event_type := 'sale_reversed';
    v_reversal.reversed_event_id := v_old.id;
    -- sale_adjustment_kind exige deal_id em evento que ajusta outro.
    v_reversal.adjusts_sale_id := CASE WHEN v_old.deal_id IS NOT NULL THEN v_old.id END;
    v_reversal.origin_record_id := gen_random_uuid(); v_reversal.created_at := now();
    v_reversal.actor := auth.uid(); v_reversal.source := 'backfill'; v_reversal.stage_event_id := NULL;

    v_replacement := v_old;
    v_replacement.id := gen_random_uuid(); v_replacement.reversed_event_id := NULL;
    v_replacement.adjusts_sale_id := NULL; v_replacement.origin_record_id := gen_random_uuid();
    v_replacement.sale_responsible_id := p_closer_id; v_replacement.created_at := now();
    v_replacement.actor := auth.uid(); v_replacement.source := 'backfill';

    -- Estorno e venda nova na mesma instrução: o cliente nunca fica sem a venda.
    INSERT INTO public.sale_events SELECT * FROM unnest(ARRAY[v_reversal, v_replacement]);
    v_count := v_count + 1;
  END LOOP;
  RETURN v_count;
END;
$$;
REVOKE ALL ON FUNCTION public.fn_sale_events_preencher_closer(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.trg_leads_closer_para_vendas() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM public.fn_sale_events_preencher_closer(NEW.organization_id, NEW.id, NEW.sale_responsible_id);
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.trg_leads_closer_para_vendas() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER trg_leads_closer_para_vendas
  AFTER UPDATE OF sale_responsible_id ON public.leads
  FOR EACH ROW
  WHEN (NEW.sale_responsible_id IS NOT NULL
        AND OLD.sale_responsible_id IS DISTINCT FROM NEW.sale_responsible_id)
  EXECUTE FUNCTION public.trg_leads_closer_para_vendas();

COMMIT;
