-- supabase/tests/metric_filtro_de_vendedor_test.sql
--
-- Filtro de VENDEDOR do Estúdio de Métricas nas folhas que o ignoravam.
-- Migration: 20280219000500_metricas_de_estado_e_conversa_filtram_por_vendedor.sql
--
-- A ASSERÇÃO QUE ESTA SUÍTE EXISTE PARA FAZER
--
-- Com `member_id` no `p_filters`, o número é o do vendedor — e NÃO o da
-- organização. O defeito que a migration corrige não dava erro: o card seguia
-- mostrando a org inteira com o vendedor marcado. Por isso cada bloco afirma TRÊS
-- coisas: A isolado, B isolado, e que "sem filtro" continua sendo a soma (o
-- contrato antigo não mudou).
--
--   (SN) negocios_na_etapa / leads_na_etapa — dono = deal.owner_id, com a
--        atribuição da entrada quando não há negócio. Inclui o caso que decide
--        a regra: negócio de B com a entrada atribuída a A conta para B.
--   (NA) negocios_abertos
--   (DU) tempo_medio_etapa — o evento herda o dono da entrada
--   (TR) tempo_resposta_equipe — dono = responsável do lead
--   (SR) clientes_sem_resposta
--   (AU) disparos de automação
--   (CE) conversão entre etapas — numerador e denominador na MESMA população
--   (CA) curva ABC
--   (XX) vendedor sem nada = zero, não "organização inteira"
--
-- Roda inteiro em transação revertida — não muta o banco.

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap;

SELECT no_plan();

SET LOCAL role postgres;
SET LOCAL session_replication_role = replica;

-- ===========================================================================
-- Fixtures
-- ===========================================================================
INSERT INTO public.organizations (id, name, slug, timezone) VALUES
  ('42800000-0000-4000-8000-00000000000a', 'Org Vendedor', 'org-vendedor', 'America/Sao_Paulo')
ON CONFLICT (id) DO NOTHING;

-- Vendedores A e B (team_members.id). FK ignorada sob `replica`: o que importa
-- aqui é o id que as colunas de dono guardam.
INSERT INTO public.pipelines (id, organization_id, name, slug, type, is_active) VALUES
  ('42809191-0000-4000-8000-00000000000a', '42800000-0000-4000-8000-00000000000a', 'Funil P1', 'p1', 'custom', true),
  ('42809191-0000-4000-8000-00000000000b', '42800000-0000-4000-8000-00000000000a', 'Funil P2', 'p2', 'custom', true)
ON CONFLICT (id) DO NOTHING;

-- L1,L3,L4,L7 → A · L2,L5,L6,L8 → B
INSERT INTO public.leads (id, organization_id, name, origin, created_at, metrics_period_at, responsible_user_id) VALUES
  ('4280ead1-0000-4000-8000-000000000001', '42800000-0000-4000-8000-00000000000a', 'L1', 'meta_ads', '2027-08-01T12:00:00Z', '2027-08-01T12:00:00Z', '4280ea91-0000-4000-8000-00000000000a'),
  ('4280ead1-0000-4000-8000-000000000002', '42800000-0000-4000-8000-00000000000a', 'L2', 'meta_ads', '2027-08-01T12:00:00Z', '2027-08-01T12:00:00Z', '4280ea91-0000-4000-8000-00000000000b'),
  ('4280ead1-0000-4000-8000-000000000003', '42800000-0000-4000-8000-00000000000a', 'L3', 'meta_ads', '2027-08-01T12:00:00Z', '2027-08-01T12:00:00Z', '4280ea91-0000-4000-8000-00000000000a'),
  ('4280ead1-0000-4000-8000-000000000004', '42800000-0000-4000-8000-00000000000a', 'L4', 'meta_ads', '2026-01-01T12:00:00Z', '2026-01-01T12:00:00Z', '4280ea91-0000-4000-8000-00000000000a'),
  ('4280ead1-0000-4000-8000-000000000005', '42800000-0000-4000-8000-00000000000a', 'L5', 'meta_ads', '2026-01-01T12:00:00Z', '2026-01-01T12:00:00Z', '4280ea91-0000-4000-8000-00000000000b'),
  ('4280ead1-0000-4000-8000-000000000006', '42800000-0000-4000-8000-00000000000a', 'L6', 'meta_ads', '2026-01-01T12:00:00Z', '2026-01-01T12:00:00Z', '4280ea91-0000-4000-8000-00000000000b'),
  ('4280ead1-0000-4000-8000-000000000007', '42800000-0000-4000-8000-00000000000a', 'L7', 'meta_ads', '2027-08-01T12:00:00Z', '2027-08-01T12:00:00Z', '4280ea91-0000-4000-8000-00000000000a'),
  ('4280ead1-0000-4000-8000-000000000008', '42800000-0000-4000-8000-00000000000a', 'L8', 'meta_ads', '2027-08-01T12:00:00Z', '2027-08-01T12:00:00Z', '4280ea91-0000-4000-8000-00000000000b')
