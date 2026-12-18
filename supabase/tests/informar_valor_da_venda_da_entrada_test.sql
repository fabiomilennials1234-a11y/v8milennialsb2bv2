-- supabase/tests/informar_valor_da_venda_da_entrada_test.sql
--
-- Card em etapa `won` SEM negócio e SEM valor precisa poder receber o valor
-- depois do ganho. A RPC materializa o negócio, estorna a venda órfã, regrava a
-- venda com `deal_id` + valor e devolve a data original.
--
-- Run: bash supabase/tests/run.sh
-- Roda inteiro em transação revertida.

BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap;
SELECT plan(13);

SET LOCAL role postgres;
SET LOCAL session_replication_role = replica;

INSERT INTO public.organizations (id, name, slug, timezone) VALUES
  ('c0ff3e00-0000-4000-8000-0000000000b0', 'Org IVV', 'org-ivv', 'America/Sao_Paulo')
ON CONFLICT (id) DO NOTHING;

INSERT INTO auth.users (
  id, email, encrypted_password, email_confirmed_at, raw_user_meta_data,
  created_at, updated_at, instance_id, aud, role,
  confirmation_token, recovery_token, email_change_token_new,
  email_change_token_current, reauthentication_token, phone_change_token,
  email_change, phone_change
) VALUES
  ('c0ff3e00-0000-4000-8000-0000000000b1', 'ivv-admin@test.local', '', now(), '{}'::jsonb, now(), now(),
   '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   '', '', '', '', '', '', '', ''),
  ('c0ff3e00-0000-4000-8000-0000000000b2', 'ivv-fora@test.local', '', now(), '{}'::jsonb, now(), now(),
   '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   '', '', '', '', '', '', '', '')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.team_members (id, organization_id, user_id, name, role, is_active) VALUES
  ('c0ff3e00-0000-4000-8000-0000000001b1', 'c0ff3e00-0000-4000-8000-0000000000b0',
   'c0ff3e00-0000-4000-8000-0000000000b1', 'Admin IVV', 'admin', true)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.leads (id, organization_id, name) VALUES
  ('c0ff3e00-0000-4000-8000-0000000001a1', 'c0ff3e00-0000-4000-8000-0000000000b0', 'Lead A (órfã)'),
  ('c0ff3e00-0000-4000-8000-0000000001a2', 'c0ff3e00-0000-4000-8000-0000000000b0', 'Lead B (sem venda)'),
  ('c0ff3e00-0000-4000-8000-0000000001a3', 'c0ff3e00-0000-4000-8000-0000000000b0', 'Lead C (aberto)'),
  ('c0ff3e00-0000-4000-8000-0000000001a4', 'c0ff3e00-0000-4000-8000-0000000000b0', 'Lead D (já ganho)');

INSERT INTO public.pipelines (id, organization_id, name, slug, type) VALUES
  ('c0ff3e00-0000-4000-8000-0000000004b1', 'c0ff3e00-0000-4000-8000-0000000000b0',
   'Funil IVV', 'funil-ivv', 'custom');

INSERT INTO public.pipeline_stages
  (id, organization_id, pipeline_id, stage_key, name, position, stage_role, is_active) VALUES
  ('c0ff3e00-0000-4000-8000-0000000005b1', 'c0ff3e00-0000-4000-8000-0000000000b0',
   'c0ff3e00-0000-4000-8000-0000000004b1', 'aberto', 'Aberto', 0, 'open', true),
  ('c0ff3e00-0000-4000-8000-0000000005b2', 'c0ff3e00-0000-4000-8000-0000000000b0',
   'c0ff3e00-0000-4000-8000-0000000004b1', 'ganhou', 'Ganhou', 1, 'won', true);

-- A: ganhou pelo kanban, sem negócio, venda órfã sem valor de 3 dias atrás.
INSERT INTO public.pipeline_entries (id, organization_id, pipeline_id, lead_id, stage_key, stage_changed_at)
VALUES ('c0ff3e00-0000-4000-8000-0000000006a1', 'c0ff3e00-0000-4000-8000-0000000000b0',
        'c0ff3e00-0000-4000-8000-0000000004b1', 'c0ff3e00-0000-4000-8000-0000000001a1',
        'ganhou', now() - interval '3 days');
INSERT INTO public.sale_events
  (id, organization_id, lead_id, pipeline_id, stage_key, event_type, sold_at, sale_value, producer, source, revenue_stream)
VALUES ('c0ff3e00-0000-4000-8000-0000000007a1', 'c0ff3e00-0000-4000-8000-0000000000b0',
        'c0ff3e00-0000-4000-8000-0000000001a1', 'c0ff3e00-0000-4000-8000-0000000004b1',
        'ganhou', 'sale', now() - interval '3 days', NULL, 'funnel', 'trigger', 'novo_negocio');

-- B: em etapa de ganho, sem venda alguma no caderno (etapa ainda não era `won`).
INSERT INTO public.pipeline_entries (id, organization_id, pipeline_id, lead_id, stage_key)
VALUES ('c0ff3e00-0000-4000-8000-0000000006a2', 'c0ff3e00-0000-4000-8000-0000000000b0',
        'c0ff3e00-0000-4000-8000-0000000004b1', 'c0ff3e00-0000-4000-8000-0000000001a2', 'ganhou');

-- C: etapa aberta.
INSERT INTO public.pipeline_entries (id, organization_id, pipeline_id, lead_id, stage_key)
VALUES ('c0ff3e00-0000-4000-8000-0000000006a3', 'c0ff3e00-0000-4000-8000-0000000000b0',
        'c0ff3e00-0000-4000-8000-0000000004b1', 'c0ff3e00-0000-4000-8000-0000000001a3', 'aberto');

-- D: negócio já ganho (outro caminho: corrigir_venda_ganha).
INSERT INTO public.deals (id, organization_id, source_lead_id, title, value, source, outcome, won, outcome_at, closed_at)
VALUES ('c0ff3e00-0000-4000-8000-0000000008a4', 'c0ff3e00-0000-4000-8000-0000000000b0',
        'c0ff3e00-0000-4000-8000-0000000001a4', 'Já ganho', 100, 'human', 'won', true, now(), now());
INSERT INTO public.pipeline_entries (id, organization_id, pipeline_id, lead_id, stage_key, deal_id)
VALUES ('c0ff3e00-0000-4000-8000-0000000006a4', 'c0ff3e00-0000-4000-8000-0000000000b0',
        'c0ff3e00-0000-4000-8000-0000000004b1', 'c0ff3e00-0000-4000-8000-0000000001a4', 'ganhou',
        'c0ff3e00-0000-4000-8000-0000000008a4');

SET LOCAL session_replication_role = origin;
SET LOCAL role authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"c0ff3e00-0000-4000-8000-0000000000b1","role":"authenticated"}', true);

-- ── A: com venda órfã ──────────────────────────────────────────────────────
SELECT lives_ok(
  $q$SELECT public.informar_valor_da_venda_da_entrada(
       'c0ff3e00-0000-4000-8000-0000000006a1', 500.00,
       (now() AT TIME ZONE 'America/Sao_Paulo')::date - 3, 'valor não informado no fechamento')$q$,
  'A: informa valor em card ganho sem negócio');

SELECT is(
  (SELECT d.outcome || ':' || d.value::text FROM public.deals d
     JOIN public.pipeline_entries e ON e.deal_id = d.id
    WHERE e.id = 'c0ff3e00-0000-4000-8000-0000000006a1'),
  'won:500.00', 'A: negócio materializado, ganho, com o valor');

SELECT is(
  (SELECT count(*)::int FROM public.sale_events s
    WHERE s.lead_id = 'c0ff3e00-0000-4000-8000-0000000001a1' AND s.event_type = 'sale'
      AND NOT EXISTS (SELECT 1 FROM public.sale_events r
                       WHERE r.event_type = 'sale_reversed' AND r.reversed_event_id = s.id)),
  1, 'A: sobra UMA venda ativa (receita não dobra)');

SELECT is(
  (SELECT s.sale_value FROM public.sale_events s
    WHERE s.lead_id = 'c0ff3e00-0000-4000-8000-0000000001a1' AND s.event_type = 'sale'
      AND s.deal_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM public.sale_events r
                       WHERE r.event_type = 'sale_reversed' AND r.reversed_event_id = s.id)),
  500.00::numeric, 'A: a venda ativa tem o valor e o negócio');

