-- supabase/tests/agenda_editar_agendamento_test.sql
--
-- Editar agendamento no Comando (migration 20280131000000_agenda_editar_agendamento.sql).
--
--   (AE) agenda_contato_editar: grava exato (apaga observação, troca contato),
--        respeita a trava do contato, o escopo da RLS e a agenda fechada.
--   (RP) reuniao_definir_participantes: lista exata, idempotente, só equipe
--        ativa da org entra, quem já participa fica, outra org não vê.
--   (SG) INVOKER e grants.
--
-- Roda inteiro em transação revertida.

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap;

SELECT plan(24);

SET LOCAL role postgres;

SET LOCAL session_replication_role = replica;

INSERT INTO public.organizations (id, name, slug, timezone, feature_flags) VALUES
  ('a6e0f000-0000-4000-8000-00000000000a', 'Org ED A', 'org-ed-a', 'America/Sao_Paulo', '{}'::jsonb),
  ('a6e0f000-0000-4000-8000-00000000000b', 'Org ED B', 'org-ed-b', 'America/Sao_Paulo', '{}'::jsonb)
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
    ('a6e0f000-0000-4000-8000-0000000000a1', 'ed-admin-a@test.local'),
    ('a6e0f000-0000-4000-8000-0000000000a2', 'ed-vend2-a@test.local'),
    ('a6e0f000-0000-4000-8000-0000000000a3', 'ed-vend3-a@test.local'),
    ('a6e0f000-0000-4000-8000-0000000000a4', 'ed-inativo-a@test.local'),
    ('a6e0f000-0000-4000-8000-0000000000b1', 'ed-membro-b@test.local')
  ) AS u(id, email)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.team_members (id, organization_id, user_id, name, role, is_active) VALUES
  ('a6e0f000-0000-4000-8000-0000000001a1', 'a6e0f000-0000-4000-8000-00000000000a', 'a6e0f000-0000-4000-8000-0000000000a1', 'Admin ED',  'admin',  true),
  ('a6e0f000-0000-4000-8000-0000000001a2', 'a6e0f000-0000-4000-8000-00000000000a', 'a6e0f000-0000-4000-8000-0000000000a2', 'Vend 2',    'member', true),
  ('a6e0f000-0000-4000-8000-0000000001a3', 'a6e0f000-0000-4000-8000-00000000000a', 'a6e0f000-0000-4000-8000-0000000000a3', 'Vend 3',    'member', true),
  ('a6e0f000-0000-4000-8000-0000000001a4', 'a6e0f000-0000-4000-8000-00000000000a', 'a6e0f000-0000-4000-8000-0000000000a4', 'Inativo',   'member', false),
  ('a6e0f000-0000-4000-8000-0000000001b1', 'a6e0f000-0000-4000-8000-00000000000b', 'a6e0f000-0000-4000-8000-0000000000b1', 'Membro B',  'member', true)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.leads (id, organization_id, name, phone, origin) VALUES
  ('a6e0f000-0000-4000-8000-0000000002a1', 'a6e0f000-0000-4000-8000-00000000000a', 'Alfa Bar',  '5548999990001', 'meta_ads'),
  ('a6e0f000-0000-4000-8000-0000000002a2', 'a6e0f000-0000-4000-8000-00000000000a', 'Beta Loja', '5548999990002', 'meta_ads');

INSERT INTO public.lead_phones (id, organization_id, lead_id, phone, label, is_primary, source) VALUES
  ('a6e0f000-0000-4000-8000-0000000003a1', 'a6e0f000-0000-4000-8000-00000000000a', 'a6e0f000-0000-4000-8000-0000000002a1', '5548999990001', 'Carlos - Compras', true,  'erp'),
  ('a6e0f000-0000-4000-8000-0000000003a2', 'a6e0f000-0000-4000-8000-00000000000a', 'a6e0f000-0000-4000-8000-0000000002a1', '5548988880001', 'Ana - Financeiro', false, 'erp'),
  ('a6e0f000-0000-4000-8000-0000000003a3', 'a6e0f000-0000-4000-8000-00000000000a', 'a6e0f000-0000-4000-8000-0000000002a2', '5548999990002', 'Bruno',            true,  'crm');

SET LOCAL session_replication_role = origin;

-- Reunião da Alfa, criada como no app (as travas da tabela rodam).
INSERT INTO public.meetings (id, organization_id, title, start_at, end_at, lead_id, created_by)
VALUES ('a6e0f000-0000-4000-8000-0000000004a1', 'a6e0f000-0000-4000-8000-00000000000a', 'Reunião - Alfa Bar',
        now() + interval '1 day', now() + interval '1 day 5 minutes',
        'a6e0f000-0000-4000-8000-0000000002a1', 'a6e0f000-0000-4000-8000-0000000000a2');