ON CONFLICT (id) DO NOTHING;

-- O vendedor é quem ocupa QUALQUER dos três papéis do lead (OR por papel, sem
-- cadeia de fallback — ADR-0017/R5), e NÃO `responsible_user_id` — que cobre ~7% dos leads em prod. Cada lead guarda o
-- vendedor numa coluna diferente, para provar os três papéis:
UPDATE public.leads SET sale_responsible_id = responsible_user_id, responsible_user_id = NULL
 WHERE id IN ('4280ead1-0000-4000-8000-000000000001','4280ead1-0000-4000-8000-000000000002','4280ead1-0000-4000-8000-000000000003',
              '4280ead1-0000-4000-8000-000000000004','4280ead1-0000-4000-8000-000000000007','4280ead1-0000-4000-8000-000000000008');
UPDATE public.leads SET pre_sale_responsible_id = responsible_user_id, responsible_user_id = NULL
 WHERE id = '4280ead1-0000-4000-8000-000000000005';
UPDATE public.leads SET responsible_id = responsible_user_id, responsible_user_id = NULL
 WHERE id = '4280ead1-0000-4000-8000-000000000006';
-- L10: closer A E SDR B — o lead é dos DOIS (um por papel), sem duplicar linha.
INSERT INTO public.leads (id, organization_id, name, origin, created_at, metrics_period_at, sale_responsible_id, pre_sale_responsible_id) VALUES
  ('4280ead1-0000-4000-8000-00000000000a', '42800000-0000-4000-8000-00000000000a', 'L10 dois papeis', 'meta_ads', '2026-01-01T12:00:00Z', '2026-01-01T12:00:00Z', '4280ea91-0000-4000-8000-00000000000a', '4280ea91-0000-4000-8000-00000000000b')