SELECT is(
  (SELECT (s.sold_at AT TIME ZONE 'America/Sao_Paulo')::date FROM public.sale_events s
    WHERE s.lead_id = 'c0ff3e00-0000-4000-8000-0000000001a1' AND s.event_type = 'sale'
      AND s.deal_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM public.sale_events r
                       WHERE r.event_type = 'sale_reversed' AND r.reversed_event_id = s.id)),
  (now() AT TIME ZONE 'America/Sao_Paulo')::date - 3, 'A: a data original da venda foi preservada');

SELECT is(
  (SELECT count(*)::int FROM public.sale_events r
    WHERE r.event_type = 'sale_reversed'
      AND r.reversed_event_id = 'c0ff3e00-0000-4000-8000-0000000007a1'),
  1, 'A: a venda órfã foi estornada com evento novo (append-only)');

SELECT is(
  (SELECT metadata->>'sale_value' FROM public.pipeline_entries
    WHERE id = 'c0ff3e00-0000-4000-8000-0000000006a1'),
  '500.00', 'A: o valor também está no metadata do card');

-- ── B: sem venda no caderno ────────────────────────────────────────────────
SELECT lives_ok(
  $q$SELECT public.informar_valor_da_venda_da_entrada(
       'c0ff3e00-0000-4000-8000-0000000006a2', 700.00, NULL, 'primeira informação do valor')$q$,
  'B: informa valor em card ganho que nunca teve venda registrada');

