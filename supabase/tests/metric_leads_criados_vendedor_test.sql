-- supabase/tests/metric_leads_criados_vendedor_test.sql
--
-- "Leads que entraram" filtrada por vendedor conta os leads DO vendedor.
-- Migration: 20280219001000_leads_criados_filtro_de_vendedor_canonico.sql
-- (depende de 20280219000000_metric_leads_por_responsavel.sql — #2632).
--
-- O vendedor é quem ocupa QUALQUER dos três papéis do lead (OR por papel), não
-- `responsible_user_id`, que cobre ~7% dos leads em prod. L4 é a armadilha: só a
-- coluna fraca preenchida — se ela voltar a valer, A passa de 2 para 3.

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap;

SELECT no_plan();

SET LOCAL role postgres;
SET LOCAL session_replication_role = replica;

INSERT INTO public.organizations (id, name, slug, timezone) VALUES
  ('42810000-0000-4000-8000-00000000000a', 'Org Leads Vendedor', 'org-leads-vendedor', 'America/Sao_Paulo')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.leads (id, organization_id, name, origin, created_at, metrics_period_at,
                          sale_responsible_id, pre_sale_responsible_id, responsible_id, responsible_user_id) VALUES
  ('4281ead1-0000-4000-8000-000000000001', '42810000-0000-4000-8000-00000000000a', 'L1', 'meta_ads', '2027-08-05T12:00:00Z', '2027-08-05T12:00:00Z', '4281ea91-0000-4000-8000-00000000000a', NULL, NULL, NULL),
  ('4281ead1-0000-4000-8000-000000000002', '42810000-0000-4000-8000-00000000000a', 'L2', 'meta_ads', '2027-08-06T12:00:00Z', '2027-08-06T12:00:00Z', NULL, '4281ea91-0000-4000-8000-00000000000b', NULL, NULL),
  ('4281ead1-0000-4000-8000-000000000003', '42810000-0000-4000-8000-00000000000a', 'L3', 'meta_ads', '2027-08-07T12:00:00Z', '2027-08-07T12:00:00Z', NULL, NULL, '4281ea91-0000-4000-8000-00000000000a', NULL),
  -- L5: closer A e SDR B — conta para os dois.
  ('4281ead1-0000-4000-8000-000000000005', '42810000-0000-4000-8000-00000000000a', 'L5', 'meta_ads', '2027-08-09T12:00:00Z', '2027-08-09T12:00:00Z', '4281ea91-0000-4000-8000-00000000000a', '4281ea91-0000-4000-8000-00000000000b', NULL, NULL),
  -- L4: só a coluna FRACA (A). Não conta para A.
  ('4281ead1-0000-4000-8000-000000000004', '42810000-0000-4000-8000-00000000000a', 'L4', 'meta_ads', '2027-08-08T12:00:00Z', '2027-08-08T12:00:00Z', NULL, NULL, NULL, '4281ea91-0000-4000-8000-00000000000a')
ON CONFLICT (id) DO NOTHING;

SET LOCAL session_replication_role = origin;

SELECT is(
  (public._metric_leaf_leads_criados('42810000-0000-4000-8000-00000000000a', 'total',
     tstzrange('2027-08-01T00:00:00-03', '2027-09-01T00:00:00-03', '[)'), 'America/Sao_Paulo', '{}'::jsonb) ->> 'value')::numeric,
  5::numeric, 'LC0: sem filtro, os 5 leads');

SELECT is(
  (public._metric_leaf_leads_criados('42810000-0000-4000-8000-00000000000a', 'total',
     tstzrange('2027-08-01T00:00:00-03', '2027-09-01T00:00:00-03', '[)'), 'America/Sao_Paulo',
     '{"member_id":"4281ea91-0000-4000-8000-00000000000a"}'::jsonb) ->> 'value')::numeric,
  3::numeric, 'LC1: A tem L1 (venda), L3 (legado) e L5 (closer) — L4, só com a coluna fraca, NÃO conta');

SELECT is(
  (public._metric_leaf_leads_criados('42810000-0000-4000-8000-00000000000a', 'total',
     tstzrange('2027-08-01T00:00:00-03', '2027-09-01T00:00:00-03', '[)'), 'America/Sao_Paulo',
     '{"member_id":"4281ea91-0000-4000-8000-00000000000b"}'::jsonb) ->> 'value')::numeric,
  2::numeric, 'LC2: B tem L2 (pré-venda) e L5 (SDR)');

SELECT is(
  (SELECT sum((s->>'value')::numeric)
     FROM jsonb_array_elements(public._metric_leaf_leads_criados('42810000-0000-4000-8000-00000000000a', 'origem',
       tstzrange('2027-08-01T00:00:00-03', '2027-09-01T00:00:00-03', '[)'), 'America/Sao_Paulo',
       '{"member_id":"4281ea91-0000-4000-8000-00000000000a"}'::jsonb) -> 'series') s),
  3::numeric, 'LC3: o recorte por origem também respeita o vendedor');

SELECT * FROM finish();
ROLLBACK;