ON CONFLICT (id) DO NOTHING;
-- L9: só a coluna FRACA preenchida (A). Não pode contar para A — é a armadilha.
INSERT INTO public.leads (id, organization_id, name, origin, created_at, metrics_period_at, responsible_user_id) VALUES
  ('4280ead1-0000-4000-8000-000000000009', '42800000-0000-4000-8000-00000000000a', 'L9 so coluna fraca', 'meta_ads', '2026-01-01T12:00:00Z', '2026-01-01T12:00:00Z', '4280ea91-0000-4000-8000-00000000000a')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.deals (source, id, organization_id, source_lead_id, title, owner_id) VALUES
  ('human', '4280d001-0000-4000-8000-000000000001', '42800000-0000-4000-8000-00000000000a', '4280ead1-0000-4000-8000-000000000001', 'D1 de A', '4280ea91-0000-4000-8000-00000000000a'),
  ('human', '4280d001-0000-4000-8000-000000000002', '42800000-0000-4000-8000-00000000000a', '4280ead1-0000-4000-8000-000000000002', 'D2 de B', '4280ea91-0000-4000-8000-00000000000b'),
  -- D4: negócio de B, mas a ENTRADA está atribuída a A. O dono do negócio vence.
  ('human', '4280d001-0000-4000-8000-000000000004', '42800000-0000-4000-8000-00000000000a', '4280ead1-0000-4000-8000-000000000002', 'D4 de B', '4280ea91-0000-4000-8000-00000000000b'),
  ('human', '4280d001-0000-4000-8000-000000000005', '42800000-0000-4000-8000-00000000000a', '4280ead1-0000-4000-8000-000000000007', 'D5 de A', '4280ea91-0000-4000-8000-00000000000a'),
  ('human', '4280d001-0000-4000-8000-000000000006', '42800000-0000-4000-8000-00000000000a', '4280ead1-0000-4000-8000-000000000008', 'D6 de B', '4280ea91-0000-4000-8000-00000000000b')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.pipeline_entries
  (id, deal_id, organization_id, pipeline_id, lead_id, stage_key, entered_at, closed_at, assigned_to) VALUES
  -- P1, abertas, entradas em agosto/2027
  ('4280e177-0000-4000-8000-000000000001', '4280d001-0000-4000-8000-000000000001', '42800000-0000-4000-8000-00000000000a', '42809191-0000-4000-8000-00000000000a', '4280ead1-0000-4000-8000-000000000001', 'novo',     '2027-08-05T12:00:00Z', NULL, NULL),
  ('4280e177-0000-4000-8000-000000000002', '4280d001-0000-4000-8000-000000000002', '42800000-0000-4000-8000-00000000000a', '42809191-0000-4000-8000-00000000000a', '4280ead1-0000-4000-8000-000000000002', 'novo',     '2027-08-06T12:00:00Z', NULL, NULL),
  -- SEM negócio: o dono é a atribuição da entrada (A)
  ('4280e177-0000-4000-8000-000000000003', NULL,                                   '42800000-0000-4000-8000-00000000000a', '42809191-0000-4000-8000-00000000000a', '4280ead1-0000-4000-8000-000000000003', 'proposta', '2027-08-07T12:00:00Z', NULL, '4280ea91-0000-4000-8000-00000000000a'),
  ('4280e177-0000-4000-8000-000000000004', '4280d001-0000-4000-8000-000000000004', '42800000-0000-4000-8000-00000000000a', '42809191-0000-4000-8000-00000000000a', '4280ead1-0000-4000-8000-000000000002', 'novo',     '2027-08-08T12:00:00Z', NULL, '4280ea91-0000-4000-8000-00000000000a'),
  -- P2, fechadas e fora de agosto: só servem à coorte e à curva ABC
  ('4280e177-0000-4000-8000-000000000005', '4280d001-0000-4000-8000-000000000005', '42800000-0000-4000-8000-00000000000a', '42809191-0000-4000-8000-00000000000b', '4280ead1-0000-4000-8000-000000000007', 'novo',     '2027-07-01T12:00:00Z', '2027-07-30T12:00:00Z', NULL),
  ('4280e177-0000-4000-8000-000000000006', '4280d001-0000-4000-8000-000000000006', '42800000-0000-4000-8000-00000000000a', '42809191-0000-4000-8000-00000000000b', '4280ead1-0000-4000-8000-000000000008', 'novo',     '2027-07-01T12:00:00Z', '2027-07-30T12:00:00Z', NULL),
  -- Curva ABC: vendidos em julho, sem negócio, dono = atribuição
  ('4280e177-0000-4000-8000-000000000007', NULL, '42800000-0000-4000-8000-00000000000a', '42809191-0000-4000-8000-00000000000b', '4280ead1-0000-4000-8000-000000000007', 'vendido', '2027-07-05T12:00:00Z', '2027-07-10T12:00:00Z', '4280ea91-0000-4000-8000-00000000000a'),
  ('4280e177-0000-4000-8000-000000000008', NULL, '42800000-0000-4000-8000-00000000000a', '42809191-0000-4000-8000-00000000000b', '4280ead1-0000-4000-8000-000000000008', 'vendido', '2027-07-05T12:00:00Z', '2027-07-11T12:00:00Z', '4280ea91-0000-4000-8000-00000000000b')
ON CONFLICT (id) DO NOTHING;