SELECT is(
  (SELECT s.sale_value FROM public.sale_events s
    WHERE s.lead_id = 'c0ff3e00-0000-4000-8000-0000000001a2' AND s.event_type = 'sale'
      AND s.deal_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM public.sale_events r
                       WHERE r.event_type = 'sale_reversed' AND r.reversed_event_id = s.id)),
  700.00::numeric, 'B: nasce UMA venda ativa com o valor');

-- ── recusas ────────────────────────────────────────────────────────────────
SELECT throws_ok(
  $q$SELECT public.informar_valor_da_venda_da_entrada(
       'c0ff3e00-0000-4000-8000-0000000006a4', 100.00, NULL, 'x')$q$,
  '22023', 'sale_already_linked', 'D: negócio já ganho segue pelo caminho de correção');

SELECT throws_ok(
  $q$SELECT public.informar_valor_da_venda_da_entrada(
       'c0ff3e00-0000-4000-8000-0000000006a3', 100.00, NULL, 'x')$q$,
  '22023', 'entry_not_won', 'C: card em etapa aberta não tem venda a corrigir');

SELECT throws_ok(
  $q$SELECT public.informar_valor_da_venda_da_entrada(
       'c0ff3e00-0000-4000-8000-0000000006a2', 0, NULL, 'x')$q$,
  '22023', 'invalid_sale_value', 'valor zero é recusado');

SELECT set_config('request.jwt.claims',
  '{"sub":"c0ff3e00-0000-4000-8000-0000000000b2","role":"authenticated"}', true);
SELECT throws_ok(
  $q$SELECT public.informar_valor_da_venda_da_entrada(
       'c0ff3e00-0000-4000-8000-0000000006a3', 100.00, NULL, 'x')$q$,
  NULL, NULL, 'quem não é da org não escreve na receita dela');

SELECT * FROM finish();
ROLLBACK;
