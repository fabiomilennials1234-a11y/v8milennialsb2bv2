-- supabase/tests/aviso_mensagem_admin_so_do_proprio_numero_test.sql
--
-- pgTAP: com a flag aviso_mensagem_admin_so_do_proprio_numero, a admin só é
-- avisada de mensagem em número SEM não-admin ativo vinculado. Em número de
-- vendedora nunca, nem quando o lead é dela. Flag desligada = regra anterior
-- (admin dona do lead continua avisada).
-- Migration: 20280210000000_aviso_mensagem_admin_so_do_proprio_numero.sql
--
-- Sem efeito colateral: transação revertida no fim.

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap;

SELECT plan(8);

SET LOCAL role postgres;
SET LOCAL session_replication_role = replica;

-- Admins A e B, vendedora V.
-- chip_v: número da vendedora, com A e B vinculadas (supervisão).
-- chip_a: só A. chip_b: só B. chip_ab: A e B, nenhuma vendedora.
CREATE TEMP TABLE _f (
  org uuid, u_a uuid, u_b uuid, u_v uuid, tm_a uuid, tm_b uuid, tm_v uuid,
  chip_v uuid, chip_a uuid, chip_b uuid, chip_ab uuid, lead_v uuid, lead_a uuid
) ON COMMIT DROP;

INSERT INTO _f VALUES (
  'd1000000-0000-0000-0000-000000000001', -- org
  'd2000000-0000-0000-0000-00000000000a', -- u_a
  'd2000000-0000-0000-0000-00000000000b', -- u_b
  'd2000000-0000-0000-0000-00000000000c', -- u_v
  'd3000000-0000-0000-0000-00000000000a', -- tm_a
  'd3000000-0000-0000-0000-00000000000b', -- tm_b
  'd3000000-0000-0000-0000-00000000000c', -- tm_v
  'd4000000-0000-0000-0000-00000000000c', -- chip_v
  'd4000000-0000-0000-0000-00000000000a', -- chip_a
  'd4000000-0000-0000-0000-00000000000b', -- chip_b
  'd4000000-0000-0000-0000-0000000000ab', -- chip_ab
  'd5000000-0000-0000-0000-00000000000c', -- lead_v
  'd5000000-0000-0000-0000-00000000000a'  -- lead_a
);

INSERT INTO auth.users (id, email)
SELECT u_a, 'admin-a-np@example.test' FROM _f UNION ALL
SELECT u_b, 'admin-b-np@example.test' FROM _f UNION ALL
SELECT u_v, 'vendedora-np@example.test' FROM _f;

INSERT INTO public.organizations (id, name, slug, feature_flags)
SELECT org, 'Admin Só Do Número Fixture', 'admin-so-do-numero-fixture',
       '{"aviso_mensagem_admin_so_proprias": true,
         "aviso_mensagem_vendedora_so_do_dono": true,
         "aviso_mensagem_admin_so_do_proprio_numero": true}'::jsonb
FROM _f;

INSERT INTO public.team_members (id, organization_id, user_id, name, role, is_active)
SELECT tm_a, org, u_a, 'Admin Atende', 'admin'::public.app_role, true FROM _f UNION ALL
SELECT tm_b, org, u_b, 'Admin Supervisiona', 'admin'::public.app_role, true FROM _f UNION ALL
SELECT tm_v, org, u_v, 'Vendedora', 'member'::public.app_role, true FROM _f;

INSERT INTO public.leads (id, organization_id, name, sale_responsible_id)
SELECT lead_v, org, 'Lead da Vendedora', tm_v FROM _f UNION ALL
SELECT lead_a, org, 'Lead da Admin',     tm_a FROM _f;

INSERT INTO public.whatsapp_instances (id, organization_id, instance_name)
SELECT chip_v,  org, 'Chip Vendedora' FROM _f UNION ALL
SELECT chip_a,  org, 'Chip Admin A' FROM _f UNION ALL
SELECT chip_b,  org, 'Chip Admin B' FROM _f UNION ALL
SELECT chip_ab, org, 'Chip Admins' FROM _f;

INSERT INTO public.whatsapp_instance_allowed_members (whatsapp_instance_id, team_member_id)
SELECT chip_v, tm_v FROM _f UNION ALL
SELECT chip_v, tm_a FROM _f UNION ALL
SELECT chip_v, tm_b FROM _f UNION ALL
SELECT chip_a, tm_a FROM _f UNION ALL
SELECT chip_b, tm_b FROM _f UNION ALL
SELECT chip_ab, tm_a FROM _f UNION ALL
SELECT chip_ab, tm_b FROM _f;

SET LOCAL session_replication_role = DEFAULT;

