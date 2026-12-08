-- supabase/tests/aviso_mensagem_vendedora_so_do_dono_test.sql
--
-- pgTAP: com a flag aviso_mensagem_vendedora_so_do_dono, a vendedora vinculada ao
-- número só é avisada de conversa de lead dela (principal ou co-dona). Contato
-- sem lead e lead de outra pessoa não avisam ninguém, e a regra das admins
-- (aviso_mensagem_admin_so_proprias) não promove a admin a "única destinatária".
-- Flag desligada = comportamento anterior.
-- Migration: 20280209000000_aviso_mensagem_vendedora_so_do_dono.sql
--
-- Sem efeito colateral: transação revertida no fim.

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap;

SELECT plan(8);

-- Fixtures com os gatilhos de aplicação desligados (idioma de
-- aviso_mensagem_admin_so_proprias_test.sql).
SET LOCAL role postgres;
SET LOCAL session_replication_role = replica;

-- Duas admins (A atende, B só supervisiona) e uma vendedora (V).
-- chip_v: número da vendedora, com as duas admins vinculadas.
-- chip_a: número só da admin A.
CREATE TEMP TABLE _f (
  org uuid, u_a uuid, u_b uuid, u_v uuid, tm_a uuid, tm_b uuid, tm_v uuid,
  chip_v uuid, chip_a uuid, lead_v uuid, lead_a uuid, lead_co uuid
) ON COMMIT DROP;

INSERT INTO _f VALUES (
  'c1000000-0000-0000-0000-000000000001', -- org
  'c2000000-0000-0000-0000-00000000000a', -- u_a
  'c2000000-0000-0000-0000-00000000000b', -- u_b
  'c2000000-0000-0000-0000-00000000000c', -- u_v
  'c3000000-0000-0000-0000-00000000000a', -- tm_a
  'c3000000-0000-0000-0000-00000000000b', -- tm_b
  'c3000000-0000-0000-0000-00000000000c', -- tm_v
  'c4000000-0000-0000-0000-00000000000c', -- chip_v
  'c4000000-0000-0000-0000-00000000000a', -- chip_a
  'c5000000-0000-0000-0000-00000000000c', -- lead_v
  'c5000000-0000-0000-0000-00000000000a', -- lead_a
  'c5000000-0000-0000-0000-0000000000cc'  -- lead_co
);

INSERT INTO auth.users (id, email)
SELECT u_a, 'admin-a-vd@example.test' FROM _f UNION ALL
SELECT u_b, 'admin-b-vd@example.test' FROM _f UNION ALL
SELECT u_v, 'vendedora-vd@example.test' FROM _f;

INSERT INTO public.organizations (id, name, slug, feature_flags)
SELECT org, 'Vendedora Só Do Dono Fixture', 'vendedora-so-do-dono-fixture',
       '{"aviso_mensagem_admin_so_proprias": true, "aviso_mensagem_vendedora_so_do_dono": true}'::jsonb
FROM _f;

INSERT INTO public.team_members (id, organization_id, user_id, name, role, is_active)
SELECT tm_a, org, u_a, 'Admin Atende', 'admin'::public.app_role, true FROM _f UNION ALL
SELECT tm_b, org, u_b, 'Admin Supervisiona', 'admin'::public.app_role, true FROM _f UNION ALL
SELECT tm_v, org, u_v, 'Vendedora', 'member'::public.app_role, true FROM _f;

INSERT INTO public.leads (id, organization_id, name, sale_responsible_id)
SELECT lead_v,  org, 'Lead da Vendedora', tm_v FROM _f UNION ALL
SELECT lead_a,  org, 'Lead da Admin',     tm_a FROM _f UNION ALL
SELECT lead_co, org, 'Lead com Co-dona',  tm_a FROM _f;

-- lead_co: principal é a admin A; a vendedora entra como co-dona.
INSERT INTO public.lead_owners (organization_id, lead_id, team_member_id, role, is_primary, source)
SELECT org, lead_co, tm_v, 'co', false, 'manual' FROM _f;

INSERT INTO public.whatsapp_instances (id, organization_id, instance_name)
SELECT chip_v, org, 'Chip Vendedora' FROM _f UNION ALL
SELECT chip_a, org, 'Chip Admin' FROM _f;

INSERT INTO public.whatsapp_instance_allowed_members (whatsapp_instance_id, team_member_id)
SELECT chip_v, tm_v FROM _f UNION ALL
SELECT chip_v, tm_a FROM _f UNION ALL
SELECT chip_v, tm_b FROM _f UNION ALL
SELECT chip_a, tm_a FROM _f;

SET LOCAL session_replication_role = DEFAULT;

