-- supabase/tests/funil_qualificados_historico_test.sql
--
-- Histórico de qualificados por etapa com transição automática
-- (migration 20280220000000_funil_qualificados_historico.sql).
--
--   (CT) contagem hoje/semana/mês/total, no fuso da org, leads DISTINTOS
--   (DU) o salto que segue a entrada do mesmo card não conta duas vezes
--   (SA) salto direto, sem evento de entrada, também conta
--   (RE) o mesmo lead qualificado duas vezes conta 1 e aparece com vezes = 2
--   (EX) lead excluído e etapa SEM transição automática não entram
--   (LI) lista: 1 por lead, mais recente primeiro, onde o lead está agora, responsável
--   (PG) filtro de período e paginação (total vem inteiro)
--   (IS) outra org não vê nada, e o parâmetro de org não fura a RLS
--   (SG) INVOKER; anon sem EXECUTE; authenticated com EXECUTE
--
-- Persona: admin da org A. Roda inteiro em transação revertida.

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap;

SELECT plan(25);

SET LOCAL role postgres;
SET LOCAL session_replication_role = replica;

INSERT INTO public.organizations (id, name, slug, timezone) VALUES
  ('9a1a0001-0000-4000-8000-00000000000a', 'Org QH A', 'org-qh-a', 'America/Sao_Paulo'),
  ('9a1a0001-0000-4000-8000-00000000000b', 'Org QH B', 'org-qh-b', 'America/Sao_Paulo')
ON CONFLICT (id) DO NOTHING;

INSERT INTO auth.users (
  id, email, encrypted_password, email_confirmed_at, raw_user_meta_data,
  created_at, updated_at, instance_id, aud, role,
  confirmation_token, recovery_token, email_change_token_new,
  email_change_token_current, reauthentication_token, phone_change_token,
  email_change, phone_change
)
SELECT u.id::uuid, u.email, '', now(), '{}'::jsonb, now(), now(),
       '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       '', '', '', '', '', '', '', ''
  FROM (VALUES
    ('9a1a0001-0000-4000-8000-0000000000a1', 'qh-admin-a@test.local'),
    ('9a1a0001-0000-4000-8000-0000000000b1', 'qh-admin-b@test.local')
  ) AS u(id, email)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.team_members (id, organization_id, user_id, name, role, is_active) VALUES
  ('9a1a0001-0000-4000-8000-0000000001a1', '9a1a0001-0000-4000-8000-00000000000a', '9a1a0001-0000-4000-8000-0000000000a1', 'Vend A', 'admin', true),
  ('9a1a0001-0000-4000-8000-0000000001b1', '9a1a0001-0000-4000-8000-00000000000b', '9a1a0001-0000-4000-8000-0000000000b1', 'Vend B', 'admin', true)
ON CONFLICT (id) DO NOTHING;

-- Funis da org A: Prospecção (Qualificado com transição) → Negociação.
INSERT INTO public.pipelines (id, organization_id, name, slug, type) VALUES
  ('9a1a0001-0000-4000-8000-0000000003a1', '9a1a0001-0000-4000-8000-00000000000a', 'Prospecção QH', 'prosp-qh', 'custom'),
  ('9a1a0001-0000-4000-8000-0000000003a2', '9a1a0001-0000-4000-8000-00000000000a', 'Negociação QH', 'negoc-qh', 'custom'),
  ('9a1a0001-0000-4000-8000-0000000003b1', '9a1a0001-0000-4000-8000-00000000000b', 'Prospecção QH B', 'prosp-qh-b', 'custom');

INSERT INTO public.pipeline_stages (id, organization_id, pipeline_id, stage_key, name, position, stage_role, target_pipeline_id) VALUES
  ('9a1a0001-0000-4000-8000-0000000005a1', '9a1a0001-0000-4000-8000-00000000000a', '9a1a0001-0000-4000-8000-0000000003a1', 'novo',         'Novo',         0, 'open', NULL),
  ('9a1a0001-0000-4000-8000-0000000005a2', '9a1a0001-0000-4000-8000-00000000000a', '9a1a0001-0000-4000-8000-0000000003a1', 'qualificado',  '✅ Qualificado', 1, 'open', '9a1a0001-0000-4000-8000-0000000003a2'),
  ('9a1a0001-0000-4000-8000-0000000005a3', '9a1a0001-0000-4000-8000-00000000000a', '9a1a0001-0000-4000-8000-0000000003a1', 'cadencia',     'Cadência',     2, 'open', NULL),
  ('9a1a0001-0000-4000-8000-0000000005a4', '9a1a0001-0000-4000-8000-00000000000a', '9a1a0001-0000-4000-8000-0000000003a2', 'atendimento',  'Leads para Atendimento', 0, 'open', NULL),
  ('9a1a0001-0000-4000-8000-0000000005b1', '9a1a0001-0000-4000-8000-00000000000b', '9a1a0001-0000-4000-8000-0000000003b1', 'qualificado',  'Qualificado B', 0, 'open', '9a1a0001-0000-4000-8000-0000000003a2');

