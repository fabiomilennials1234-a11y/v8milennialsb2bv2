-- supabase/tests/modelos_de_funil_master_test.sql
--
-- Modelos de funil aplicados por master (migration 20280224123000).
--
--   (GR) anon/PUBLIC sem EXECUTE na RPC; authenticated com.
--   (NM) não-master: RPC dá 42501; tabelas de modelo não devolvem linha.
--   (MA) master aplica Opala/com_reuniao: 4 funis, etapas na ordem, roles.
--   (ID) rodar de novo não duplica: 0 criados, 4 pulados.
--   (SV) Opala/sem_reuniao numa org já com 2 dos funis: cria só o que falta.
--   (LK) Mustang/por_mensagem: Propostas -> Vendas liga pipeline E etapa.
--        Mustang/por_reuniao: nenhum link pendurado.
--   (CH) Charger/padrao e Maverick/padrao: funis, etapas e roles do board.
--   (CA) catálogo: 4 modelos, 6 variações, 14 funis; Mustang sem as variações antigas.
--   (XO) org inexistente e variação inexistente: P0002.
--
-- Roda em transação revertida. Fixtures: prefixo f0d3e100.

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap;

SELECT no_plan();

SET LOCAL role postgres;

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
    ('f0d3e100-0001-0000-0000-000000000001'::uuid, 'membro-mf@test.local'),
    ('f0d3e100-0002-0000-0000-000000000001'::uuid, 'master-mf@test.local')
  ) AS u(id, email)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.master_users (id, user_id, is_active, permissions)
VALUES ('f0d3e100-9999-0000-0000-000000000001', 'f0d3e100-0002-0000-0000-000000000001', true, '{"all": true}')
ON CONFLICT (user_id) DO UPDATE SET is_active = true;

INSERT INTO public.organizations (id, name, slug, timezone) VALUES
  ('f0d3e100-aaaa-0000-0000-000000000001', 'Org MF A', 'org-mf-a', 'America/Sao_Paulo'),
  ('f0d3e100-bbbb-0000-0000-000000000001', 'Org MF B', 'org-mf-b', 'America/Sao_Paulo'),
  ('f0d3e100-cccc-0000-0000-000000000001', 'Org MF C', 'org-mf-c', 'America/Sao_Paulo'),
  ('f0d3e100-dddd-0000-0000-000000000001', 'Org MF D', 'org-mf-d', 'America/Sao_Paulo'),
  ('f0d3e100-eeee-0000-0000-000000000002', 'Org MF E', 'org-mf-e', 'America/Sao_Paulo'),
  ('f0d3e100-ffff-0000-0000-000000000002', 'Org MF F', 'org-mf-f', 'America/Sao_Paulo')
ON CONFLICT (id) DO NOTHING;

-- ---------------------------------------------------------------------------
-- (GR) grants — fonte da verdade: proacl
-- ---------------------------------------------------------------------------
SELECT ok(
  NOT has_function_privilege('anon', 'public.master_aplicar_modelo_de_funil(uuid,text,text)', 'EXECUTE'),
  '(GR) anon sem EXECUTE');
SELECT ok(
  has_function_privilege('authenticated', 'public.master_aplicar_modelo_de_funil(uuid,text,text)', 'EXECUTE'),
  '(GR) authenticated com EXECUTE (o gate é is_master_user)');

-- ---------------------------------------------------------------------------
-- (NM) não-master
-- ---------------------------------------------------------------------------
SET LOCAL role authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"f0d3e100-0001-0000-0000-000000000001","role":"authenticated"}', true);

SELECT throws_ok(
  $$ SELECT public.master_aplicar_modelo_de_funil('f0d3e100-aaaa-0000-0000-000000000001', 'opala', 'com_reuniao') $$,
  '42501', NULL, '(NM) membro não aplica modelo');
SELECT is((SELECT count(*)::int FROM public.funnel_models), 0, '(NM) membro não lê modelos (RLS)');
SELECT is((SELECT count(*)::int FROM public.funnel_model_pipelines), 0, '(NM) membro não lê funis do modelo');

-- ---------------------------------------------------------------------------
-- (MA) master aplica Opala/com_reuniao
-- ---------------------------------------------------------------------------
SELECT set_config('request.jwt.claims',
  '{"sub":"f0d3e100-0002-0000-0000-000000000001","role":"authenticated"}', true);

SELECT is(
  jsonb_array_length(public.master_aplicar_modelo_de_funil(
    'f0d3e100-aaaa-0000-0000-000000000001', 'opala', 'com_reuniao') -> 'created'),
  4, '(MA) 4 funis criados');

