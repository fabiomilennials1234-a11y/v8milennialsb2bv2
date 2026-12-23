-- supabase/tests/venda_avulsa_test.sql
--
-- Venda avulsa só por RPC: 20280131120000 (expand) + 20280131120100 (contract).
--
-- O #2569 gravava e lia venda avulsa direto em `deals`, com permissão e escopo
-- do vendedor conferidos só na tela. Aqui se prova que o banco decide:
--   GATE      flag da org liga todos os funis; config false desliga um;
--             funil alheio = access_denied
--   PERM      pipeline.move_cards para gravar
--   VENDEDOR  sem pipeline.view_all, só em nome próprio
--   VALIDA    nome, valor e data recusados no banco
--   REENVIO   mesmo id devolve a mesma venda; id alheio é conflito
--   LISTA     total/quantidade no banco, mês no fuso da org, escopo do vendedor
--   TRAVA     PostgREST não lê, não grava, não muda e não apaga venda avulsa
--   GRANTS    anon sem EXECUTE; helper privado sem EXECUTE para authenticated
--
-- Run: bash supabase/tests/run.sh
-- Roda inteiro em transação revertida.

BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap;
SELECT no_plan();

-- ===========================================================================
-- Fixtures
-- ===========================================================================
SET LOCAL role postgres;
SET LOCAL session_replication_role = replica;

