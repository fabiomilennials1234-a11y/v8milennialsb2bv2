-- supabase/tests/leads_tem_agenda_test.sql
--
-- tem_agenda(leads) (migration 20280206000000_leads_tem_agenda.sql).
--
--   (GR) GRANTs: anon e PUBLIC sem EXECUTE; authenticated com. SECURITY
--        DEFINER com search_path fixo.
--   (RG) a regra: o que conta e o que NÃO conta como agenda
--        (reunião aberta, próximo contato aberto, mensagem por sair contam;
--        falta, realizada, cancelada, contato fechado, mensagem enviada ou
--        cancelada, não).
--   (OR) vale para a ORG inteira: quem não é o dono do próximo contato
--        também o enxerga (a RLS de agenda_contatos recorta por dono).
--   (XO) não vaza entre orgs: um lead de outra org, mesmo montado à mão e
--        chamado pela RPC, devolve false. Inclui a forja com a org do próprio
--        atacante (a guarda roda por último; o amarre dos EXISTS à org fecha).
--   (PG) é coluna computada do PostgREST: filtra `leads` por tem_agenda.
--
-- Roda inteiro em transação revertida. Fixtures: UUIDs com prefixo e7a9a600.
-- Os leads de teste são passados como linha montada (jsonb_populate_record):
-- o que se prova é a função, não a RLS de `leads`.

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap;

SELECT no_plan();

SET LOCAL role postgres;

-- ===========================================================================
-- Fixtures
-- ===========================================================================
SET LOCAL session_replication_role = replica;

INSERT INTO public.organizations (id, name, slug, timezone) VALUES
  ('e7a9a600-0000-4000-8000-00000000000a', 'Org TAG A', 'org-tag-a', 'America/Sao_Paulo'),
  ('e7a9a600-0000-4000-8000-00000000000b', 'Org TAG B', 'org-tag-b', 'America/Sao_Paulo')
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
    ('e7a9a600-0000-4000-8000-0000000000a1', 'tag-admin-a@test.local'),
    ('e7a9a600-0000-4000-8000-0000000000a2', 'tag-dono@test.local'),
    ('e7a9a600-0000-4000-8000-0000000000a3', 'tag-colega@test.local'),
    ('e7a9a600-0000-4000-8000-0000000000b1', 'tag-admin-b@test.local')
  ) AS u(id, email)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.team_members (id, organization_id, user_id, name, role, is_active) VALUES
  ('e7a9a600-0000-4000-8000-0000000001a1', 'e7a9a600-0000-4000-8000-00000000000a', 'e7a9a600-0000-4000-8000-0000000000a1', 'Admin A', 'admin',  true),
  ('e7a9a600-0000-4000-8000-0000000001a2', 'e7a9a600-0000-4000-8000-00000000000a', 'e7a9a600-0000-4000-8000-0000000000a2', 'Dono A',  'member', true),
  ('e7a9a600-0000-4000-8000-0000000001a3', 'e7a9a600-0000-4000-8000-00000000000a', 'e7a9a600-0000-4000-8000-0000000000a3', 'Colega A','member', true),
  ('e7a9a600-0000-4000-8000-0000000001b1', 'e7a9a600-0000-4000-8000-00000000000b', 'e7a9a600-0000-4000-8000-0000000000b1', 'Admin B', 'admin',  true)
ON CONFLICT (id) DO NOTHING;

