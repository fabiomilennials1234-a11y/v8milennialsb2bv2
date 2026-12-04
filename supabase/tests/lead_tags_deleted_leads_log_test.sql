-- supabase/tests/lead_tags_deleted_leads_log_test.sql
--
-- Migration 20280204000000_lead_tags_deleted_leads_log_so_leads_visiveis.sql.
-- Vendedor "só os meus" não lê etiqueta de lead de colega nem o log de leads
-- apagados; admin e quem tem leads.view_all seguem vendo tudo.
--
--   (TG) lead_tags: vendedor vê só o vínculo do lead dele; não apaga o do colega.
--   (LG) deleted_leads_log: vendedor "só os meus" não vê; view_all e admin veem.
--   (AD) admin vê tudo.
--
-- Roda inteiro em transação revertida.

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap;

SELECT plan(8);

SET LOCAL role postgres;
SET LOCAL session_replication_role = replica;

INSERT INTO public.organizations (id, name, slug, timezone, feature_flags) VALUES
  ('b7e1d000-0000-4000-8000-00000000000a', 'Org LT A', 'org-lt-a', 'America/Sao_Paulo', '{}'::jsonb)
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
    ('b7e1d000-0000-4000-8000-0000000000a1', 'lt-admin@test.local'),
    ('b7e1d000-0000-4000-8000-0000000000a2', 'lt-vend2@test.local'),
    ('b7e1d000-0000-4000-8000-0000000000a3', 'lt-vend3@test.local'),
    ('b7e1d000-0000-4000-8000-0000000000a4', 'lt-vend4@test.local')
  ) AS u(id, email)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.team_members (id, organization_id, user_id, name, role, is_active) VALUES
  ('b7e1d000-0000-4000-8000-0000000001a1', 'b7e1d000-0000-4000-8000-00000000000a', 'b7e1d000-0000-4000-8000-0000000000a1', 'Admin LT', 'admin',  true),
  ('b7e1d000-0000-4000-8000-0000000001a2', 'b7e1d000-0000-4000-8000-00000000000a', 'b7e1d000-0000-4000-8000-0000000000a2', 'Vend 2',   'member', true),
  ('b7e1d000-0000-4000-8000-0000000001a3', 'b7e1d000-0000-4000-8000-00000000000a', 'b7e1d000-0000-4000-8000-0000000000a3', 'Vend 3',   'member', true),
  ('b7e1d000-0000-4000-8000-0000000001a4', 'b7e1d000-0000-4000-8000-00000000000a', 'b7e1d000-0000-4000-8000-0000000000a4', 'Vend 4',   'member', true)
ON CONFLICT (id) DO NOTHING;

-- Padrão da org: vendedor só vê o que é seu.
INSERT INTO public.organization_feature_defaults (organization_id, feature_key, enabled) VALUES
  ('b7e1d000-0000-4000-8000-00000000000a', 'leads.view_all', false),
  ('b7e1d000-0000-4000-8000-00000000000a', 'leads.view_subordinates', false),
  ('b7e1d000-0000-4000-8000-00000000000a', 'leads.view_unassigned', false);

-- Vend 4 é exceção: vê todos os leads.
INSERT INTO public.member_feature_permissions (team_member_id, organization_id, feature_key, enabled) VALUES
  ('b7e1d000-0000-4000-8000-0000000001a4', 'b7e1d000-0000-4000-8000-00000000000a', 'leads.view_all', true);

-- Cada vendedor é closer de um lead.
INSERT INTO public.leads (id, organization_id, name, phone, origin, closer_id) VALUES
  ('b7e1d000-0000-4000-8000-0000000002a2', 'b7e1d000-0000-4000-8000-00000000000a', 'Lead do 2', '5548999990012', 'meta_ads', 'b7e1d000-0000-4000-8000-0000000001a2'),
  ('b7e1d000-0000-4000-8000-0000000002a3', 'b7e1d000-0000-4000-8000-00000000000a', 'Lead do 3', '5548999990013', 'meta_ads', 'b7e1d000-0000-4000-8000-0000000001a3');

INSERT INTO public.tags (id, organization_id, name) VALUES
  ('b7e1d000-0000-4000-8000-0000000003a1', 'b7e1d000-0000-4000-8000-00000000000a', 'Quente');

INSERT INTO public.lead_tags (lead_id, tag_id) VALUES
  ('b7e1d000-0000-4000-8000-0000000002a2', 'b7e1d000-0000-4000-8000-0000000003a1'),
  ('b7e1d000-0000-4000-8000-0000000002a3', 'b7e1d000-0000-4000-8000-0000000003a1');

INSERT INTO public.deleted_leads_log (organization_id, lead_id, lead_name, lead_phone, delete_type, snapshot) VALUES
  ('b7e1d000-0000-4000-8000-00000000000a', 'b7e1d000-0000-4000-8000-0000000002f9', 'Apagado', '5548999990099', 'hard', '{}'::jsonb);

SET LOCAL session_replication_role = origin;

CREATE FUNCTION pg_temp.como(p_user text) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  SELECT NULL::void
$$;
GRANT EXECUTE ON FUNCTION pg_temp.como(text) TO authenticated;

SET LOCAL role authenticated;

-- ===========================================================================
-- Vend 2 (membro, "só os meus")
-- ===========================================================================
SELECT pg_temp.como('b7e1d000-0000-4000-8000-0000000000a2');

SELECT is(
  (SELECT string_agg(lead_id::text, ',') FROM public.lead_tags),
  'b7e1d000-0000-4000-8000-0000000002a2',
  'TG: vendedor vê só o vínculo de etiqueta do lead dele');

SELECT is(
  (SELECT count(*)::int FROM public.lead_tags WHERE lead_id = 'b7e1d000-0000-4000-8000-0000000002a3'),
  0, 'TG: não vê o vínculo do lead do colega');

WITH apagados AS (
  DELETE FROM public.lead_tags WHERE lead_id = 'b7e1d000-0000-4000-8000-0000000002a3' RETURNING 1
)
SELECT is((SELECT count(*)::int FROM apagados), 0, 'TG: não apaga a etiqueta do lead do colega');

SELECT is(
  (SELECT count(*)::int FROM public.deleted_leads_log),
  0, 'LG: vendedor "só os meus" não lê o log de leads apagados');

-- ===========================================================================
-- Vend 4 (view_all) e Admin: seguem vendo tudo
-- ===========================================================================
SELECT pg_temp.como('b7e1d000-0000-4000-8000-0000000000a4');

SELECT is(
  (SELECT (SELECT count(*) FROM public.lead_tags)::text || '/' || (SELECT count(*) FROM public.deleted_leads_log)::text),
  '2/1', 'LG/TG: com leads.view_all vê as etiquetas e o log');

SELECT pg_temp.como('b7e1d000-0000-4000-8000-0000000000a1');

SELECT is(
  (SELECT count(*)::int FROM public.lead_tags),
  2, 'AD: admin vê todas as etiquetas');

SELECT is(
  (SELECT count(*)::int FROM public.deleted_leads_log),
  1, 'AD: admin vê o log de leads apagados');

-- Vend 3 vê o dele e só o dele (simetria)
SELECT pg_temp.como('b7e1d000-0000-4000-8000-0000000000a3');

SELECT is(
  (SELECT string_agg(lead_id::text, ',') FROM public.lead_tags),
  'b7e1d000-0000-4000-8000-0000000002a3',
  'TG: o outro vendedor também só vê o dele');

SELECT * FROM finish();

ROLLBACK;