SELECT is(
  (SELECT count(*)::int FROM public.pipelines
    WHERE organization_id = 'f0d3e100-aaaa-0000-0000-000000000001' AND type = 'custom' AND is_active
      AND slug LIKE 'opala-%'),
  4, '(MA) 4 funis custom ativos na org');

SELECT is(
  (SELECT string_agg(s.stage_key, ',' ORDER BY s.position)
     FROM public.pipeline_stages s JOIN public.pipelines p ON p.id = s.pipeline_id
    WHERE p.organization_id = 'f0d3e100-aaaa-0000-0000-000000000001'
      AND p.slug = 'opala-marcando-entrevista'),
  'novo_representante,abordado,marcando_entrevista,entrevista_marcada,perdido_desqualificado,futuro,sem_resposta',
  '(MA) etapas do Marcando Entrevista na ordem do modelo');

SELECT is(
  (SELECT s.stage_role::text FROM public.pipeline_stages s JOIN public.pipelines p ON p.id = s.pipeline_id
    WHERE p.organization_id = 'f0d3e100-aaaa-0000-0000-000000000001'
      AND p.slug = 'opala-marcando-entrevista' AND s.stage_key = 'entrevista_marcada'),
  'meeting_booked', '(MA) role meeting_booked preservado');

SELECT is(
  (SELECT count(*)::int FROM public.pipeline_stages s JOIN public.pipelines p ON p.id = s.pipeline_id
    WHERE p.organization_id = 'f0d3e100-aaaa-0000-0000-000000000001' AND p.slug LIKE 'opala-%'
      AND s.is_final_negative AND s.stage_role <> 'lost'),
  0, '(MA) toda etapa final negativa tem role lost');

-- ---------------------------------------------------------------------------
-- (ID) idempotência
-- ---------------------------------------------------------------------------
SELECT is(
  public.master_aplicar_modelo_de_funil('f0d3e100-aaaa-0000-0000-000000000001', 'opala', 'com_reuniao') -> 'created',
  '[]'::jsonb, '(ID) segunda aplicação não cria nada');
SELECT is(
  jsonb_array_length(public.master_aplicar_modelo_de_funil(
    'f0d3e100-aaaa-0000-0000-000000000001', 'opala', 'com_reuniao') -> 'skipped'),
  4, '(ID) os 4 aparecem como pulados');
SELECT is(
  (SELECT count(*)::int FROM public.pipelines WHERE organization_id = 'f0d3e100-aaaa-0000-0000-000000000001' AND (slug LIKE 'opala-%' OR slug LIKE 'mustang-%')),
  4, '(ID) continua com 4 funis');

-- ---------------------------------------------------------------------------
-- (SV) org com parte dos funis: cria só o que falta
-- ---------------------------------------------------------------------------
SELECT public.master_aplicar_modelo_de_funil('f0d3e100-bbbb-0000-0000-000000000001', 'opala', 'sem_reuniao');
SELECT is(
  (SELECT count(*)::int FROM public.pipelines WHERE organization_id = 'f0d3e100-bbbb-0000-0000-000000000001' AND (slug LIKE 'opala-%' OR slug LIKE 'mustang-%')),
  2, '(SV) sem_reuniao cria 2 funis');
SELECT is(
  jsonb_array_length(public.master_aplicar_modelo_de_funil(
    'f0d3e100-bbbb-0000-0000-000000000001', 'opala', 'com_reuniao') -> 'created'),
  2, '(SV) com_reuniao em cima cria só os 2 que faltam');

-- ---------------------------------------------------------------------------
-- (LK) links entre funis
-- ---------------------------------------------------------------------------
SELECT public.master_aplicar_modelo_de_funil('f0d3e100-cccc-0000-0000-000000000001', 'mustang', 'por_mensagem');
SELECT is(
  (SELECT count(*)::int FROM public.pipelines WHERE organization_id = 'f0d3e100-cccc-0000-0000-000000000001' AND (slug LIKE 'opala-%' OR slug LIKE 'mustang-%')),
  3, '(LK) Mustang por mensagem cria 3 funis');
SELECT ok(
  EXISTS (
    SELECT 1
      FROM public.pipeline_stages s
      JOIN public.pipelines p  ON p.id = s.pipeline_id AND p.slug = 'mustang-propostas'
      JOIN public.pipelines tp ON tp.id = s.target_pipeline_id AND tp.slug = 'mustang-vendas'
      JOIN public.pipeline_stages ts ON ts.id = s.target_stage_id
                                    AND ts.pipeline_id = tp.id AND ts.stage_key = 'negociando_frio'
     WHERE s.organization_id = 'f0d3e100-cccc-0000-0000-000000000001'
       AND s.stage_key = 'proposta_enviada'),
  '(LK) Proposta Enviada aponta para Vendas / Negociando Frio (funil e etapa)');