-- Tempo na etapa (P1): o evento herda o dono da ENTRADA.
--   A: L1 (2 dias) e L3 (6 dias)  → média 4 dias
--   B: L2 (5 dias)                → 5 dias
INSERT INTO public.pipeline_stage_events
  (organization_id, lead_id, pipeline_id, entry_id, from_stage_key, to_stage_key, occurred_at, actor, source) VALUES
  ('42800000-0000-4000-8000-00000000000a', '4280ead1-0000-4000-8000-000000000001', '42809191-0000-4000-8000-00000000000a', '4280e177-0000-4000-8000-000000000001', NULL, 'novo',     now() - interval '2 days', gen_random_uuid(), 'trigger'),
  ('42800000-0000-4000-8000-00000000000a', '4280ead1-0000-4000-8000-000000000002', '42809191-0000-4000-8000-00000000000a', '4280e177-0000-4000-8000-000000000002', NULL, 'novo',     now() - interval '5 days', gen_random_uuid(), 'trigger'),
  ('42800000-0000-4000-8000-00000000000a', '4280ead1-0000-4000-8000-000000000003', '42809191-0000-4000-8000-00000000000a', '4280e177-0000-4000-8000-000000000003', NULL, 'proposta', now() - interval '6 days', gen_random_uuid(), 'trigger'),
  -- Coorte (P2, agosto): E5 (A) vai novo → proposta; E6 (B) fica em novo
  ('42800000-0000-4000-8000-00000000000a', '4280ead1-0000-4000-8000-000000000007', '42809191-0000-4000-8000-00000000000b', '4280e177-0000-4000-8000-000000000005', NULL,   'novo',     '2027-08-05T12:00:00Z', gen_random_uuid(), 'trigger'),
  ('42800000-0000-4000-8000-00000000000a', '4280ead1-0000-4000-8000-000000000007', '42809191-0000-4000-8000-00000000000b', '4280e177-0000-4000-8000-000000000005', 'novo', 'proposta', '2027-08-08T12:00:00Z', gen_random_uuid(), 'trigger'),
  ('42800000-0000-4000-8000-00000000000a', '4280ead1-0000-4000-8000-000000000008', '42809191-0000-4000-8000-00000000000b', '4280e177-0000-4000-8000-000000000006', NULL,   'novo',     '2027-08-06T12:00:00Z', gen_random_uuid(), 'trigger');

-- Conversa
INSERT INTO public.whatsapp_messages
  (id, organization_id, instance_id, message_id, remote_jid, phone_number, direction,
   message_type, content, lead_id, timestamp, status, sent_source, sent_by_ai, deleted_at) VALUES
  -- Tempo de resposta: L1 (A) 10 min, L2 (B) 30 min — dentro do expediente (14h BRT)
  (gen_random_uuid(),'42800000-0000-4000-8000-00000000000a',NULL,'tr-1a','x@s.w','5511800000001','incoming','text','oi', '4280ead1-0000-4000-8000-000000000001','2027-08-05 14:00-03','read','manual',false,NULL),
  (gen_random_uuid(),'42800000-0000-4000-8000-00000000000a',NULL,'tr-1b','x@s.w','5511800000001','outgoing','text','ola','4280ead1-0000-4000-8000-000000000001','2027-08-05 14:10-03','delivered','manual',false,NULL),
  (gen_random_uuid(),'42800000-0000-4000-8000-00000000000a',NULL,'tr-2a','x@s.w','5511800000002','incoming','text','oi', '4280ead1-0000-4000-8000-000000000002','2027-08-06 14:00-03','read','manual',false,NULL),
  (gen_random_uuid(),'42800000-0000-4000-8000-00000000000a',NULL,'tr-2b','x@s.w','5511800000002','outgoing','text','ola','4280ead1-0000-4000-8000-000000000002','2027-08-06 14:30-03','delivered','manual',false,NULL),
  -- Clientes sem resposta: a nossa foi a ÚLTIMA, há 5 dias. L4 (A); L5 e L6 (B)
  (gen_random_uuid(),'42800000-0000-4000-8000-00000000000a',NULL,'sr-4','x@s.w','5511800000004','outgoing','text','oi','4280ead1-0000-4000-8000-000000000004', now() - interval '5 days','delivered','manual',false,NULL),
  (gen_random_uuid(),'42800000-0000-4000-8000-00000000000a',NULL,'sr-5','x@s.w','5511800000005','outgoing','text','oi','4280ead1-0000-4000-8000-000000000005', now() - interval '5 days','delivered','manual',false,NULL),
  (gen_random_uuid(),'42800000-0000-4000-8000-00000000000a',NULL,'sr-9','x@s.w','5511800000009','outgoing','text','oi','4280ead1-0000-4000-8000-000000000009', now() - interval '5 days','delivered','manual',false,NULL),
  (gen_random_uuid(),'42800000-0000-4000-8000-00000000000a',NULL,'sr-10','x@s.w','5511800000010','outgoing','text','oi','4280ead1-0000-4000-8000-00000000000a', now() - interval '5 days','delivered','manual',false,NULL),
  (gen_random_uuid(),'42800000-0000-4000-8000-00000000000a',NULL,'sr-6','x@s.w','5511800000006','outgoing','text','oi','4280ead1-0000-4000-8000-000000000006', now() - interval '5 days','delivered','manual',false,NULL),
  -- Automação entregue em agosto: L1 (A) ×1; L2 (B) ×2
  (gen_random_uuid(),'42800000-0000-4000-8000-00000000000a',NULL,'au-1','x@s.w','5511800000001','outgoing','text','auto','4280ead1-0000-4000-8000-000000000001','2027-08-10 12:00-03','delivered','workflow',true,NULL),
  (gen_random_uuid(),'42800000-0000-4000-8000-00000000000a',NULL,'au-2a','x@s.w','5511800000002','outgoing','text','auto','4280ead1-0000-4000-8000-000000000002','2027-08-11 12:00-03','delivered','workflow',true,NULL),
  (gen_random_uuid(),'42800000-0000-4000-8000-00000000000a',NULL,'au-2b','x@s.w','5511800000002','outgoing','text','auto','4280ead1-0000-4000-8000-000000000002','2027-08-12 12:00-03','read','copilot',true,NULL);