CREATE FUNCTION pg_temp.quem_recebeu(p_phone text) RETURNS text[] LANGUAGE sql AS $$
  SELECT COALESCE(array_agg(tm.name ORDER BY tm.name), ARRAY[]::text[])
  FROM public.notifications n
  JOIN public.team_members tm ON tm.user_id = n.user_id AND tm.organization_id = n.organization_id
  WHERE n.type = 'lead_message' AND n.group_key LIKE '%:' || p_phone
    AND n.organization_id = 'c1000000-0000-0000-0000-000000000001';
$$;

INSERT INTO public.whatsapp_messages
  (organization_id, instance_id, message_id, remote_jid, phone_number, direction, lead_id, content)
SELECT org, chip_v, 'm1', '5548999100001@s.whatsapp.net', '5548999100001', 'incoming', lead_v,  'lead da vendedora' FROM _f UNION ALL
SELECT org, chip_v, 'm2', '5548999100002@s.whatsapp.net', '5548999100002', 'incoming', lead_a,  'lead da admin no chip da vendedora' FROM _f UNION ALL
SELECT org, chip_v, 'm3', '5548999100003@s.whatsapp.net', '5548999100003', 'incoming', NULL,    'contato sem lead' FROM _f UNION ALL
SELECT org, chip_v, 'm4', '5548999100004@s.whatsapp.net', '5548999100004', 'incoming', lead_co, 'lead com a vendedora co-dona' FROM _f UNION ALL
SELECT org, chip_a, 'm5', '5548999100005@s.whatsapp.net', '5548999100005', 'incoming', lead_v,  'lead da vendedora no chip da admin' FROM _f;

SELECT is(pg_temp.quem_recebeu('5548999100001'), ARRAY['Vendedora'],
  'lead da vendedora no número dela: só ela é avisada');

SELECT is(pg_temp.quem_recebeu('5548999100002'), ARRAY['Admin Atende'],
  'lead da admin no número da vendedora: a vendedora não é avisada, a admin dona sim');

SELECT is(pg_temp.quem_recebeu('5548999100003'), ARRAY[]::text[],
  'contato sem lead no número da vendedora: ninguém é avisado, nem as admins viram destinatárias');

SELECT is(pg_temp.quem_recebeu('5548999100004'), ARRAY['Admin Atende', 'Vendedora'],
  'co-dona (lead_owners) é avisada junto com a dona principal');

SELECT is(pg_temp.quem_recebeu('5548999100005'), ARRAY['Admin Atende'],
  'número só da admin: ela continua avisada (ninguém mais é vinculado)');

-- Só a flag das vendedoras desligada: o contato sem lead volta para ela, as
-- admins seguem fora.
UPDATE public.organizations
   SET feature_flags = feature_flags - 'aviso_mensagem_vendedora_so_do_dono'
 WHERE id = 'c1000000-0000-0000-0000-000000000001';

INSERT INTO public.whatsapp_messages
  (organization_id, instance_id, message_id, remote_jid, phone_number, direction, lead_id, content)
SELECT org, chip_v, 'm6', '5548999100006@s.whatsapp.net', '5548999100006', 'incoming', NULL, 'sem lead, flag da vendedora desligada' FROM _f;

SELECT is(pg_temp.quem_recebeu('5548999100006'), ARRAY['Vendedora'],
  'flag da vendedora desligada: contato sem lead volta a avisá-la, e as admins seguem fora');

-- As duas desligadas: comportamento anterior, todo vinculado é avisado.
UPDATE public.organizations
   SET feature_flags = feature_flags - 'aviso_mensagem_admin_so_proprias'
 WHERE id = 'c1000000-0000-0000-0000-000000000001';

INSERT INTO public.whatsapp_messages
  (organization_id, instance_id, message_id, remote_jid, phone_number, direction, lead_id, content)
SELECT org, chip_v, 'm7', '5548999100007@s.whatsapp.net', '5548999100007', 'incoming', NULL, 'sem lead, flags desligadas' FROM _f;

SELECT is(pg_temp.quem_recebeu('5548999100007'), ARRAY['Admin Atende', 'Admin Supervisiona', 'Vendedora'],
  'flags desligadas: todo vinculado ao número é avisado (comportamento anterior)');

-- Só a flag das vendedoras ligada: admin sem a regra própria continua avisada.
UPDATE public.organizations
   SET feature_flags = feature_flags || '{"aviso_mensagem_vendedora_so_do_dono": true}'::jsonb
 WHERE id = 'c1000000-0000-0000-0000-000000000001';

INSERT INTO public.whatsapp_messages
  (organization_id, instance_id, message_id, remote_jid, phone_number, direction, lead_id, content)
SELECT org, chip_v, 'm8', '5548999100008@s.whatsapp.net', '5548999100008', 'incoming', NULL, 'sem lead, só flag da vendedora' FROM _f;

SELECT is(pg_temp.quem_recebeu('5548999100008'), ARRAY['Admin Atende', 'Admin Supervisiona'],
  'só a flag da vendedora: ela sai, as admins (sem a regra delas) seguem avisadas');

SELECT * FROM finish();

ROLLBACK;