INSERT INTO public.organizations (id, name, slug, timezone, feature_flags) VALUES
  ('a7a1ca00-0000-4000-8000-00000000000a', 'Org VA ligada', 'org-va-a', 'America/Sao_Paulo', '{"venda_avulsa": true}'),
  ('a7a1ca00-0000-4000-8000-00000000000b', 'Org VA desligada', 'org-va-b', 'America/Sao_Paulo', '{}')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.pipelines (id, organization_id, name, slug, config) VALUES
  -- f1 sem a chave: a flag da org basta (todos os funis, como no #2591).
  ('a7a1ca00-0000-4000-8000-0000000000f1', 'a7a1ca00-0000-4000-8000-00000000000a', 'Funil VA', 'funil-va', '{}'),
  ('a7a1ca00-0000-4000-8000-0000000000f2', 'a7a1ca00-0000-4000-8000-00000000000a', 'Funil desligado', 'funil-sem-va', '{"venda_avulsa": false}'),
  ('a7a1ca00-0000-4000-8000-0000000000f3', 'a7a1ca00-0000-4000-8000-00000000000b', 'Funil org B', 'funil-va-b', '{"venda_avulsa": true}');

INSERT INTO auth.users (
  id, email, encrypted_password, email_confirmed_at, raw_user_meta_data,
  created_at, updated_at, instance_id, aud, role,
  confirmation_token, recovery_token, email_change_token_new,
  email_change_token_current, reauthentication_token, phone_change_token,
  email_change, phone_change
)
SELECT u.id, u.email, '', now(), '{}'::jsonb, now(), now(),
       '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       '', '', '', '', '', '', '', ''
  FROM (VALUES
    ('a7a1ca00-0000-4000-8000-0000000000a1'::uuid, 'va-admin@test.local'),
    ('a7a1ca00-0000-4000-8000-0000000000a2'::uuid, 'va-restrito@test.local'),
    ('a7a1ca00-0000-4000-8000-0000000000a3'::uuid, 'va-sem-mover@test.local'),
    ('a7a1ca00-0000-4000-8000-0000000000a4'::uuid, 'va-outra-org@test.local')
  ) AS u(id, email)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.team_members (id, organization_id, user_id, name, role, is_active) VALUES
  ('a7a1ca00-0000-4000-8000-0000000001a1', 'a7a1ca00-0000-4000-8000-00000000000a', 'a7a1ca00-0000-4000-8000-0000000000a1', 'Admin VA', 'admin', true),
  ('a7a1ca00-0000-4000-8000-0000000001a2', 'a7a1ca00-0000-4000-8000-00000000000a', 'a7a1ca00-0000-4000-8000-0000000000a2', 'Vendedor restrito', 'member', true),
  ('a7a1ca00-0000-4000-8000-0000000001a3', 'a7a1ca00-0000-4000-8000-00000000000a', 'a7a1ca00-0000-4000-8000-0000000000a3', 'Sem mover card', 'member', true),
  ('a7a1ca00-0000-4000-8000-0000000001a4', 'a7a1ca00-0000-4000-8000-00000000000b', 'a7a1ca00-0000-4000-8000-0000000000a4', 'Admin org B', 'admin', true),
  ('a7a1ca00-0000-4000-8000-0000000001a5', 'a7a1ca00-0000-4000-8000-00000000000a', NULL, 'Inativo', 'member', false),
  ('a7a1ca00-0000-4000-8000-0000000001a6', 'a7a1ca00-0000-4000-8000-00000000000b', NULL, 'Vendedor org B', 'member', true)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.member_feature_permissions (team_member_id, organization_id, feature_key, enabled) VALUES
  ('a7a1ca00-0000-4000-8000-0000000001a2', 'a7a1ca00-0000-4000-8000-00000000000a', 'pipeline.view_all', false),
  ('a7a1ca00-0000-4000-8000-0000000001a3', 'a7a1ca00-0000-4000-8000-00000000000a', 'pipeline.move_cards', false);

INSERT INTO public.leads (id, organization_id, name) VALUES
  ('a7a1ca00-0000-4000-8000-00000000001e', 'a7a1ca00-0000-4000-8000-00000000000a', 'Lead VA');

-- Negócio comum (com lead): controle positivo da trava.
INSERT INTO public.deals (id, organization_id, source_lead_id, title, value, source) VALUES
  ('a7a1ca00-0000-4000-8000-0000000000c1', 'a7a1ca00-0000-4000-8000-00000000000a',
   'a7a1ca00-0000-4000-8000-00000000001e', 'Negócio comum', 50, 'human');

-- Duas vendas avulsas na virada do mês, gravadas direto (como o backfill):
--   F1 = dia 1 às 01:00 em São Paulo (04:00 UTC) → mês corrente
--   F2 = dia 1 às 02:00 UTC = véspera às 23:00 em São Paulo → mês anterior
INSERT INTO public.deals (id, organization_id, title, value, currency, owner_id, source,
                          won, outcome, closed_at, outcome_at, outcome_source, metadata)
SELECT v.id, 'a7a1ca00-0000-4000-8000-00000000000a', v.title, v.value, 'BRL',
       'a7a1ca00-0000-4000-8000-0000000001a1', 'import', true, 'won', v.closed_at, v.closed_at, 'backfill',
       '{"venda_avulsa": true, "pipeline_id": "a7a1ca00-0000-4000-8000-0000000000f1"}'::jsonb
  FROM (VALUES
    ('a7a1ca00-0000-4000-8000-0000000000e1'::uuid, 'F1 início do mês', 100.00::numeric,
     (date_trunc('month', (now() AT TIME ZONE 'America/Sao_Paulo')) + time '01:00') AT TIME ZONE 'America/Sao_Paulo'),
    ('a7a1ca00-0000-4000-8000-0000000000e2'::uuid, 'F2 véspera', 200.00::numeric,
     (date_trunc('month', (now() AT TIME ZONE 'America/Sao_Paulo')) + time '02:00') AT TIME ZONE 'UTC')
  ) AS v(id, title, value, closed_at);

SET LOCAL session_replication_role = origin;

SELECT isnt_empty(
  $$ SELECT 1 FROM public.feature_permissions WHERE key IN ('pipeline.move_cards', 'pipeline.view_all') $$,
  '(FIXTURE) catálogo de permissões tem as chaves usadas');

-- ===========================================================================
-- GATE
-- ===========================================================================
SET LOCAL role authenticated;

SELECT set_config('request.jwt.claims', '{"sub":"a7a1ca00-0000-4000-8000-0000000000a4","role":"authenticated"}', true);

SELECT throws_ok(
  $$ SELECT public.registrar_venda_avulsa('a7a1ca00-0000-4000-8000-0000000000f1', gen_random_uuid(),
       'Venda', 10, (now() AT TIME ZONE 'America/Sao_Paulo')::date) $$,
  '42501', 'access_denied', '(GATE) membro de outra org não grava no funil alheio');

SELECT throws_ok(
  $$ SELECT public.listar_vendas_avulsas('a7a1ca00-0000-4000-8000-0000000000f1', current_date) $$,
  '42501', 'access_denied', '(GATE) membro de outra org não lista o funil alheio');

SELECT throws_ok(
  $$ SELECT public.registrar_venda_avulsa('a7a1ca00-0000-4000-8000-0000000000f3', gen_random_uuid(),
       'Venda', 10, (now() AT TIME ZONE 'America/Sao_Paulo')::date) $$,
  '42501', 'feature_disabled', '(GATE) org sem a flag é recusada, mesmo com o funil marcado');

SELECT set_config('request.jwt.claims', '{"sub":"a7a1ca00-0000-4000-8000-0000000000a1","role":"authenticated"}', true);

SELECT throws_ok(
  $$ SELECT public.registrar_venda_avulsa('a7a1ca00-0000-4000-8000-0000000000f2', gen_random_uuid(),
       'Venda', 10, (now() AT TIME ZONE 'America/Sao_Paulo')::date) $$,
  '42501', 'feature_disabled', '(GATE) org com a flag, funil desligado (config false) é recusado');

SELECT throws_ok(
  $$ SELECT public.registrar_venda_avulsa('a7a1ca00-0000-4000-8000-0000000000ff', gen_random_uuid(),
       'Venda', 10, (now() AT TIME ZONE 'America/Sao_Paulo')::date) $$,
  '42501', 'access_denied', '(GATE) funil inexistente responde igual a funil alheio');

-- ===========================================================================
-- PERM
-- ===========================================================================
SELECT set_config('request.jwt.claims', '{"sub":"a7a1ca00-0000-4000-8000-0000000000a3","role":"authenticated"}', true);

SELECT throws_ok(
  $$ SELECT public.registrar_venda_avulsa('a7a1ca00-0000-4000-8000-0000000000f1', gen_random_uuid(),
       'Venda', 10, (now() AT TIME ZONE 'America/Sao_Paulo')::date) $$,
  '42501', 'access_denied', '(PERM) sem pipeline.move_cards não grava');

SELECT lives_ok(
  $$ SELECT public.listar_vendas_avulsas('a7a1ca00-0000-4000-8000-0000000000f1', current_date) $$,
  '(PERM) sem pipeline.move_cards ainda consulta');

-- ===========================================================================
-- VALIDA (admin)
-- ===========================================================================
SELECT set_config('request.jwt.claims', '{"sub":"a7a1ca00-0000-4000-8000-0000000000a1","role":"authenticated"}', true);

SELECT throws_ok(
  $$ SELECT public.registrar_venda_avulsa('a7a1ca00-0000-4000-8000-0000000000f1', gen_random_uuid(),
       '   ', 10, (now() AT TIME ZONE 'America/Sao_Paulo')::date) $$,
  '22023', 'invalid_sale_title', '(VALIDA) nome em branco');

SELECT throws_ok(
  $$ SELECT public.registrar_venda_avulsa('a7a1ca00-0000-4000-8000-0000000000f1', gen_random_uuid(),
       repeat('x', 161), 10, (now() AT TIME ZONE 'America/Sao_Paulo')::date) $$,
  '22023', 'invalid_sale_title', '(VALIDA) nome acima de 160 caracteres');

SELECT throws_ok(
  $$ SELECT public.registrar_venda_avulsa('a7a1ca00-0000-4000-8000-0000000000f1', gen_random_uuid(),
       'Venda', 0, (now() AT TIME ZONE 'America/Sao_Paulo')::date) $$,
  '22023', 'invalid_sale_value', '(VALIDA) valor zero');

SELECT throws_ok(
  $$ SELECT public.registrar_venda_avulsa('a7a1ca00-0000-4000-8000-0000000000f1', gen_random_uuid(),
       'Venda', 10.005, (now() AT TIME ZONE 'America/Sao_Paulo')::date) $$,
  '22023', 'invalid_sale_value', '(VALIDA) valor com três casas');

SELECT throws_ok(
  $$ SELECT public.registrar_venda_avulsa('a7a1ca00-0000-4000-8000-0000000000f1', gen_random_uuid(),
       'Venda', 10, (now() AT TIME ZONE 'America/Sao_Paulo')::date + 1) $$,
  '22023', 'invalid_sale_date', '(VALIDA) data futura no fuso da org');

SELECT throws_ok(
  $$ SELECT public.registrar_venda_avulsa('a7a1ca00-0000-4000-8000-0000000000f1', NULL,
       'Venda', 10, (now() AT TIME ZONE 'America/Sao_Paulo')::date) $$,
  '22023', 'invalid_request', '(VALIDA) sem id do formulário');

-- ===========================================================================
-- VENDEDOR
-- ===========================================================================
SELECT throws_ok(
  $$ SELECT public.registrar_venda_avulsa('a7a1ca00-0000-4000-8000-0000000000f1', gen_random_uuid(),
       'Venda', 10, (now() AT TIME ZONE 'America/Sao_Paulo')::date, 'a7a1ca00-0000-4000-8000-0000000001a5') $$,
  '22023', 'invalid_seller', '(VENDEDOR) membro inativo não vira vendedor');

SELECT throws_ok(
  $$ SELECT public.registrar_venda_avulsa('a7a1ca00-0000-4000-8000-0000000000f1', gen_random_uuid(),
       'Venda', 10, (now() AT TIME ZONE 'America/Sao_Paulo')::date, 'a7a1ca00-0000-4000-8000-0000000001a6') $$,
  '22023', 'invalid_seller', '(VENDEDOR) membro de outra org não vira vendedor');

SELECT lives_ok(
  $$ SELECT public.registrar_venda_avulsa('a7a1ca00-0000-4000-8000-0000000000f1', 'a7a1ca00-0000-4000-8000-0000000000d1',
       '  Balcão sem vendedor  ', 20, (now() AT TIME ZONE 'America/Sao_Paulo')::date) $$,
  '(VENDEDOR) quem vê o time grava sem vendedor');

SELECT lives_ok(
  $$ SELECT public.registrar_venda_avulsa('a7a1ca00-0000-4000-8000-0000000000f1', 'a7a1ca00-0000-4000-8000-0000000000d2',
       'Balcão para o restrito', 30, (now() AT TIME ZONE 'America/Sao_Paulo')::date, 'a7a1ca00-0000-4000-8000-0000000001a2') $$,
  '(VENDEDOR) quem vê o time escolhe outro vendedor');

SELECT set_config('request.jwt.claims', '{"sub":"a7a1ca00-0000-4000-8000-0000000000a2","role":"authenticated"}', true);

SELECT throws_ok(
  $$ SELECT public.registrar_venda_avulsa('a7a1ca00-0000-4000-8000-0000000000f1', gen_random_uuid(),
       'Venda', 10, (now() AT TIME ZONE 'America/Sao_Paulo')::date, 'a7a1ca00-0000-4000-8000-0000000001a1') $$,
  '42501', 'invalid_seller', '(VENDEDOR) sem pipeline.view_all não lança no nome de outro');

SELECT lives_ok(
  $$ SELECT public.registrar_venda_avulsa('a7a1ca00-0000-4000-8000-0000000000f1', 'a7a1ca00-0000-4000-8000-0000000000d3',
       'Balcão do restrito', 10, (now() AT TIME ZONE 'America/Sao_Paulo')::date) $$,
  '(VENDEDOR) sem pipeline.view_all lança em nome próprio');

-- ===========================================================================
-- REENVIO
-- ===========================================================================
SELECT throws_ok(
  $$ SELECT public.registrar_venda_avulsa('a7a1ca00-0000-4000-8000-0000000000f1', 'a7a1ca00-0000-4000-8000-0000000000d1',
       'Balcão sem vendedor', 20, (now() AT TIME ZONE 'America/Sao_Paulo')::date) $$,
  'PT409', 'request_conflict', '(REENVIO) id gravado por outra pessoa não é reenvio');

SELECT set_config('request.jwt.claims', '{"sub":"a7a1ca00-0000-4000-8000-0000000000a1","role":"authenticated"}', true);

SELECT is(
  public.registrar_venda_avulsa('a7a1ca00-0000-4000-8000-0000000000f1', 'a7a1ca00-0000-4000-8000-0000000000d1',
    'Balcão sem vendedor', 20, (now() AT TIME ZONE 'America/Sao_Paulo')::date) ->> 'replay',
  'true', '(REENVIO) mesmo id do mesmo autor devolve a venda gravada');

SELECT throws_ok(
  $$ SELECT public.registrar_venda_avulsa('a7a1ca00-0000-4000-8000-0000000000f1', 'a7a1ca00-0000-4000-8000-0000000000c1',
       'Venda', 10, (now() AT TIME ZONE 'America/Sao_Paulo')::date) $$,
  'PT409', 'request_conflict', '(REENVIO) id de negócio comum não é reenvio');

-- ===========================================================================
-- Formato gravado (fora da RLS: o que se confere é a escrita da RPC)
-- ===========================================================================
RESET ROLE;

SELECT is(
  (SELECT count(*)::int FROM public.deals WHERE id = 'a7a1ca00-0000-4000-8000-0000000000d1'),
  1, '(REENVIO) o reenvio não duplica');

SELECT row_eq(
  $$ SELECT title, value, owner_id, source_lead_id, source, outcome, won, outcome_source,
            created_by, metadata, closed_at, outcome_at
       FROM public.deals WHERE id = 'a7a1ca00-0000-4000-8000-0000000000d1' $$,
  ROW('Balcão sem vendedor'::text, 20::numeric, NULL::uuid, NULL::uuid, 'human'::text, 'won'::text, true,
      'ui'::text, 'a7a1ca00-0000-4000-8000-0000000000a1'::uuid,
      '{"venda_avulsa": true, "pipeline_id": "a7a1ca00-0000-4000-8000-0000000000f1"}'::jsonb,
      ((now() AT TIME ZONE 'America/Sao_Paulo')::date + time '12:00') AT TIME ZONE 'America/Sao_Paulo',
      ((now() AT TIME ZONE 'America/Sao_Paulo')::date + time '12:00') AT TIME ZONE 'America/Sao_Paulo'),
  '(FORMATO) ganho, sem lead, nome aparado, meio-dia no fuso da org, autor = quem lançou');

SELECT is(
  (SELECT owner_id FROM public.deals WHERE id = 'a7a1ca00-0000-4000-8000-0000000000d3'),
  'a7a1ca00-0000-4000-8000-0000000001a2'::uuid, '(VENDEDOR) a venda do restrito fica com ele');

SELECT is(
  (SELECT count(*)::int FROM public.sale_events WHERE deal_id IN (
     'a7a1ca00-0000-4000-8000-0000000000d1', 'a7a1ca00-0000-4000-8000-0000000000d2', 'a7a1ca00-0000-4000-8000-0000000000d3'))
  + (SELECT count(*)::int FROM public.pipeline_entries WHERE deal_id IN (
     'a7a1ca00-0000-4000-8000-0000000000d1', 'a7a1ca00-0000-4000-8000-0000000000d2', 'a7a1ca00-0000-4000-8000-0000000000d3')),
  0, '(FORMATO) fora do caderno e de qualquer funil');

-- ===========================================================================
-- LISTA
-- Mês corrente da org A: d1 (20, sem vendedor) + d2 (30, restrito)
-- + d3 (10, restrito) + F1 (100, admin) = 4 vendas, R$ 160. F2 é do mês anterior.
-- ===========================================================================
SET LOCAL role authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"a7a1ca00-0000-4000-8000-0000000000a1","role":"authenticated"}', true);