-- Curva ABC: A vendeu o produto 1 (R$ 800), B o produto 2 (R$ 200)
INSERT INTO public.products (id, organization_id, name, type, is_active) VALUES
  ('4280b0d0-0000-4000-8000-000000000001','42800000-0000-4000-8000-00000000000a','Produto 1','unitario',true),
  ('4280b0d0-0000-4000-8000-000000000002','42800000-0000-4000-8000-00000000000a','Produto 2','unitario',true)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.pipe_proposta_items (id, pipe_proposta_id, product_id, sale_value) VALUES
  (gen_random_uuid(),'4280e177-0000-4000-8000-000000000007','4280b0d0-0000-4000-8000-000000000001',800),
  (gen_random_uuid(),'4280e177-0000-4000-8000-000000000008','4280b0d0-0000-4000-8000-000000000002',200);

SET LOCAL session_replication_role = origin;

-- ===========================================================================
-- (SN) negocios_na_etapa / leads_na_etapa — estado do funil
-- ===========================================================================
-- Abertas (closed_at nulo): E1(A) E2(B) E3(sem negócio, atribuída a A) E4(negócio de B, atribuída a A).
SELECT is(
  (public._metric_leaf_stage_snapshot('42800000-0000-4000-8000-00000000000a', 'total', '{}'::jsonb, 'negocio') ->> 'value')::numeric,
  4::numeric, 'SN0: sem filtro, a organização inteira (contrato antigo intacto)');

SELECT is(
  (public._metric_leaf_stage_snapshot('42800000-0000-4000-8000-00000000000a', 'total',
     '{"member_id":"4280ea91-0000-4000-8000-00000000000a"}'::jsonb, 'negocio') ->> 'value')::numeric,
  2::numeric, 'SN1: A tem E1 e E3 — E4 é negócio de B e NÃO conta para A, apesar da atribuição');

SELECT is(
  (public._metric_leaf_stage_snapshot('42800000-0000-4000-8000-00000000000a', 'total',
     '{"member_id":"4280ea91-0000-4000-8000-00000000000b"}'::jsonb, 'negocio') ->> 'value')::numeric,
  2::numeric, 'SN2: B tem E2 e E4 — o dono do NEGÓCIO vence a atribuição da entrada');