CREATE FUNCTION pg_temp.como(p_user text) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  SELECT NULL::void
$$;
GRANT EXECUTE ON FUNCTION pg_temp.como(text) TO authenticated;
CREATE FUNCTION pg_temp.participantes() RETURNS text LANGUAGE sql SECURITY DEFINER AS $$
  SELECT COALESCE(string_agg(tm.name, ',' ORDER BY tm.name), '')
    FROM public.meeting_participants mp JOIN public.team_members tm ON tm.id = mp.team_member_id
   WHERE mp.meeting_id = 'a6e0f000-0000-4000-8000-0000000004a1'
$$;
GRANT EXECUTE ON FUNCTION pg_temp.participantes() TO authenticated;

SET LOCAL role authenticated;

-- ===========================================================================
-- (AE) próximo contato — Vend 2 é o dono
-- ===========================================================================
SELECT pg_temp.como('a6e0f000-0000-4000-8000-0000000000a2');
SELECT public.agenda_contato_marcar(p_org => 'a6e0f000-0000-4000-8000-00000000000a', p_lead => 'a6e0f000-0000-4000-8000-0000000002a1',
       p_data => current_date + 1, p_observacao => 'Ligar cedo', p_lead_phone => 'a6e0f000-0000-4000-8000-0000000003a1');
-- O id da agenda, para quem não a enxerga (a RLS esconderia a linha no SELECT).
SELECT set_config('test.agenda_id', (SELECT id FROM public.get_agenda_contatos('a6e0f000-0000-4000-8000-00000000000a') WHERE lead_name = 'Alfa Bar')::text, true);

SELECT lives_ok(
  $$SELECT public.agenda_contato_editar((SELECT id FROM public.get_agenda_contatos('a6e0f000-0000-4000-8000-00000000000a') WHERE lead_name = 'Alfa Bar'),
           current_date + 3, '   ', 'a6e0f000-0000-4000-8000-0000000003a2')$$,
  'AE: dono edita dia, observação e contato');
SELECT is(
  (SELECT (data_agenda - current_date, observacao, contato_nome)::text FROM public.get_agenda_contatos('a6e0f000-0000-4000-8000-00000000000a') WHERE lead_name = 'Alfa Bar'),
  '(3,,"Ana - Financeiro")',
  'AE: grava exato — observação em branco APAGA (o marcar manteria) e o contato troca');
SELECT lives_ok(
  $$SELECT public.agenda_contato_editar((SELECT id FROM public.get_agenda_contatos('a6e0f000-0000-4000-8000-00000000000a') WHERE lead_name = 'Alfa Bar'),
           current_date + 3, 'Levar tabela', NULL)$$,
  'AE: tirar o contato');
SELECT is(
  (SELECT (observacao, lead_phone_id IS NULL)::text FROM public.get_agenda_contatos('a6e0f000-0000-4000-8000-00000000000a') WHERE lead_name = 'Alfa Bar'),
  '("Levar tabela",t)',
  'AE: contato nulo tira o contato; observação nova grava');
SELECT throws_ok(
  $$SELECT public.agenda_contato_editar((SELECT id FROM public.get_agenda_contatos('a6e0f000-0000-4000-8000-00000000000a') WHERE lead_name = 'Alfa Bar'),
           current_date + 3, NULL, 'a6e0f000-0000-4000-8000-0000000003a3')$$,
  '22023', NULL, 'AE: contato de OUTRO cliente é recusado pela trava');
SELECT throws_ok(
  $$SELECT public.agenda_contato_editar((SELECT id FROM public.get_agenda_contatos('a6e0f000-0000-4000-8000-00000000000a') WHERE lead_name = 'Alfa Bar'),
           NULL, NULL, NULL)$$,
  '22023', NULL, 'AE: sem data é recusado');

-- Vend 3 não vê a agenda do Vend 2.
SELECT pg_temp.como('a6e0f000-0000-4000-8000-0000000000a3');
SELECT throws_ok(
  $$SELECT public.agenda_contato_editar(current_setting('test.agenda_id')::uuid, current_date + 9, NULL, NULL)$$,
  'P0002', NULL, 'AE: membro não edita a agenda de outro membro (não encontrada)');

-- Admin edita a do Vend 2; o dono não muda.
SELECT pg_temp.como('a6e0f000-0000-4000-8000-0000000000a1');
SELECT lives_ok(
  $$SELECT public.agenda_contato_editar((SELECT id FROM public.get_agenda_contatos('a6e0f000-0000-4000-8000-00000000000a') WHERE lead_name = 'Alfa Bar'),
           current_date + 5, 'Admin ajustou', NULL)$$,
  'AE: admin edita a agenda da equipe');
SELECT is(
  (SELECT (data_agenda - current_date, owner_name)::text FROM public.get_agenda_contatos('a6e0f000-0000-4000-8000-00000000000a') WHERE lead_name = 'Alfa Bar'),
  '(5,"Vend 2")',
  'AE: a edição do admin não troca o dono');

-- Agenda fechada não se edita.
SELECT pg_temp.como('a6e0f000-0000-4000-8000-0000000000a2');
SELECT public.agenda_contato_concluir((SELECT id FROM public.get_agenda_contatos('a6e0f000-0000-4000-8000-00000000000a') WHERE lead_name = 'Alfa Bar'));
SELECT throws_ok(
  $$SELECT public.agenda_contato_editar(current_setting('test.agenda_id')::uuid, current_date + 9, NULL, NULL)$$,
  'P0002', NULL, 'AE: agenda fechada não se edita');