-- Um lead por situação (final do id: L1..L12).
INSERT INTO public.leads (id, organization_id, name, origin, created_at) VALUES
  ('e7a9a600-0000-4000-8000-0000000002a1', 'e7a9a600-0000-4000-8000-00000000000a', 'L1 sem nada',            'manual', now()),
  ('e7a9a600-0000-4000-8000-0000000002a2', 'e7a9a600-0000-4000-8000-00000000000a', 'L2 reuniao aberta',      'manual', now()),
  ('e7a9a600-0000-4000-8000-0000000002a3', 'e7a9a600-0000-4000-8000-00000000000a', 'L3 reuniao realizada',   'manual', now()),
  ('e7a9a600-0000-4000-8000-0000000002a4', 'e7a9a600-0000-4000-8000-00000000000a', 'L4 faltou',              'manual', now()),
  ('e7a9a600-0000-4000-8000-0000000002a5', 'e7a9a600-0000-4000-8000-00000000000a', 'L5 reuniao cancelada',   'manual', now()),
  ('e7a9a600-0000-4000-8000-0000000002a6', 'e7a9a600-0000-4000-8000-00000000000a', 'L6 contato aberto',      'manual', now()),
  ('e7a9a600-0000-4000-8000-0000000002a7', 'e7a9a600-0000-4000-8000-00000000000a', 'L7 contato fechado',     'manual', now()),
  ('e7a9a600-0000-4000-8000-0000000002a8', 'e7a9a600-0000-4000-8000-00000000000a', 'L8 mensagem agendada',   'manual', now()),
  ('e7a9a600-0000-4000-8000-0000000002a9', 'e7a9a600-0000-4000-8000-00000000000a', 'L9 mensagem enviada',    'manual', now()),
  ('e7a9a600-0000-4000-8000-0000000002aa', 'e7a9a600-0000-4000-8000-00000000000a', 'L10 mensagem saindo',    'manual', now()),
  ('e7a9a600-0000-4000-8000-0000000002ab', 'e7a9a600-0000-4000-8000-00000000000a', 'L11 mensagem cancelada', 'manual', now()),
  ('e7a9a600-0000-4000-8000-0000000002b1', 'e7a9a600-0000-4000-8000-00000000000b', 'L12 outra org',         'manual', now())
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.meetings (id, organization_id, title, start_at, end_at, lead_id, event_type, status) VALUES
  ('e7a9a600-0000-4000-8000-0000000003a2', 'e7a9a600-0000-4000-8000-00000000000a', 'Aberta',    now() + interval '2 days', now() + interval '2 days 1 hour', 'e7a9a600-0000-4000-8000-0000000002a2', 'meeting', 'scheduled'),
  ('e7a9a600-0000-4000-8000-0000000003a3', 'e7a9a600-0000-4000-8000-00000000000a', 'Realizada', now() - interval '2 days', now() - interval '2 days' + interval '1 hour', 'e7a9a600-0000-4000-8000-0000000002a3', 'meeting', 'completed'),
  ('e7a9a600-0000-4000-8000-0000000003a4', 'e7a9a600-0000-4000-8000-00000000000a', 'Faltou',    now() - interval '3 days', now() - interval '3 days' + interval '1 hour', 'e7a9a600-0000-4000-8000-0000000002a4', 'meeting', 'no_show'),
  ('e7a9a600-0000-4000-8000-0000000003a5', 'e7a9a600-0000-4000-8000-00000000000a', 'Cancelada', now() + interval '4 days', now() + interval '4 days 1 hour', 'e7a9a600-0000-4000-8000-0000000002a5', 'meeting', 'cancelled'),
  ('e7a9a600-0000-4000-8000-0000000003b1', 'e7a9a600-0000-4000-8000-00000000000b', 'Org B',     now() + interval '1 day',  now() + interval '1 day 1 hour',  'e7a9a600-0000-4000-8000-0000000002b1', 'meeting', 'scheduled')
ON CONFLICT (id) DO NOTHING;

-- Próximo contato: do DONO (a RLS de agenda_contatos só mostra a ele e ao admin).
INSERT INTO public.agenda_contatos (id, organization_id, lead_id, owner_id, data_agenda, created_by, concluida_em) VALUES
  ('e7a9a600-0000-4000-8000-0000000004a6', 'e7a9a600-0000-4000-8000-00000000000a', 'e7a9a600-0000-4000-8000-0000000002a6', 'e7a9a600-0000-4000-8000-0000000001a2', current_date + 3, 'e7a9a600-0000-4000-8000-0000000001a2', NULL),
  ('e7a9a600-0000-4000-8000-0000000004a7', 'e7a9a600-0000-4000-8000-00000000000a', 'e7a9a600-0000-4000-8000-0000000002a7', 'e7a9a600-0000-4000-8000-0000000001a2', current_date + 3, 'e7a9a600-0000-4000-8000-0000000001a2', now());

INSERT INTO public.scheduled_user_messages (id, organization_id, lead_id, phone_number, created_by, message_content, scheduled_at, status) VALUES
  ('e7a9a600-0000-4000-8000-0000000005a8', 'e7a9a600-0000-4000-8000-00000000000a', 'e7a9a600-0000-4000-8000-0000000002a8', '5511999990008', 'e7a9a600-0000-4000-8000-0000000001a2', 'agendada',  now() + interval '1 day',  'scheduled'),
  ('e7a9a600-0000-4000-8000-0000000005a9', 'e7a9a600-0000-4000-8000-00000000000a', 'e7a9a600-0000-4000-8000-0000000002a9', '5511999990009', 'e7a9a600-0000-4000-8000-0000000001a2', 'enviada',   now() - interval '1 day',  'sent'),
  ('e7a9a600-0000-4000-8000-0000000005aa', 'e7a9a600-0000-4000-8000-00000000000a', 'e7a9a600-0000-4000-8000-0000000002aa', '5511999990010', 'e7a9a600-0000-4000-8000-0000000001a2', 'saindo',    now(),                     'sending'),
  ('e7a9a600-0000-4000-8000-0000000005ab', 'e7a9a600-0000-4000-8000-00000000000a', 'e7a9a600-0000-4000-8000-0000000002ab', '5511999990011', 'e7a9a600-0000-4000-8000-0000000001a2', 'cancelada', now() + interval '2 days', 'cancelled');