SELECT is(
  (public._metric_leaf_stage_snapshot('42800000-0000-4000-8000-00000000000a', 'total',
     '{"member_id":"4280ea91-0000-4000-8000-00000000000b"}'::jsonb, 'lead') ->> 'value')::numeric,
  1::numeric, 'SN3: em leads, E2 e E4 são a MESMA pessoa (L2) — conta uma vez');

SELECT is(
  (SELECT sum((s->>'value')::numeric)
     FROM jsonb_array_elements(public._metric_leaf_stage_snapshot('42800000-0000-4000-8000-00000000000a', 'pipeline',
       '{"member_id":"4280ea91-0000-4000-8000-00000000000a"}'::jsonb, 'negocio') -> 'series') s),
  2::numeric, 'SN4: o recorte por funil também respeita o vendedor');

-- ===========================================================================
-- (NA) negocios_abertos — entradas na janela
-- ===========================================================================
SELECT is(
  (public._metric_leaf_negocios_abertos('42800000-0000-4000-8000-00000000000a', 'total',
     tstzrange('2027-08-01T00:00:00-03', '2027-09-01T00:00:00-03', '[)'), 'America/Sao_Paulo', '{}'::jsonb) ->> 'value')::numeric,
  4::numeric, 'NA0: sem filtro, as 4 entradas de agosto');

SELECT is(
  (public._metric_leaf_negocios_abertos('42800000-0000-4000-8000-00000000000a', 'total',
     tstzrange('2027-08-01T00:00:00-03', '2027-09-01T00:00:00-03', '[)'), 'America/Sao_Paulo',
     '{"member_id":"4280ea91-0000-4000-8000-00000000000a"}'::jsonb) ->> 'value')::numeric,
  2::numeric, 'NA1: A abriu 2 (E1 e E3)');

SELECT is(
  (public._metric_leaf_negocios_abertos('42800000-0000-4000-8000-00000000000a', 'total',
     tstzrange('2027-08-01T00:00:00-03', '2027-09-01T00:00:00-03', '[)'), 'America/Sao_Paulo',
     '{"member_id":"4280ea91-0000-4000-8000-00000000000b"}'::jsonb) ->> 'value')::numeric,
  2::numeric, 'NA2: B abriu 2 (E2 e E4)');

-- ===========================================================================
-- (DU) tempo_medio_etapa
-- ===========================================================================
SELECT is(
  (public._metric_leaf_stage_duration('42800000-0000-4000-8000-00000000000a', 'pipeline',
     '{"pipeline_id":"42809191-0000-4000-8000-00000000000a"}'::jsonb) -> 'series' -> 0 ->> 'value')::numeric,
  374400::numeric, 'DU0: sem filtro, média de 2, 5 e 6 dias = 13/3 de dia');

SELECT is(
  (public._metric_leaf_stage_duration('42800000-0000-4000-8000-00000000000a', 'pipeline',
     '{"pipeline_id":"42809191-0000-4000-8000-00000000000a","member_id":"4280ea91-0000-4000-8000-00000000000a"}'::jsonb)
     -> 'series' -> 0 ->> 'value')::numeric,
  345600::numeric, 'DU1: A = média de 2 e 6 dias = 4 dias');

SELECT is(
  (public._metric_leaf_stage_duration('42800000-0000-4000-8000-00000000000a', 'pipeline',
     '{"pipeline_id":"42809191-0000-4000-8000-00000000000a","member_id":"4280ea91-0000-4000-8000-00000000000b"}'::jsonb)
     -> 'series' -> 0 ->> 'value')::numeric,
  432000::numeric, 'DU2: B = 5 dias');

-- ===========================================================================
-- (TR) tempo_resposta_equipe — dono = responsável do lead
-- ===========================================================================
SELECT is(
  (public._metric_leaf_tempo_resposta('42800000-0000-4000-8000-00000000000a', 'total',
     tstzrange('2027-08-01T00:00:00-03', '2027-09-01T00:00:00-03', '[)'), 'America/Sao_Paulo', '{}'::jsonb) ->> 'value')::numeric,
  1200::numeric, 'TR0: sem filtro, média de 600s e 1800s');

