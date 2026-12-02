-- supabase/tests/sale_events_closer_acompanha_o_lead_test.sql
--
-- Venda lançada retroativamente sem closer no lead recebe o closer quando ele é
-- preenchido depois (migration 20280202000000). O caderno é append-only
-- (ADR-0017): a correção é estorno + venda nova, nunca UPDATE.
--
-- Run:
--   node runner.mjs pgtap supabase/tests/sale_events_closer_acompanha_o_lead_test.sql \
--     --migration supabase/migrations/20280202000000_sale_events_closer_acompanha_o_lead.sql

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap;

SELECT plan(13);

SET LOCAL role postgres;
SET LOCAL session_replication_role = replica;

INSERT INTO public.organizations (id, name, slug) VALUES
  ('e3000000-aaaa-0000-0000-000000000001', 'Org Closer Lead', 'org-closer-lead'),
  ('e3000000-aaaa-0000-0000-000000000002', 'Org Outra', 'org-closer-outra');

INSERT INTO public.team_members (id, organization_id, user_id, name, role, is_active) VALUES
  ('e3000000-aaaa-2222-0000-000000000001', 'e3000000-aaaa-0000-0000-000000000001', NULL, 'Closer 1', 'admin', true),
  ('e3000000-aaaa-2222-0000-000000000002', 'e3000000-aaaa-0000-0000-000000000001', NULL, 'Closer 2', 'member', true),
  ('e3000000-aaaa-2222-0000-000000000009', 'e3000000-aaaa-0000-0000-000000000002', NULL, 'Closer de outra org', 'admin', true);

-- A: lançada sem closer (dois eventos). B: já tem closer. C: evento que NÃO veio
-- do caminho retroativo (source 'ui').
INSERT INTO public.leads (id, organization_id, name, sale_responsible_id) VALUES
  ('e3000000-aaaa-3333-0001-000000000001', 'e3000000-aaaa-0000-0000-000000000001', 'Lead A sem closer', NULL),
  ('e3000000-aaaa-3333-0002-000000000001', 'e3000000-aaaa-0000-0000-000000000001', 'Lead B com closer', 'e3000000-aaaa-2222-0000-000000000001'),
  ('e3000000-aaaa-3333-0003-000000000001', 'e3000000-aaaa-0000-0000-000000000001', 'Lead C fora do retroativo', NULL);

INSERT INTO public.sale_events (id, organization_id, lead_id, event_type, sold_at, sale_value,
    currency, revenue_stream, sale_responsible_id, actor, source, producer, origin_record_id)
VALUES
  ('e3000000-aaaa-4444-0001-000000000001', 'e3000000-aaaa-0000-0000-000000000001', 'e3000000-aaaa-3333-0001-000000000001',
   'sale', '2026-11-10 15:00+00', 100.00, 'BRL', 'carteira', NULL, NULL, 'backfill', 'carteira', 'e3000000-aaaa-5555-0001-000000000001'),
  ('e3000000-aaaa-4444-0002-000000000001', 'e3000000-aaaa-0000-0000-000000000001', 'e3000000-aaaa-3333-0001-000000000001',
   'sale', '2026-11-20 15:00+00', 250.50, 'BRL', 'novo_negocio', NULL, NULL, 'backfill', 'carteira', 'e3000000-aaaa-5555-0002-000000000001'),
  ('e3000000-aaaa-4444-0003-000000000001', 'e3000000-aaaa-0000-0000-000000000001', 'e3000000-aaaa-3333-0002-000000000001',
   'sale', '2026-11-12 15:00+00', 80.00, 'BRL', 'carteira', 'e3000000-aaaa-2222-0000-000000000001', NULL, 'backfill', 'carteira', 'e3000000-aaaa-5555-0003-000000000001'),
  ('e3000000-aaaa-4444-0004-000000000001', 'e3000000-aaaa-0000-0000-000000000001', 'e3000000-aaaa-3333-0003-000000000001',
   'sale', '2026-11-14 15:00+00', 60.00, 'BRL', 'carteira', NULL, NULL, 'ui', 'carteira', 'e3000000-aaaa-5555-0004-000000000001');

-- Triggers de volta: é o que o usuário aciona ao editar o lead.
SET LOCAL session_replication_role = origin;

SELECT has_trigger('public', 'leads', 'trg_leads_closer_para_vendas', 'trigger existe no lead');
SELECT ok(NOT has_function_privilege('authenticated',
  'public.fn_sale_events_preencher_closer(uuid, uuid, uuid)', 'EXECUTE'),
  'função de preenchimento fechada para authenticated');

CREATE TEMP TABLE antes AS
SELECT COALESCE(sum(s.sale_value), 0) AS receita
  FROM public.sale_events s
 WHERE s.organization_id = 'e3000000-aaaa-0000-0000-000000000001'
   AND s.event_type = 'sale'
   AND NOT EXISTS (SELECT 1 FROM public.sale_events r
                    WHERE r.event_type = 'sale_reversed' AND r.reversed_event_id = s.id);