SET LOCAL session_replication_role = origin;

-- Leads de teste como linha montada: o que se prova é a função.
CREATE FUNCTION pg_temp.lead_de(p_id uuid, p_org uuid) RETURNS public.leads
LANGUAGE sql AS $$
  SELECT jsonb_populate_record(NULL::public.leads, jsonb_build_object('id', p_id, 'organization_id', p_org));
$$;
GRANT EXECUTE ON FUNCTION pg_temp.lead_de(uuid, uuid) TO authenticated;

-- ===========================================================================
-- (GR) GRANTs e definição
-- ===========================================================================
SELECT is(
  (SELECT count(*)::int FROM pg_proc p, aclexplode(p.proacl) a
    WHERE p.oid = 'public.tem_agenda(public.leads)'::regprocedure
      AND a.grantee IN ('anon'::regrole, 0::oid)),
  0, 'GR1: anon e PUBLIC sem EXECUTE em tem_agenda (proacl)');
SELECT ok(has_function_privilege('authenticated', 'public.tem_agenda(public.leads)', 'EXECUTE'),
  'GR2: authenticated executa tem_agenda');
SELECT ok(NOT has_function_privilege('anon', 'public.tem_agenda(public.leads)', 'EXECUTE'),
  'GR3: anon não executa tem_agenda (has_function_privilege)');
SELECT ok(
  (SELECT p.prosecdef FROM pg_proc p WHERE p.oid = 'public.tem_agenda(public.leads)'::regprocedure),
  'GR4: SECURITY DEFINER (a agenda vale para a org, não só para o dono)');
SELECT ok(
  (SELECT p.proconfig::text LIKE '%search_path=%' FROM pg_proc p WHERE p.oid = 'public.tem_agenda(public.leads)'::regprocedure),
  'GR5: search_path fixo');

-- ===========================================================================
-- (RG) A regra, como admin da org A
-- ===========================================================================
SET LOCAL role authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"e7a9a600-0000-4000-8000-0000000000a1","role":"authenticated"}', true);

SELECT is(public.tem_agenda(pg_temp.lead_de('e7a9a600-0000-4000-8000-0000000002a1', 'e7a9a600-0000-4000-8000-00000000000a')), false, 'RG1: sem nada = sem agenda');
SELECT is(public.tem_agenda(pg_temp.lead_de('e7a9a600-0000-4000-8000-0000000002a2', 'e7a9a600-0000-4000-8000-00000000000a')), true,  'RG2: reunião aberta = tem agenda');
SELECT is(public.tem_agenda(pg_temp.lead_de('e7a9a600-0000-4000-8000-0000000002a3', 'e7a9a600-0000-4000-8000-00000000000a')), false, 'RG3: reunião realizada não conta');
SELECT is(public.tem_agenda(pg_temp.lead_de('e7a9a600-0000-4000-8000-0000000002a4', 'e7a9a600-0000-4000-8000-00000000000a')), false, 'RG4: quem faltou volta a ficar sem agenda');
SELECT is(public.tem_agenda(pg_temp.lead_de('e7a9a600-0000-4000-8000-0000000002a5', 'e7a9a600-0000-4000-8000-00000000000a')), false, 'RG5: reunião cancelada não conta');
SELECT is(public.tem_agenda(pg_temp.lead_de('e7a9a600-0000-4000-8000-0000000002a6', 'e7a9a600-0000-4000-8000-00000000000a')), true,  'RG6: próximo contato aberto = tem agenda');
SELECT is(public.tem_agenda(pg_temp.lead_de('e7a9a600-0000-4000-8000-0000000002a7', 'e7a9a600-0000-4000-8000-00000000000a')), false, 'RG7: próximo contato fechado não conta');
SELECT is(public.tem_agenda(pg_temp.lead_de('e7a9a600-0000-4000-8000-0000000002a8', 'e7a9a600-0000-4000-8000-00000000000a')), true,  'RG8: mensagem agendada = tem agenda');
SELECT is(public.tem_agenda(pg_temp.lead_de('e7a9a600-0000-4000-8000-0000000002a9', 'e7a9a600-0000-4000-8000-00000000000a')), false, 'RG9: mensagem já enviada não conta');
SELECT is(public.tem_agenda(pg_temp.lead_de('e7a9a600-0000-4000-8000-0000000002aa', 'e7a9a600-0000-4000-8000-00000000000a')), true,  'RG10: mensagem saindo (sending) conta');
SELECT is(public.tem_agenda(pg_temp.lead_de('e7a9a600-0000-4000-8000-0000000002ab', 'e7a9a600-0000-4000-8000-00000000000a')), false, 'RG11: mensagem cancelada não conta');