-- Outra org.
SELECT pg_temp.como('a6e0f000-0000-4000-8000-0000000000b1');
SELECT throws_ok(
  $$SELECT public.agenda_contato_editar('a6e0f000-0000-4000-8000-0000000009a9', current_date, NULL, NULL)$$,
  'P0002', NULL, 'AE: id que a pessoa não enxerga = não encontrada');

-- ===========================================================================
-- (RP) participantes — Vend 2 edita a reunião
-- ===========================================================================
SELECT pg_temp.como('a6e0f000-0000-4000-8000-0000000000a2');
SELECT lives_ok(
  $$SELECT public.reuniao_definir_participantes('a6e0f000-0000-4000-8000-0000000004a1',
           ARRAY['a6e0f000-0000-4000-8000-0000000001a2','a6e0f000-0000-4000-8000-0000000001a3']::uuid[])$$,
  'RP: define dois participantes');
SELECT is(pg_temp.participantes(), 'Vend 2,Vend 3', 'RP: a reunião fica com os dois');
SELECT lives_ok(
  $$SELECT public.reuniao_definir_participantes('a6e0f000-0000-4000-8000-0000000004a1', ARRAY['a6e0f000-0000-4000-8000-0000000001a3']::uuid[])$$,
  'RP: tira um');
SELECT is(pg_temp.participantes(), 'Vend 3', 'RP: quem saiu da lista sai da reunião');
SELECT public.reuniao_definir_participantes('a6e0f000-0000-4000-8000-0000000004a1', ARRAY['a6e0f000-0000-4000-8000-0000000001a3','a6e0f000-0000-4000-8000-0000000001a3']::uuid[]);
SELECT is(pg_temp.participantes(), 'Vend 3', 'RP: repetir (e repetir id) não duplica nem muda nada');
SELECT throws_ok(
  $$SELECT public.reuniao_definir_participantes('a6e0f000-0000-4000-8000-0000000004a1', ARRAY['a6e0f000-0000-4000-8000-0000000001b1']::uuid[])$$,
  '22023', NULL, 'RP: membro de OUTRA org não entra');
SELECT throws_ok(
  $$SELECT public.reuniao_definir_participantes('a6e0f000-0000-4000-8000-0000000004a1',
           ARRAY['a6e0f000-0000-4000-8000-0000000001a3','a6e0f000-0000-4000-8000-0000000001a4']::uuid[])$$,
  '22023', NULL, 'RP: membro inativo não entra');
SELECT is(pg_temp.participantes(), 'Vend 3', 'RP: a recusa não mexeu em nada');

-- Vend 3 sai da equipe: continua na reunião quando ela é editada.
RESET role;
SET LOCAL role postgres;
UPDATE public.team_members SET is_active = false WHERE id = 'a6e0f000-0000-4000-8000-0000000001a3';
SET LOCAL role authenticated;
SELECT pg_temp.como('a6e0f000-0000-4000-8000-0000000000a2');
SELECT lives_ok(
  $$SELECT public.reuniao_definir_participantes('a6e0f000-0000-4000-8000-0000000004a1',
           ARRAY['a6e0f000-0000-4000-8000-0000000001a3','a6e0f000-0000-4000-8000-0000000001a2']::uuid[])$$,
  'RP: quem já participava fica mesmo inativo');
SELECT lives_ok(
  $$SELECT public.reuniao_definir_participantes('a6e0f000-0000-4000-8000-0000000004a1', NULL)$$,
  'RP: lista nula = ninguém');
SELECT is(pg_temp.participantes(), '', 'RP: lista nula tira todos');

-- Outra org não enxerga a reunião.
SELECT pg_temp.como('a6e0f000-0000-4000-8000-0000000000b1');
SELECT throws_ok(
  $$SELECT public.reuniao_definir_participantes('a6e0f000-0000-4000-8000-0000000004a1', ARRAY['a6e0f000-0000-4000-8000-0000000001b1']::uuid[])$$,
  'P0002', NULL, 'RP: reunião de outra org = não encontrada');

-- ===========================================================================
-- (SG)
-- ===========================================================================
RESET role;
SET LOCAL role postgres;
SELECT is(
  (SELECT (bool_or(prosecdef),
           bool_or(has_function_privilege('anon', p.oid, 'EXECUTE')),
           bool_and(has_function_privilege('authenticated', p.oid, 'EXECUTE')))::text
     FROM pg_proc p WHERE p.oid IN ('public.agenda_contato_editar(uuid,date,text,uuid)'::regprocedure,
                                    'public.reuniao_definir_participantes(uuid,uuid[])'::regprocedure)),
  '(f,f,t)', 'SG: as duas INVOKER, anon sem EXECUTE, authenticated com');

SELECT * FROM finish();
ROLLBACK;