CREATE FUNCTION pg_temp.quem_recebeu(p_phone text) RETURNS text[] LANGUAGE sql AS $$
  SELECT COALESCE(array_agg(tm.name ORDER BY tm.name), ARRAY[]::text[])
  FROM public.notifications n
  JOIN public.team_members tm ON tm.user_id = n.user_id AND tm.organization_id = n.organization_id
  WHERE n.type = 'lead_message' AND n.group_key LIKE '%:' || p_phone
    AND n.organization_id = 'd1000000-0000-0000-0000-000000000001';
$$;

INSERT INTO public.whatsapp_messages
  (organization_id, instance_id, message_id, remote_jid, phone_number, direction, lead_id, content)
SELECT org, chip_v,  'm1', '5548999200001@s.whatsapp.net', '5548999200001', 'incoming', lead_v, 'lead da vendedora no número dela' FROM _f UNION ALL
SELECT org, chip_v,  'm2', '5548999200002@s.whatsapp.net', '5548999200002', 'incoming', lead_a, 'lead da admin no número da vendedora' FROM _f UNION ALL
SELECT org, chip_v,  'm3', '5548999200003@s.whatsapp.net', '5548999200003', 'incoming', NULL,   'contato sem lead no número da vendedora' FROM _f UNION ALL
SELECT org, chip_a,  'm4', '5548999200004@s.whatsapp.net', '5548999200004', 'incoming', lead_v, 'lead da vendedora no número da admin A' FROM _f UNION ALL
SELECT org, chip_b,  'm5', '5548999200005@s.whatsapp.net', '5548999200005', 'incoming', NULL,   'sem lead no número da admin B' FROM _f UNION ALL
SELECT org, chip_ab, 'm6', '5548999200006@s.whatsapp.net', '5548999200006', 'incoming', NULL,   'sem lead no número das duas admins' FROM _f;

SELECT is(pg_temp.quem_recebeu('5548999200001'), ARRAY['Vendedora'],
  'número da vendedora, lead dela: só ela é avisada, as admins vinculadas não');

SELECT is(pg_temp.quem_recebeu('5548999200002'), ARRAY[]::text[],
  'número da vendedora, lead da admin A: ninguém (a vendedora não é dona; a admin não ouve número alheio)');

SELECT is(pg_temp.quem_recebeu('5548999200003'), ARRAY[]::text[],
  'número da vendedora, contato sem lead: ninguém');

SELECT is(pg_temp.quem_recebeu('5548999200004'), ARRAY['Admin Atende'],
  'número só da admin A: ela é avisada, mesmo com lead de vendedora');

SELECT is(pg_temp.quem_recebeu('5548999200005'), ARRAY['Admin Supervisiona'],
  'número só da admin B: só ela');

SELECT is(pg_temp.quem_recebeu('5548999200006'), ARRAY['Admin Atende', 'Admin Supervisiona'],
  'número só de admins, sem vendedora: as duas vinculadas são avisadas');

-- Vendedora inativa não conta como "tem vendedora": o número volta a ser de admin.
SET LOCAL session_replication_role = replica;
UPDATE public.team_members SET is_active = false WHERE id = 'd3000000-0000-0000-0000-00000000000c';
SET LOCAL session_replication_role = DEFAULT;

INSERT INTO public.whatsapp_messages
  (organization_id, instance_id, message_id, remote_jid, phone_number, direction, lead_id, content)
SELECT org, chip_v, 'm7', '5548999200007@s.whatsapp.net', '5548999200007', 'incoming', NULL, 'vendedora inativa' FROM _f;

SELECT is(pg_temp.quem_recebeu('5548999200007'), ARRAY['Admin Atende', 'Admin Supervisiona'],
  'vendedora inativa no número: ele passa a ser só das admins vinculadas');

-- Flag do número desligada: regra anterior (admin dona do lead continua avisada).
UPDATE public.organizations
   SET feature_flags = feature_flags - 'aviso_mensagem_admin_so_do_proprio_numero'
 WHERE id = 'd1000000-0000-0000-0000-000000000001';
SET LOCAL session_replication_role = replica;
UPDATE public.team_members SET is_active = true WHERE id = 'd3000000-0000-0000-0000-00000000000c';
SET LOCAL session_replication_role = DEFAULT;

INSERT INTO public.whatsapp_messages
  (organization_id, instance_id, message_id, remote_jid, phone_number, direction, lead_id, content)
SELECT org, chip_v, 'm8', '5548999200008@s.whatsapp.net', '5548999200008', 'incoming', lead_a, 'flag do número desligada' FROM _f;

SELECT is(pg_temp.quem_recebeu('5548999200008'), ARRAY['Admin Atende'],
  'flag do número desligada: a admin dona do lead volta a ser avisada (regra de 20280201)');

SELECT * FROM finish();

ROLLBACK;