-- ===========================================================================
-- (OR) Quem não é dono do contato também vê que o cliente tem agenda
-- ===========================================================================
SELECT set_config('request.jwt.claims',
  '{"sub":"e7a9a600-0000-4000-8000-0000000000a3","role":"authenticated"}', true);

SELECT is(
  (SELECT count(*)::int FROM public.agenda_contatos WHERE lead_id = 'e7a9a600-0000-4000-8000-0000000002a6'),
  0, 'OR1: premissa: a RLS esconde o próximo contato do colega');
SELECT is(public.tem_agenda(pg_temp.lead_de('e7a9a600-0000-4000-8000-0000000002a6', 'e7a9a600-0000-4000-8000-00000000000a')), true,
  'OR2: mesmo assim o colega vê que o cliente tem agenda');

-- ===========================================================================
-- (XO) Outra org não vaza
-- ===========================================================================
SELECT set_config('request.jwt.claims',
  '{"sub":"e7a9a600-0000-4000-8000-0000000000b1","role":"authenticated"}', true);

SELECT is(public.tem_agenda(pg_temp.lead_de('e7a9a600-0000-4000-8000-0000000002a2', 'e7a9a600-0000-4000-8000-00000000000a')), false,
  'XO1: admin da org B, com um lead montado da org A, não descobre que ele tem agenda');
SELECT is(public.tem_agenda(pg_temp.lead_de('e7a9a600-0000-4000-8000-0000000002b1', 'e7a9a600-0000-4000-8000-00000000000b')), true,
  'XO2: o lead da própria org B segue funcionando');

-- A guarda roda por ÚLTIMO (migration 20280211000000), então o que a impede de
-- ser contornada é cada EXISTS estar amarrado à org do lead recebido. O lead L8
-- (org A) tem uma MENSAGEM agendada: forjado com a org do próprio atacante (B),
-- a guarda passaria, e só o amarre da mensagem à org o mantém fechado.
SELECT is(public.tem_agenda(pg_temp.lead_de('e7a9a600-0000-4000-8000-0000000002a8', 'e7a9a600-0000-4000-8000-00000000000b')), false,
  'XO3: lead de outra org com mensagem agendada, forjado com a org do atacante, não revela agenda');
SELECT is(public.tem_agenda(pg_temp.lead_de('e7a9a600-0000-4000-8000-0000000002a6', 'e7a9a600-0000-4000-8000-00000000000b')), false,
  'XO4: o mesmo vale para o próximo contato (L6) forjado com a org do atacante');
SELECT is(public.tem_agenda(pg_temp.lead_de('e7a9a600-0000-4000-8000-0000000002a8', 'e7a9a600-0000-4000-8000-00000000000a')), false,
  'XO5: com a org certa (A), mas sem ser dela, a guarda barra o lead de L8');

-- ===========================================================================
-- (PG) Coluna computada: dá para filtrar leads por ela
-- ===========================================================================
SELECT set_config('request.jwt.claims',
  '{"sub":"e7a9a600-0000-4000-8000-0000000000a1","role":"authenticated"}', true);

SELECT is(
  (SELECT count(*)::int FROM public.leads l
    WHERE l.organization_id = 'e7a9a600-0000-4000-8000-00000000000a' AND l.tem_agenda IS TRUE),
  4, 'PG1: filtrar leads por tem_agenda = true acha os 4 agendados (L2, L6, L8, L10)');
SELECT is(
  (SELECT count(*)::int FROM public.leads l
    WHERE l.organization_id = 'e7a9a600-0000-4000-8000-00000000000a' AND l.tem_agenda IS FALSE),
  7, 'PG2: filtrar por tem_agenda = false acha os 7 sem agenda');

SET LOCAL role postgres;
SELECT * FROM finish();

ROLLBACK;