SELECT is(
  public.listar_vendas_avulsas('a7a1ca00-0000-4000-8000-0000000000f1', (now() AT TIME ZONE 'America/Sao_Paulo')::date)
    - 'vendas',
  '{"total": 160.00, "quantidade": 4}'::jsonb, '(LISTA) total e quantidade do mês no fuso da org');

SELECT is(
  (SELECT array_agg(v ->> 'id' ORDER BY ord) FROM jsonb_array_elements(
     public.listar_vendas_avulsas('a7a1ca00-0000-4000-8000-0000000000f1',
       ((now() AT TIME ZONE 'America/Sao_Paulo')::date - interval '1 month')::date) -> 'vendas')
     WITH ORDINALITY AS t(v, ord)),
  ARRAY['a7a1ca00-0000-4000-8000-0000000000e2'], '(LISTA) 23:00 da véspera em SP cai no mês anterior');

SELECT is(
  public.listar_vendas_avulsas('a7a1ca00-0000-4000-8000-0000000000f1', (now() AT TIME ZONE 'America/Sao_Paulo')::date,
    NULL, true) - 'vendas',
  '{"total": 20.00, "quantidade": 1}'::jsonb, '(LISTA) filtro sem vendedor');

SELECT is(
  public.listar_vendas_avulsas('a7a1ca00-0000-4000-8000-0000000000f1', (now() AT TIME ZONE 'America/Sao_Paulo')::date,
    'a7a1ca00-0000-4000-8000-0000000001a2') - 'vendas',
  '{"total": 40.00, "quantidade": 2}'::jsonb, '(LISTA) filtro por vendedor');

