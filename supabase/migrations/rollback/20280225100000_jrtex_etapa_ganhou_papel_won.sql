-- Rollback de 20280225100000_jrtex_etapa_ganhou_papel_won.sql
-- A etapa Ganhou do funil JRtex volta a `open`: o modal de valor deixa de abrir
-- e o banco deixa de registrar venda ao entrar nela. Vendas já registradas em
-- `sale_events` (append-only) NÃO são desfeitas por este script.
UPDATE public.pipeline_stages
   SET stage_role = 'open'
 WHERE id = '39054a3a-a2cd-4dfa-a8e3-b0580a745193'
   AND stage_role = 'won';