-- L1 qualificado agora (já foi para a negociação) · L2 ontem (ainda na prospecção)
-- L3 duas vezes, há ~40 dias · L4 saltou direto há 2 dias · L5 excluído · L6 org B
INSERT INTO public.leads (id, organization_id, name, company, phone, sale_responsible_id, deleted_at, created_at) VALUES
  ('9a1a0001-0000-4000-8000-0000000002a1', '9a1a0001-0000-4000-8000-00000000000a', 'Lead Um',     'Empresa 1', '48911110001', '9a1a0001-0000-4000-8000-0000000001a1', NULL, '2026-01-01'),
  ('9a1a0001-0000-4000-8000-0000000002a2', '9a1a0001-0000-4000-8000-00000000000a', 'Lead Dois',   'Empresa 2', '48911110002', NULL,                                   NULL, '2026-01-02'),
  ('9a1a0001-0000-4000-8000-0000000002a3', '9a1a0001-0000-4000-8000-00000000000a', 'Lead Três',   'Empresa 3', '48911110003', NULL,                                   NULL, '2026-01-03'),
  ('9a1a0001-0000-4000-8000-0000000002a4', '9a1a0001-0000-4000-8000-00000000000a', 'Lead Quatro', 'Empresa 4', '48911110004', NULL,                                   NULL, '2026-01-04'),
  ('9a1a0001-0000-4000-8000-0000000002a5', '9a1a0001-0000-4000-8000-00000000000a', 'Lead Cinco',  'Empresa 5', '48911110005', NULL,                                   now(), '2026-01-05'),
  ('9a1a0001-0000-4000-8000-0000000002b1', '9a1a0001-0000-4000-8000-00000000000b', 'Lead B',      'Empresa B', '48911110099', NULL,                                   NULL, '2026-01-06');

-- Onde cada lead está agora.
INSERT INTO public.pipeline_entries (id, organization_id, pipeline_id, lead_id, stage_key, metadata, created_at) VALUES
  ('9a1a0001-0000-4000-8000-0000000004a1', '9a1a0001-0000-4000-8000-00000000000a', '9a1a0001-0000-4000-8000-0000000003a2', '9a1a0001-0000-4000-8000-0000000002a1', 'atendimento', '{}', '2026-01-01'),
  ('9a1a0001-0000-4000-8000-0000000004a2', '9a1a0001-0000-4000-8000-00000000000a', '9a1a0001-0000-4000-8000-0000000003a1', '9a1a0001-0000-4000-8000-0000000002a2', 'qualificado', '{}', '2026-01-02');