SELECT set_config('request.jwt.claims', '{"sub":"a7a1ca00-0000-4000-8000-0000000000a2","role":"authenticated"}', true);

SELECT is(
  public.listar_vendas_avulsas('a7a1ca00-0000-4000-8000-0000000000f1', (now() AT TIME ZONE 'America/Sao_Paulo')::date,
    'a7a1ca00-0000-4000-8000-0000000001a1') - 'vendas',
  '{"total": 40.00, "quantidade": 2}'::jsonb, '(LISTA) sem pipeline.view_all só as próprias, mesmo pedindo outro vendedor');

-- ===========================================================================
-- TRAVA (contract): PostgREST não alcança venda avulsa
-- ===========================================================================
SELECT set_config('request.jwt.claims', '{"sub":"a7a1ca00-0000-4000-8000-0000000000a1","role":"authenticated"}', true);

SELECT is(
  (SELECT count(*)::int FROM public.deals
    WHERE organization_id = 'a7a1ca00-0000-4000-8000-00000000000a' AND metadata ->> 'venda_avulsa' = 'true'),
  0, '(TRAVA) leitura direta não vê venda avulsa');

SELECT is(
  (SELECT count(*)::int FROM public.deals WHERE id = 'a7a1ca00-0000-4000-8000-0000000000c1'),
  1, '(TRAVA) controle: negócio comum segue visível');