-- Closer vindo de outra org não é aceito.
SELECT is(public.fn_sale_events_preencher_closer('e3000000-aaaa-0000-0000-000000000001',
  'e3000000-aaaa-3333-0001-000000000001', 'e3000000-aaaa-2222-0000-000000000009'), 0,
  'closer de outra org: nada é refeito');

-- O usuário preenche o closer no lead.
UPDATE public.leads SET sale_responsible_id = 'e3000000-aaaa-2222-0000-000000000001'
 WHERE id = 'e3000000-aaaa-3333-0001-000000000001';

SELECT is((SELECT count(*)::int FROM public.sale_events s
   WHERE s.lead_id = 'e3000000-aaaa-3333-0001-000000000001' AND s.event_type = 'sale'
     AND s.sale_responsible_id = 'e3000000-aaaa-2222-0000-000000000001'
     AND NOT EXISTS (SELECT 1 FROM public.sale_events r
                      WHERE r.event_type = 'sale_reversed' AND r.reversed_event_id = s.id)), 2,
  'as duas vendas vivas do lead A passam a ter o closer');

SELECT is((SELECT count(*)::int FROM public.sale_events s
   WHERE s.lead_id = 'e3000000-aaaa-3333-0001-000000000001' AND s.event_type = 'sale'
     AND s.sale_responsible_id IS NULL
     AND NOT EXISTS (SELECT 1 FROM public.sale_events r
                      WHERE r.event_type = 'sale_reversed' AND r.reversed_event_id = s.id)), 0,
  'nenhuma venda viva do lead A segue sem closer');

SELECT is((SELECT count(*)::int FROM public.sale_events
   WHERE lead_id = 'e3000000-aaaa-3333-0001-000000000001' AND event_type = 'sale_reversed'), 2,
  'cada venda refeita deixou um estorno');

SELECT is((SELECT sale_responsible_id FROM public.sale_events
   WHERE id = 'e3000000-aaaa-4444-0001-000000000001'), NULL,
  'o evento original não foi alterado (append-only)');

SELECT is((SELECT COALESCE(sum(s.sale_value), 0)
   FROM public.sale_events s
  WHERE s.organization_id = 'e3000000-aaaa-0000-0000-000000000001' AND s.event_type = 'sale'
    AND NOT EXISTS (SELECT 1 FROM public.sale_events r
                     WHERE r.event_type = 'sale_reversed' AND r.reversed_event_id = s.id)),
  (SELECT receita FROM antes), 'receita viva da org idêntica antes e depois');

SELECT is((SELECT array_agg(sold_at ORDER BY sold_at) FROM public.sale_events s
   WHERE s.lead_id = 'e3000000-aaaa-3333-0001-000000000001' AND s.event_type = 'sale'
     AND s.sale_responsible_id IS NOT NULL),
  ARRAY['2026-11-10 15:00+00', '2026-11-20 15:00+00']::timestamptz[],
  'a data da venda é preservada');

-- Trocar o closer depois NÃO reescreve a atribuição já gravada.
UPDATE public.leads SET sale_responsible_id = 'e3000000-aaaa-2222-0000-000000000002'
 WHERE id = 'e3000000-aaaa-3333-0001-000000000001';

SELECT is((SELECT count(*)::int FROM public.sale_events s
   WHERE s.lead_id = 'e3000000-aaaa-3333-0001-000000000001' AND s.event_type = 'sale'
     AND s.sale_responsible_id = 'e3000000-aaaa-2222-0000-000000000001'
     AND NOT EXISTS (SELECT 1 FROM public.sale_events r
                      WHERE r.event_type = 'sale_reversed' AND r.reversed_event_id = s.id)), 2,
  'troca de closer no lead não reescreve venda que já tinha closer');

UPDATE public.leads SET sale_responsible_id = 'e3000000-aaaa-2222-0000-000000000002'
 WHERE id = 'e3000000-aaaa-3333-0002-000000000001';
SELECT is((SELECT sale_responsible_id FROM public.sale_events
   WHERE id = 'e3000000-aaaa-4444-0003-000000000001'), 'e3000000-aaaa-2222-0000-000000000001'::uuid,
  'lead B: evento com closer segue com o closer original');

-- Evento que não veio do lançamento retroativo fica como está.
UPDATE public.leads SET sale_responsible_id = 'e3000000-aaaa-2222-0000-000000000001'
 WHERE id = 'e3000000-aaaa-3333-0003-000000000001';
SELECT is((SELECT sale_responsible_id FROM public.sale_events
   WHERE id = 'e3000000-aaaa-4444-0004-000000000001'), NULL,
  'lead C: source diferente de backfill não é refeito');

SELECT is((SELECT count(*)::int FROM public.sale_events
   WHERE organization_id = 'e3000000-aaaa-0000-0000-000000000001'), 8,
  'total de linhas: 4 originais + 2 estornos + 2 vendas novas');

SELECT * FROM finish();
ROLLBACK;
