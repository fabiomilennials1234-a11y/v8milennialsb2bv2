-- supabase/tests/aviso_mensagem_admin_so_proprias_test.sql
--
-- pgTAP: com a flag aviso_mensagem_admin_so_proprias, o admin vinculado ao
-- número da vendedora deixa de receber o aviso da conversa dela. Continua
-- recebendo o que é dele: lead dele (principal ou co-dono) e conversa que
-- nenhum não-admin recebe. Flag desligada = comportamento anterior.
-- Migration: 20280201000000_aviso_mensagem_admin_so_proprias.sql
--
-- Sem efeito colateral: transação revertida no fim.

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap;

SELECT plan(7);

-- Fixtures com os gatilhos de aplicação desligados (idioma de
-- avisos_produtores_test.sql): o limite de assentos exige contexto de org.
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
  'b1000000-0000-0000-0000-000000000001', -- org
  'b2000000-0000-0000-0000-00000000000a', -- u_a
  'b2000000-0000-0000-0000-00000000000b', -- u_b
  'b2000000-0000-0000-0000-00000000000c', -- u_v
  'b3000000-0000-0000-0000-00000000000a', -- tm_a
  'b3000000-0000-0000-0000-00000000000b', -- tm_b
  'b3000000-0000-0000-0000-00000000000c', -- tm_v
  'b4000000-0000-0000-0000-00000000000c', -- chip_v
  'b4000000-0000-0000-0000-00000000000a', -- chip_a
  'b5000000-0000-0000-0000-00000000000c', -- lead_v
  'b5000000-0000-0000-0000-00000000000a', -- lead_a
  'b5000000-0000-0000-0000-0000000000cc'  -- lead_co
);

INSERT INTO auth.users (id, email)
SELECT u_a, 'admin-a@example.test' FROM _f UNION ALL
SELECT u_b, 'admin-b@example.test' FROM _f UNION ALL
SELECT u_v, 'vendedora@example.test' FROM _f;

INSERT INTO public.organizations (id, name, slug, feature_flags)
SELECT org, 'Admin Só Próprias Fixture', 'admin-so-proprias-fixture',
       '{"aviso_mensagem_admin_so_proprias": true}'::jsonb
FROM _f;

INSERT INTO public.team_members (id, organization_id, user_id, name, role, is_active)
SELECT tm_a, org, u_a, 'Admin Atende', 'admin'::public.app_role, true FROM _f UNION ALL
SELECT tm_b, org, u_b, 'Admin Supervisiona', 'admin'::public.app_role, true FROM _f UNION ALL
SELECT tm_v, org, u_v, 'Vendedora', 'member'::public.app_role, true FROM _f;

INSERT INTO public.leads (id, organization_id, name, sale_responsible_id)
SELECT lead_v,  org, 'Lead da Vendedora', tm_v FROM _f UNION ALL
SELECT lead_a,  org, 'Lead da Admin',     tm_a FROM _f UNION ALL
SELECT lead_co, org, 'Lead com Co-dona',  tm_v FROM _f;

INSERT INTO public.lead_owners (organization_id, lead_id, team_member_id, role, is_primary, source)
SELECT org, lead_co, tm_a, 'co', false, 'manual' FROM _f;

INSERT INTO public.whatsapp_instances (id, organization_id, instance_name)
SELECT chip_v, org, 'Chip Vendedora' FROM _f UNION ALL
SELECT chip_a, org, 'Chip Admin' FROM _f;

INSERT INTO public.whatsapp_instance_allowed_members (whatsapp_instance_id, team_member_id)
SELECT chip_v, tm_v FROM _f UNION ALL
SELECT chip_v, tm_a FROM _f UNION ALL
SELECT chip_v, tm_b FROM _f UNION ALL
SELECT chip_a, tm_a FROM _f;

SET LOCAL session_replication_role = DEFAULT;