SELECT throws_ok(
  $$ INSERT INTO public.deals (id, organization_id, title, value, source, outcome, won, metadata)
     VALUES (gen_random_uuid(), 'a7a1ca00-0000-4000-8000-00000000000a', 'Direto', 10, 'human', 'won', true,
             '{"venda_avulsa": true, "pipeline_id": "a7a1ca00-0000-4000-8000-0000000000f1"}') $$,
  '42501', NULL, '(TRAVA) gravação direta de venda avulsa é recusada');

SELECT lives_ok(
  $$ INSERT INTO public.deals (id, organization_id, source_lead_id, title, source)
     VALUES (gen_random_uuid(), 'a7a1ca00-0000-4000-8000-00000000000a',
             'a7a1ca00-0000-4000-8000-00000000001e', 'Comum direto', 'human') $$,
  '(TRAVA) controle: negócio comum segue gravável direto');

SELECT throws_ok(
  $$ UPDATE public.deals SET metadata = '{"venda_avulsa": true}' WHERE id = 'a7a1ca00-0000-4000-8000-0000000000c1' $$,
  '42501', NULL, '(TRAVA) negócio comum não vira venda avulsa por fora');

SELECT lives_ok(
  $$ UPDATE public.deals SET value = 1 WHERE id = 'a7a1ca00-0000-4000-8000-0000000000d1' $$,
  '(TRAVA) update direto em venda avulsa não falha, só não alcança a linha');