SELECT is(
  (public._metric_leaf_tempo_resposta('42800000-0000-4000-8000-00000000000a', 'total',
     tstzrange('2027-08-01T00:00:00-03', '2027-09-01T00:00:00-03', '[)'), 'America/Sao_Paulo',
     '{"member_id":"4280ea91-0000-4000-8000-00000000000a"}'::jsonb) ->> 'value')::numeric,
  600::numeric, 'TR1: os leads de A foram respondidos em 10 min');

SELECT is(
  (public._metric_leaf_tempo_resposta('42800000-0000-4000-8000-00000000000a', 'total',
     tstzrange('2027-08-01T00:00:00-03', '2027-09-01T00:00:00-03', '[)'), 'America/Sao_Paulo',
     '{"member_id":"4280ea91-0000-4000-8000-00000000000b"}'::jsonb) ->> 'value')::numeric,
  1800::numeric, 'TR2: os leads de B foram respondidos em 30 min');

-- ===========================================================================
-- (SR) clientes_sem_resposta — qualquer dos três papéis; a coluna fraca (L9) não conta
-- ===========================================================================
SELECT is(
  (public._metric_leaf_clientes_sem_resposta('42800000-0000-4000-8000-00000000000a', 'total', '{}'::jsonb) ->> 'value')::numeric,
  5::numeric, 'SR0: sem filtro, a fila inteira (L4, L5, L6, L9 e L10)');

SELECT is(
  (public._metric_leaf_clientes_sem_resposta('42800000-0000-4000-8000-00000000000a', 'total',
     '{"member_id":"4280ea91-0000-4000-8000-00000000000a"}'::jsonb) ->> 'value')::numeric,
  2::numeric, 'SR1: A tem L4 e L10 (closer) — L9, só com responsible_user_id, NÃO conta');

SELECT is(
  (public._metric_leaf_clientes_sem_resposta('42800000-0000-4000-8000-00000000000a', 'total',
     '{"member_id":"4280ea91-0000-4000-8000-00000000000b"}'::jsonb) ->> 'value')::numeric,
  3::numeric, 'SR2: B tem L5, L6 e L10 (SDR) — o lead de dois papéis conta para os dois');

-- ===========================================================================
-- (AU) disparos de automação
-- ===========================================================================
SELECT is(
  (public._metric_leaf_automacao('42800000-0000-4000-8000-00000000000a', 'total',
     tstzrange('2027-08-01T00:00:00-03', '2027-09-01T00:00:00-03', '[)'), 'America/Sao_Paulo', '{}'::jsonb, 'entregues') ->> 'value')::numeric,
  3::numeric, 'AU0: sem filtro, 3 disparos entregues');

SELECT is(
  (public._metric_leaf_automacao('42800000-0000-4000-8000-00000000000a', 'total',
     tstzrange('2027-08-01T00:00:00-03', '2027-09-01T00:00:00-03', '[)'), 'America/Sao_Paulo',
     '{"member_id":"4280ea91-0000-4000-8000-00000000000a"}'::jsonb, 'entregues') ->> 'value')::numeric,
  1::numeric, 'AU1: os leads de A receberam 1');

SELECT is(
  (public._metric_leaf_automacao('42800000-0000-4000-8000-00000000000a', 'total',
     tstzrange('2027-08-01T00:00:00-03', '2027-09-01T00:00:00-03', '[)'), 'America/Sao_Paulo',
     '{"member_id":"4280ea91-0000-4000-8000-00000000000b"}'::jsonb, 'entregues') ->> 'value')::numeric,
  2::numeric, 'AU2: os leads de B receberam 2');

-- ===========================================================================
-- (CE) conversão entre etapas — a coorte é de ENTRADAS do vendedor
-- ===========================================================================
SELECT is(
  (public._metric_leaf_coorte_etapa('42800000-0000-4000-8000-00000000000a', 'total',
     tstzrange('2027-08-01T00:00:00-03', '2027-09-01T00:00:00-03', '[)'), 'America/Sao_Paulo',
     '{"pipeline_id":"42809191-0000-4000-8000-00000000000b","from_stage_key":"novo","to_stage_key":"proposta"}'::jsonb, 'origem') ->> 'value')::numeric,
  2::numeric, 'CE0: sem filtro, coorte de 2 entradas');

