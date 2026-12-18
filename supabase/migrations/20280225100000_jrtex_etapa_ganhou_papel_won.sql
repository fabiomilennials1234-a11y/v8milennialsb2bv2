-- 20280225100000_jrtex_etapa_ganhou_papel_won.sql
--
-- "Funil de Vendas - JRtex": a etapa Ganhou estava com `stage_role = 'open'`.
-- O front só pede o valor da venda quando o destino tem `stage_role = 'won'`
-- (`isWonStageKey`, sale-value-guard.ts) e o banco só registra venda em etapa
-- `won` (`fn_capture_sale_event` → `metric_stage_role`). Com `open`, o card
-- entrava em Ganhou sem o modal "Valor da venda", e a flag
-- `requires_sale_value = true` da etapa não tinha efeito.
--
-- Escopo: UMA etapa, por id, com a trava do estado esperado. Não há dado a
-- reescrever: os 4 cards hoje em Ganhou ficam como estão (sem valor, sem
-- `sale_events` neste funil) — mudar o papel não dispara evento de etapa.
--
-- Efeitos colaterais conhecidos (triggers de pipeline_stages, medidos 18/12):
--   relacao_after_stage      recalcula `relacao_negocios` dos leads do funil (4
--                            cards). `relacao_negocios` lê `stage_role` da etapa
--                            do card: o lead 0130a0ba… passa de 'lead' para
--                            'cliente' (os outros 3 já são 'cliente' por
--                            sale_events de outro funil)
--   queue_followup_reclassify enfileira a org para reclassificar follow-up
--   trg_pipeline_stages_won_lost_guard  exige admin/master/postgres para `won`
--                                       (migration roda como postgres: passa)

DO $$
DECLARE
  v_linhas integer;
BEGIN
  UPDATE public.pipeline_stages
     SET stage_role = 'won'
   WHERE id = '39054a3a-a2cd-4dfa-a8e3-b0580a745193'
     AND organization_id = '30bb5c27-88f4-4f91-9493-835405ae2e11'
     AND pipeline_id = '29a9ade8-0273-4893-8ef4-5d290e98f419'
     AND stage_key = 'ganhou'
     AND stage_role = 'open';
  GET DIAGNOSTICS v_linhas = ROW_COUNT;

  -- 0 linhas = ambiente sem esta org (DB fresco/preview) ou já corrigido: segue.
  RAISE NOTICE 'jrtex ganhou -> won: % linha(s)', v_linhas;
END $$;