SELECT lives_ok(
  $$ DELETE FROM public.deals WHERE id = 'a7a1ca00-0000-4000-8000-0000000000d2' $$,
  '(TRAVA) delete direto em venda avulsa não falha, só não alcança a linha');

RESET ROLE;

SELECT row_eq(
  $$ SELECT value, deleted_at FROM public.deals WHERE id = 'a7a1ca00-0000-4000-8000-0000000000d1' $$,
  ROW(20::numeric, NULL::timestamptz), '(TRAVA) o update direto não mudou a venda avulsa');

SELECT is(
  (SELECT count(*)::int FROM public.deals WHERE id = 'a7a1ca00-0000-4000-8000-0000000000d2'),
  1, '(TRAVA) o delete direto não apagou a venda avulsa');

-- ===========================================================================
-- GRANTS
-- ===========================================================================
SELECT ok(
  NOT has_function_privilege('anon', 'public.registrar_venda_avulsa(uuid,uuid,text,numeric,date,uuid)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.listar_vendas_avulsas(uuid,date,uuid,boolean)', 'EXECUTE'),
  '(GRANTS) anon não executa as RPCs');

SELECT ok(
  has_function_privilege('authenticated', 'public.registrar_venda_avulsa(uuid,uuid,text,numeric,date,uuid)', 'EXECUTE')
  AND has_function_privilege('authenticated', 'public.listar_vendas_avulsas(uuid,date,uuid,boolean)', 'EXECUTE'),
  '(GRANTS) authenticated executa as RPCs');

SELECT ok(
  NOT has_function_privilege('authenticated', 'private.venda_avulsa_org_do_funil(uuid)', 'EXECUTE'),
  '(GRANTS) o gate privado não é chamável por authenticated');

SELECT * FROM finish();
ROLLBACK;