SELECT public.master_aplicar_modelo_de_funil('f0d3e100-dddd-0000-0000-000000000001', 'mustang', 'por_reuniao');
SELECT is(
  (SELECT count(*)::int FROM public.pipelines WHERE organization_id = 'f0d3e100-dddd-0000-0000-000000000001' AND (slug LIKE 'opala-%' OR slug LIKE 'mustang-%')),
  4, '(LK) por reunião cria 4 funis');
SELECT is(
  (SELECT count(*)::int FROM public.pipeline_stages
    WHERE organization_id = 'f0d3e100-dddd-0000-0000-000000000001' AND target_pipeline_id IS NOT NULL),
  0, '(LK) por reunião não tem link pendurado');

-- ---------------------------------------------------------------------------
-- (CH) Charger e Maverick
-- ---------------------------------------------------------------------------
SELECT public.master_aplicar_modelo_de_funil('f0d3e100-eeee-0000-0000-000000000002', 'charger', 'padrao');
SELECT is(
  (SELECT string_agg(p.slug, ',' ORDER BY p.display_order) FROM public.pipelines p
    WHERE p.organization_id = 'f0d3e100-eeee-0000-0000-000000000002' AND p.slug LIKE 'charger-%'),
  'charger-reunioes,charger-vendas,charger-carteira', '(CH) Charger cria os 3 funis na ordem');
SELECT is(
  (SELECT s.stage_role::text FROM public.pipeline_stages s JOIN public.pipelines p ON p.id = s.pipeline_id
    WHERE p.organization_id = 'f0d3e100-eeee-0000-0000-000000000002'
      AND p.slug = 'charger-reunioes' AND s.stage_key = 'reuniao_comparecida'),
  'meeting_held', '(CH) role meeting_held preservado');
SELECT is(
  (SELECT count(*)::int FROM public.pipeline_stages s JOIN public.pipelines p ON p.id = s.pipeline_id
    WHERE p.organization_id = 'f0d3e100-eeee-0000-0000-000000000002' AND p.slug LIKE 'charger-%'),
  15, '(CH) Charger tem 15 etapas (4+5+6)');

SELECT public.master_aplicar_modelo_de_funil('f0d3e100-ffff-0000-0000-000000000002', 'maverick', 'padrao');
SELECT is(
  (SELECT string_agg(p.slug, ',' ORDER BY p.display_order) FROM public.pipelines p
    WHERE p.organization_id = 'f0d3e100-ffff-0000-0000-000000000002' AND p.slug LIKE 'maverick-%'),
  'maverick-pos-venda,maverick-carteira', '(CH) Maverick cria os 2 funis na ordem');
SELECT is(
  (SELECT count(*)::int FROM public.pipeline_stages s JOIN public.pipelines p ON p.id = s.pipeline_id
    WHERE p.organization_id = 'f0d3e100-ffff-0000-0000-000000000002' AND p.slug LIKE 'maverick-%'),
  8, '(CH) Maverick tem 8 etapas (4+4)');

-- ---------------------------------------------------------------------------
-- (CA) catálogo
-- ---------------------------------------------------------------------------
SELECT is((SELECT count(*)::int FROM public.funnel_models), 4, '(CA) 4 modelos');
SELECT is((SELECT count(*)::int FROM public.funnel_model_variants), 6, '(CA) 6 variações');
SELECT is((SELECT count(*)::int FROM public.funnel_model_pipelines), 14, '(CA) 14 funis de modelo');
SELECT is(
  (SELECT string_agg(key, ',' ORDER BY position) FROM public.funnel_model_variants WHERE model_key = 'mustang'),
  'por_reuniao,por_mensagem', '(CA) Mustang só tem as variações por tipo de venda');
SELECT is(
  (SELECT count(*)::int FROM public.funnel_model_variants v
    WHERE EXISTS (SELECT 1 FROM unnest(v.pipeline_keys) k
                   WHERE NOT EXISTS (SELECT 1 FROM public.funnel_model_pipelines p
                                      WHERE p.model_key = v.model_key AND p.key = k))),
  0, '(CA) toda variação aponta só para funis que existem no modelo');

-- ---------------------------------------------------------------------------
-- (XO) entradas inválidas
-- ---------------------------------------------------------------------------
SELECT throws_ok(
  $$ SELECT public.master_aplicar_modelo_de_funil('f0d3e100-eeee-0000-0000-000000000001', 'opala', 'com_reuniao') $$,
  'P0002', NULL, '(XO) org inexistente');
SELECT throws_ok(
  $$ SELECT public.master_aplicar_modelo_de_funil('f0d3e100-aaaa-0000-0000-000000000001', 'opala', 'nao_existe') $$,
  'P0002', NULL, '(XO) variação inexistente');

SELECT * FROM finish();
ROLLBACK;