-- Eventos (o caderno só aceita escrita do dono, e sem os triggers).
INSERT INTO public.pipeline_stage_events
  (organization_id, lead_id, pipeline_id, entry_id, from_stage_key, to_stage_key, occurred_at, source, from_pipeline_id) VALUES
  -- L1: entrou em Qualificado agora e, 1 s depois, saltou para a negociação (mesmo card)
  ('9a1a0001-0000-4000-8000-00000000000a', '9a1a0001-0000-4000-8000-0000000002a1', '9a1a0001-0000-4000-8000-0000000003a1', '9a1a0001-0000-4000-8000-0000000004a1', 'novo',        'qualificado', now(),                       'trigger', '9a1a0001-0000-4000-8000-0000000003a1'),
  ('9a1a0001-0000-4000-8000-00000000000a', '9a1a0001-0000-4000-8000-0000000002a1', '9a1a0001-0000-4000-8000-0000000003a2', '9a1a0001-0000-4000-8000-0000000004a1', 'qualificado', 'atendimento', now() + interval '1 second', 'trigger', '9a1a0001-0000-4000-8000-0000000003a1'),
  -- L2: ontem (1 h antes da meia-noite de hoje, no fuso da org)
  ('9a1a0001-0000-4000-8000-00000000000a', '9a1a0001-0000-4000-8000-0000000002a2', '9a1a0001-0000-4000-8000-0000000003a1', '9a1a0001-0000-4000-8000-0000000004a2', 'novo',        'qualificado', (date_trunc('day', now() AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo') - interval '1 hour', 'trigger', '9a1a0001-0000-4000-8000-0000000003a1'),
  -- L2: outra mudança dentro da prospecção, que NÃO é qualificação
  ('9a1a0001-0000-4000-8000-00000000000a', '9a1a0001-0000-4000-8000-0000000002a2', '9a1a0001-0000-4000-8000-0000000003a1', '9a1a0001-0000-4000-8000-0000000004a2', 'novo',        'cadencia',    now() - interval '10 days',  'trigger', '9a1a0001-0000-4000-8000-0000000003a1'),
  -- L3: duas qualificações, há 45 e 40 dias (sempre no mês anterior)
  ('9a1a0001-0000-4000-8000-00000000000a', '9a1a0001-0000-4000-8000-0000000002a3', '9a1a0001-0000-4000-8000-0000000003a1', NULL,                                   'novo',        'qualificado', now() - interval '45 days',  'trigger', '9a1a0001-0000-4000-8000-0000000003a1'),
  ('9a1a0001-0000-4000-8000-00000000000a', '9a1a0001-0000-4000-8000-0000000002a3', '9a1a0001-0000-4000-8000-0000000003a1', NULL,                                   'novo',        'qualificado', now() - interval '40 days',  'trigger', '9a1a0001-0000-4000-8000-0000000003a1'),
  -- L4: saltou direto para a negociação, sem evento de entrada (automação), há 2 dias
  ('9a1a0001-0000-4000-8000-00000000000a', '9a1a0001-0000-4000-8000-0000000002a4', '9a1a0001-0000-4000-8000-0000000003a2', '9a1a0001-0000-4000-8000-0000000004a3', 'qualificado', 'atendimento', now() - interval '2 days',   'trigger', '9a1a0001-0000-4000-8000-0000000003a1'),
  -- L5: excluído
  ('9a1a0001-0000-4000-8000-00000000000a', '9a1a0001-0000-4000-8000-0000000002a5', '9a1a0001-0000-4000-8000-0000000003a1', NULL,                                   'novo',        'qualificado', now(),                       'trigger', '9a1a0001-0000-4000-8000-0000000003a1'),
  -- L6: outra org
  ('9a1a0001-0000-4000-8000-00000000000b', '9a1a0001-0000-4000-8000-0000000002b1', '9a1a0001-0000-4000-8000-0000000003b1', NULL,                                   'novo',        'qualificado', now(),                       'trigger', '9a1a0001-0000-4000-8000-0000000003b1');

SET LOCAL session_replication_role = origin;

SET LOCAL role authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"9a1a0001-0000-4000-8000-0000000000a1","role":"authenticated"}', true);

-- ===========================================================================
-- (CT) contagem. O esperado sai de uma expressão independente da função:
-- os mesmos 4 leads e instantes, cortados pelo dia/semana/mês do fuso da org.
-- ===========================================================================
CREATE TEMP TABLE _esperado ON COMMIT DROP AS
SELECT
  count(DISTINCT lead) FILTER (WHERE t >= date_trunc('day',   now() AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo') AS hoje,
  count(DISTINCT lead) FILTER (WHERE t >= date_trunc('week',  now() AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo') AS semana,
  count(DISTINCT lead) FILTER (WHERE t >= date_trunc('month', now() AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo') AS mes,
  count(DISTINCT lead) AS total
FROM (VALUES
  (1, now()),
  (2, (date_trunc('day', now() AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo') - interval '1 hour'),
  (3, now() - interval '45 days'),
  (3, now() - interval '40 days'),
  (4, now() - interval '2 days')
) v(lead, t);
GRANT SELECT ON _esperado TO authenticated;

SELECT is((SELECT hoje FROM public.get_qualificados_contagem(
    '9a1a0001-0000-4000-8000-0000000003a1', '9a1a0001-0000-4000-8000-0000000005a2', '9a1a0001-0000-4000-8000-00000000000a')),
  (SELECT hoje FROM _esperado), 'CT: hoje');
SELECT is((SELECT semana FROM public.get_qualificados_contagem(
    '9a1a0001-0000-4000-8000-0000000003a1', '9a1a0001-0000-4000-8000-0000000005a2', '9a1a0001-0000-4000-8000-00000000000a')),
  (SELECT semana FROM _esperado), 'CT: semana (segunda a domingo, fuso da org)');
SELECT is((SELECT mes FROM public.get_qualificados_contagem(
    '9a1a0001-0000-4000-8000-0000000003a1', '9a1a0001-0000-4000-8000-0000000005a2', '9a1a0001-0000-4000-8000-00000000000a')),
  (SELECT mes FROM _esperado), 'CT: mês');
SELECT is((SELECT total FROM public.get_qualificados_contagem(
    '9a1a0001-0000-4000-8000-0000000003a1', '9a1a0001-0000-4000-8000-0000000005a2', '9a1a0001-0000-4000-8000-00000000000a')),
  4::bigint, 'CT/DU/SA/RE/EX: total = 4 leads distintos (L1 sem contar o salto, L2, L3 uma vez, L4 pelo salto; L5 excluído fora)');
SELECT is((SELECT hoje FROM public.get_qualificados_contagem(
    '9a1a0001-0000-4000-8000-0000000003a1', '9a1a0001-0000-4000-8000-0000000005a2', '9a1a0001-0000-4000-8000-00000000000a')),
  1::bigint, 'DU: hoje = 1 (a entrada e o salto do mesmo card são uma qualificação só)');

-- ===========================================================================
-- (EX) etapa sem transição automática
-- ===========================================================================
SELECT is((SELECT total FROM public.get_qualificados_contagem(
    '9a1a0001-0000-4000-8000-0000000003a1', '9a1a0001-0000-4000-8000-0000000005a3', '9a1a0001-0000-4000-8000-00000000000a')),
  0::bigint, 'EX: etapa Cadência (sem transição) conta 0');
SELECT is((SELECT count(*) FROM public.get_qualificados_lista(
    '9a1a0001-0000-4000-8000-0000000003a1', '9a1a0001-0000-4000-8000-0000000005a3', '9a1a0001-0000-4000-8000-00000000000a')),
  0::bigint, 'EX: lista de etapa sem transição é vazia');
SELECT is((SELECT total FROM public.get_qualificados_contagem(
    '9a1a0001-0000-4000-8000-0000000003a1', '9a1a0001-0000-4000-8000-0000000005b1', '9a1a0001-0000-4000-8000-00000000000a')),
  0::bigint, 'EX: etapa de outro funil com pipeline trocado não casa');

-- ===========================================================================
-- (LI) lista
-- ===========================================================================
SELECT is((SELECT count(*) FROM public.get_qualificados_lista(
    '9a1a0001-0000-4000-8000-0000000003a1', '9a1a0001-0000-4000-8000-0000000005a2', '9a1a0001-0000-4000-8000-00000000000a')),
  4::bigint, 'LI: 1 linha por lead (4)');
SELECT is((SELECT lead_name FROM public.get_qualificados_lista(
    '9a1a0001-0000-4000-8000-0000000003a1', '9a1a0001-0000-4000-8000-0000000005a2', '9a1a0001-0000-4000-8000-00000000000a') LIMIT 1),
  'Lead Um', 'LI: o mais recente vem primeiro');
SELECT is((SELECT vezes FROM public.get_qualificados_lista(
    '9a1a0001-0000-4000-8000-0000000003a1', '9a1a0001-0000-4000-8000-0000000005a2', '9a1a0001-0000-4000-8000-00000000000a')
    WHERE lead_name = 'Lead Três'), 2::bigint, 'RE: Lead Três foi qualificado 2 vezes');
SELECT is((SELECT vezes FROM public.get_qualificados_lista(
    '9a1a0001-0000-4000-8000-0000000003a1', '9a1a0001-0000-4000-8000-0000000005a2', '9a1a0001-0000-4000-8000-00000000000a')
    WHERE lead_name = 'Lead Um'), 1::bigint, 'DU: Lead Um conta 1 vez (o salto não duplica)');
SELECT is((SELECT atual_funil || ' › ' || atual_etapa FROM public.get_qualificados_lista(
    '9a1a0001-0000-4000-8000-0000000003a1', '9a1a0001-0000-4000-8000-0000000005a2', '9a1a0001-0000-4000-8000-00000000000a')
    WHERE lead_name = 'Lead Um'), 'Negociação QH › Leads para Atendimento', 'LI: mostra onde o lead está agora');
SELECT is((SELECT responsavel FROM public.get_qualificados_lista(
    '9a1a0001-0000-4000-8000-0000000003a1', '9a1a0001-0000-4000-8000-0000000005a2', '9a1a0001-0000-4000-8000-00000000000a')
    WHERE lead_name = 'Lead Um'), 'Vend A', 'LI: traz o responsável');
SELECT is((SELECT count(*) FROM public.get_qualificados_lista(
    '9a1a0001-0000-4000-8000-0000000003a1', '9a1a0001-0000-4000-8000-0000000005a2', '9a1a0001-0000-4000-8000-00000000000a')
    WHERE lead_name = 'Lead Cinco'), 0::bigint, 'EX: lead excluído não aparece');

-- ===========================================================================
-- (PG) período e paginação
-- ===========================================================================
SELECT is((SELECT count(*) FROM public.get_qualificados_lista(
    '9a1a0001-0000-4000-8000-0000000003a1', '9a1a0001-0000-4000-8000-0000000005a2', '9a1a0001-0000-4000-8000-00000000000a',
    p_periodo => 'hoje')),
  1::bigint, 'PG: de hoje em diante = só o Lead Um');
SELECT is((SELECT count(*) FROM public.get_qualificados_lista(
    '9a1a0001-0000-4000-8000-0000000003a1', '9a1a0001-0000-4000-8000-0000000005a2', '9a1a0001-0000-4000-8000-00000000000a',
    p_periodo => 'semana')),
  (SELECT semana FROM _esperado), 'PG: período semana da lista = contagem da semana');
SELECT is((SELECT count(*) FROM public.get_qualificados_lista(
    '9a1a0001-0000-4000-8000-0000000003a1', '9a1a0001-0000-4000-8000-0000000005a2', '9a1a0001-0000-4000-8000-00000000000a',
    p_periodo => 'mes')),
  (SELECT mes FROM _esperado), 'PG: período mês da lista = contagem do mês');
SELECT is((SELECT count(*) FROM public.get_qualificados_lista(
    '9a1a0001-0000-4000-8000-0000000003a1', '9a1a0001-0000-4000-8000-0000000005a2', '9a1a0001-0000-4000-8000-00000000000a',
    p_periodo => 'qualquer-coisa')),
  4::bigint, 'PG: período desconhecido = todo o histórico (não esconde nada)');
SELECT is((SELECT count(*) FROM public.get_qualificados_lista(
    '9a1a0001-0000-4000-8000-0000000003a1', '9a1a0001-0000-4000-8000-0000000005a2', '9a1a0001-0000-4000-8000-00000000000a',
    p_limit => 2, p_offset => 2)),
  2::bigint, 'PG: página 2 de tamanho 2 devolve 2 linhas');
SELECT is((SELECT min(total) FROM public.get_qualificados_lista(
    '9a1a0001-0000-4000-8000-0000000003a1', '9a1a0001-0000-4000-8000-0000000005a2', '9a1a0001-0000-4000-8000-00000000000a',
    p_limit => 1, p_offset => 0)),
  4::bigint, 'PG: `total` é o do conjunto inteiro, não o da página');

-- ===========================================================================
-- (IS) isolamento entre orgs
-- ===========================================================================
SELECT set_config('request.jwt.claims',
  '{"sub":"9a1a0001-0000-4000-8000-0000000000b1","role":"authenticated"}', true);
SELECT is((SELECT total FROM public.get_qualificados_contagem(
    '9a1a0001-0000-4000-8000-0000000003a1', '9a1a0001-0000-4000-8000-0000000005a2', '9a1a0001-0000-4000-8000-00000000000a')),
  0::bigint, 'IS: usuário da org B pedindo a org A recebe 0 (a RLS vence o parâmetro)');
SELECT is((SELECT count(*) FROM public.get_qualificados_lista(
    '9a1a0001-0000-4000-8000-0000000003a1', '9a1a0001-0000-4000-8000-0000000005a2', '9a1a0001-0000-4000-8000-00000000000a')),
  0::bigint, 'IS: a lista da org A é vazia para a org B');

-- ===========================================================================
-- (SG) estrutura
-- ===========================================================================
RESET role;
SET LOCAL role postgres;

SELECT is(
  (SELECT bool_or(prosecdef) FROM pg_proc WHERE proname IN ('qualificacoes_da_etapa','get_qualificados_contagem','get_qualificados_lista') AND pronamespace = 'public'::regnamespace),
  false, 'SG: as 3 funções são SECURITY INVOKER (a RLS do usuário decide)');
SELECT is(
  (SELECT bool_or(has_function_privilege('anon', oid, 'EXECUTE')) FROM pg_proc WHERE proname IN ('qualificacoes_da_etapa','get_qualificados_contagem','get_qualificados_lista') AND pronamespace = 'public'::regnamespace),
  false, 'SG: anon sem EXECUTE em nenhuma');

SELECT * FROM finish();
ROLLBACK;