SELECT is(
  (public._metric_leaf_coorte_etapa('42800000-0000-4000-8000-00000000000a', 'total',
     tstzrange('2027-08-01T00:00:00-03', '2027-09-01T00:00:00-03', '[)'), 'America/Sao_Paulo',
     '{"pipeline_id":"42809191-0000-4000-8000-00000000000b","from_stage_key":"novo","to_stage_key":"proposta","member_id":"4280ea91-0000-4000-8000-00000000000a"}'::jsonb, 'origem') ->> 'value')::numeric,
  1::numeric, 'CE1: denominador de A = 1 entrada');

SELECT is(
  (public._metric_leaf_coorte_etapa('42800000-0000-4000-8000-00000000000a', 'total',
     tstzrange('2027-08-01T00:00:00-03', '2027-09-01T00:00:00-03', '[)'), 'America/Sao_Paulo',
     '{"pipeline_id":"42809191-0000-4000-8000-00000000000b","from_stage_key":"novo","to_stage_key":"proposta","member_id":"4280ea91-0000-4000-8000-00000000000a"}'::jsonb, 'convertidos') ->> 'value')::numeric,
  1::numeric, 'CE2: numerador de A = 1 — A converteu a única entrada que tem');

SELECT is(
  (public._metric_leaf_coorte_etapa('42800000-0000-4000-8000-00000000000a', 'total',
     tstzrange('2027-08-01T00:00:00-03', '2027-09-01T00:00:00-03', '[)'), 'America/Sao_Paulo',
     '{"pipeline_id":"42809191-0000-4000-8000-00000000000b","from_stage_key":"novo","to_stage_key":"proposta","member_id":"4280ea91-0000-4000-8000-00000000000b"}'::jsonb, 'convertidos') ->> 'value')::numeric,
  0::numeric, 'CE3: B tem 1 entrada e nenhuma converteu — 0, não a conversão da org');

-- ===========================================================================
-- (CA) curva ABC
-- ===========================================================================
SELECT is(
  (SELECT count(*) FROM jsonb_array_elements(public._metric_leaf_curva_abc('42800000-0000-4000-8000-00000000000a', 'produto',
     tstzrange('2027-07-01T00:00:00-03', '2027-08-01T00:00:00-03', '[)'), 'America/Sao_Paulo', '{}'::jsonb) -> 'series')),
  2::bigint, 'CA0: sem filtro, os dois produtos');

SELECT is(
  (SELECT string_agg(s->>'key', ',' ORDER BY s->>'key') FROM jsonb_array_elements(public._metric_leaf_curva_abc('42800000-0000-4000-8000-00000000000a', 'produto',
     tstzrange('2027-07-01T00:00:00-03', '2027-08-01T00:00:00-03', '[)'), 'America/Sao_Paulo',
     '{"member_id":"4280ea91-0000-4000-8000-00000000000a"}'::jsonb) -> 'series') s),
  '4280b0d0-0000-4000-8000-000000000001', 'CA1: A vendeu só o produto 1');

-- ===========================================================================
-- (XX) vendedor sem nada é ZERO — nunca a organização inteira
-- ===========================================================================
SELECT is(
  (public._metric_leaf_stage_snapshot('42800000-0000-4000-8000-00000000000a', 'total',
     '{"member_id":"4280ea91-0000-4000-8000-0000000000ff"}'::jsonb, 'negocio') ->> 'value')::numeric,
  0::numeric, 'XX1: vendedor sem entrada tem 0 negócios na etapa');

SELECT is(
  (public._metric_leaf_clientes_sem_resposta('42800000-0000-4000-8000-00000000000a', 'total',
     '{"member_id":"4280ea91-0000-4000-8000-0000000000ff"}'::jsonb) ->> 'value')::numeric,
  0::numeric, 'XX2: vendedor sem fila tem 0 clientes esperando');

-- ===========================================================================
-- (GR) as folhas continuam internas do motor
-- ===========================================================================
SELECT ok(
  NOT has_function_privilege('authenticated',
    'public._metric_leaf_stage_snapshot(uuid, text, jsonb, text)'::regprocedure, 'EXECUTE'),
  'GR1: authenticated não executa a folha — a migration não abriu privilégio');

SELECT * FROM finish();
ROLLBACK;