-- Quem recebeu o aviso de um telefone: nomes em ordem, para o is() ler fácil.
CREATE FUNCTION pg_temp.quem_recebeu(p_phone text) RETURNS text[] LANGUAGE sql AS $$
  SELECT COALESCE(array_agg(tm.name ORDER BY tm.name), ARRAY[]::text[])
  FROM public.notifications n
  JOIN public.team_members tm ON tm.user_id = n.user_id AND tm.organization_id = n.organization_id
  WHERE n.type = 'lead_message' AND n.group_key LIKE '%:' || p_phone
    AND n.organization_id = 'b1000000-0000-0000-0000-000000000001';
$$;

-- Telefones fora de qualquer lead da fixture: nenhum gatilho de vínculo por
-- telefone muda o lead_id que o teste escolheu.
INSERT INTO public.whatsapp_messages
  (organization_id, instance_id, message_id, remote_jid, phone_number, direction, lead_id, content)
SELECT org, chip_v, 'm1', '5548999000001@s.whatsapp.net', '5548999000001', 'incoming', lead_v,  'conversa da vendedora' FROM _f UNION ALL
SELECT org, chip_v, 'm2', '5548999000002@s.whatsapp.net', '5548999000002', 'incoming', lead_a,  'lead da admin no chip da vendedora' FROM _f UNION ALL
SELECT org, chip_v, 'm3', '5548999000003@s.whatsapp.net', '5548999000003', 'incoming', NULL,    'contato sem lead' FROM _f UNION ALL
SELECT org, chip_a, 'm4', '5548999000004@s.whatsapp.net', '5548999000004', 'incoming', lead_v,  'lead da vendedora no chip da admin' FROM _f UNION ALL
SELECT org, chip_v, 'm5', '5548999000005@s.whatsapp.net', '5548999000005', 'incoming', lead_co, 'lead com co-dona' FROM _f;

SELECT is(pg_temp.quem_recebeu('5548999000001'), ARRAY['Vendedora'],
  'conversa de lead da vendedora no número dela: só a vendedora é avisada');

SELECT is(pg_temp.quem_recebeu('5548999000002'), ARRAY['Admin Atende', 'Vendedora'],
  'lead da admin no número da vendedora: a admin dona continua avisada, a outra admin não');

SELECT is(pg_temp.quem_recebeu('5548999000003'), ARRAY['Vendedora'],
  'contato sem lead no número da vendedora: só a vendedora');

SELECT is(pg_temp.quem_recebeu('5548999000004'), ARRAY['Admin Atende'],
  'número só da admin: ela recebe mesmo com lead de outra dona (ninguém mais anunciaria)');

SELECT is(pg_temp.quem_recebeu('5548999000005'), ARRAY['Admin Atende', 'Vendedora'],
  'co-dona do lead (lead_owners role co) continua avisada');

-- Rajada na mesma conversa coalesce como antes, só para quem recebe.
INSERT INTO public.whatsapp_messages
  (organization_id, instance_id, message_id, remote_jid, phone_number, direction, lead_id, content)
SELECT org, chip_v, 'm1b', '5548999000001@s.whatsapp.net', '5548999000001', 'incoming', lead_v, 'de novo' FROM _f;

SELECT is(
  (SELECT ARRAY[count(*)::int, max(event_count)] FROM public.notifications
    WHERE type = 'lead_message' AND group_key LIKE '%:5548999000001'),
  ARRAY[1, 2],
  'segunda mensagem engorda o aviso da vendedora; nenhum aviso nasce para as admins'
);

-- Flag desligada: comportamento anterior, todo vinculado ao número é avisado.
UPDATE public.organizations
   SET feature_flags = feature_flags - 'aviso_mensagem_admin_so_proprias'
 WHERE id = 'b1000000-0000-0000-0000-000000000001';

INSERT INTO public.whatsapp_messages
  (organization_id, instance_id, message_id, remote_jid, phone_number, direction, lead_id, content)
SELECT org, chip_v, 'm6', '5548999000006@s.whatsapp.net', '5548999000006', 'incoming', lead_v, 'flag desligada' FROM _f;

SELECT is(pg_temp.quem_recebeu('5548999000006'), ARRAY['Admin Atende', 'Admin Supervisiona', 'Vendedora'],
  'flag desligada: admins vinculadas ao número voltam a ser avisadas (comportamento anterior)');

SELECT * FROM finish();

ROLLBACK;
