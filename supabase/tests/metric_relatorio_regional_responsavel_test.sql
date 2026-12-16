-- supabase/tests/metric_relatorio_regional_responsavel_test.sql
--
-- "Leads que entraram · Por responsável" dentro do RELATÓRIO REGIONAL.
-- Migration: 20280221000000_relatorio_regional_recorte_responsavel.sql
-- (depende de 20280219000000 — a trava por org — e de 20280112001000/006000).
--
-- Por que esta suíte existe: o Estúdio tem DOIS motores. `fn_metric_measure`
-- desvia para `private.regional_sales_metric` quando quem pergunta é conta de
-- escopo regional, e esse motor tem a própria lista de recortes. A #2632 abriu
-- `responsavel` no catálogo e no leaf comum, e a conta que PEDIU o recorte caiu
-- no outro motor: 22023 e "Não foi possível carregar" na tela. Catálogo é
-- vitrine, motor é porta — e eram duas portas.
--
-- A asserção que manda é (R3): a soma da série por responsável é EXATAMENTE o
-- total da medida no mesmo escopo. É ela que falharia se alguém reescrever o
-- balde (ex.: trocar o COALESCE canônico por `responsible_user_id`, preenchida
-- em ~7% dos leads) — o recorte continuaria "funcionando" e mentindo.

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap;

SELECT no_plan();

SET LOCAL role postgres;

-- 🚨 `private.jrtex_pipeline_scoped()` e `private.jrtex_visible_pipeline_ids()`
-- são objetos SÓ DE PRODUÇÃO — nenhuma migration do repo os cria, e
-- `20280111000500` diz isso com todas as letras. `private.regional_sales_metric`
-- os referencia na interseção de funis, e função ausente derruba o PLANEJAMENTO
-- da consulta (42883): sem isto, toda chamada morre antes de chegar no recorte,
-- e a suíte reprovaria por falta de dependência, não por defeito.
--
-- Num banco montado das migrations eles são plantados aqui na forma "ninguém tem
-- escopo" — que é a do usuário que LÊ o relatório, o caso desta suíte. Em banco
-- que já os tem (produção), nada é tocado: o CREATE é condicional, nunca OR
-- REPLACE. E tudo isto vive dentro da transação revertida.
DO $plantio$
BEGIN
  IF to_regprocedure('private.jrtex_pipeline_scoped()') IS NULL THEN
    EXECUTE $f$CREATE FUNCTION private.jrtex_pipeline_scoped() RETURNS boolean
               LANGUAGE sql STABLE AS 'SELECT false'$f$;
  END IF;
  IF to_regprocedure('private.jrtex_visible_pipeline_ids()') IS NULL THEN
    EXECUTE $f$CREATE FUNCTION private.jrtex_visible_pipeline_ids() RETURNS uuid[]
               LANGUAGE sql STABLE AS 'SELECT ARRAY[]::uuid[]'$f$;
  END IF;
END
$plantio$;

SET LOCAL session_replication_role = replica;

INSERT INTO public.organizations (id, name, slug, timezone) VALUES
  ('4ee10000-0000-4000-8000-00000000000a', 'Org Relatório Regional', 'org-relatorio-regional', 'America/Sao_Paulo'),
  ('4ee10000-0000-4000-8000-00000000000b', 'Org Vizinha', 'org-relatorio-vizinha', 'America/Sao_Paulo')
ON CONFLICT (id) DO NOTHING;

-- Dois funis: só o primeiro entra na configuração do relatório.
INSERT INTO public.pipelines (id, organization_id, name, slug, type, is_active) VALUES
  ('4ee19191-0000-4000-8000-000000000001', '4ee10000-0000-4000-8000-00000000000a', 'Comercial', 'comercial', 'custom', true),
  ('4ee19191-0000-4000-8000-000000000002', '4ee10000-0000-4000-8000-00000000000a', 'Fora do Relatório', 'fora-do-relatorio', 'custom', true)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.team_members (id, organization_id, user_id, name, role, is_active) VALUES
  ('4ee1ea91-0000-4000-8000-00000000000a', '4ee10000-0000-4000-8000-00000000000a', '4ee10053-0000-4000-8000-00000000000a', 'Vendedor A', 'member', true),
  ('4ee1ea91-0000-4000-8000-00000000000b', '4ee10000-0000-4000-8000-00000000000a', '4ee10053-0000-4000-8000-00000000000b', 'Vendedor B', 'member', true),
  ('4ee1ea91-0000-4000-8000-00000000000c', '4ee10000-0000-4000-8000-00000000000a', '4ee10053-0000-4000-8000-00000000000c', 'Gestora', 'admin', true)
ON CONFLICT (id) DO NOTHING;

-- L1 venda=A · L2 pré-venda=B · L3 SÓ o legado=A (é o que o COALESCE resgata)
-- L4 sem dono nenhum (balde "Sem responsável") · L5 venda=A mas FORA do escopo.
INSERT INTO public.leads (id, organization_id, name, origin, created_at, metrics_period_at,
                          sale_responsible_id, pre_sale_responsible_id, responsible_id) VALUES
  ('4ee1ead1-0000-4000-8000-000000000001', '4ee10000-0000-4000-8000-00000000000a', 'L1', 'meta_ads', '2027-08-05T12:00:00Z', '2027-08-05T12:00:00Z', '4ee1ea91-0000-4000-8000-00000000000a', NULL, NULL),
  ('4ee1ead1-0000-4000-8000-000000000002', '4ee10000-0000-4000-8000-00000000000a', 'L2', 'meta_ads', '2027-08-06T12:00:00Z', '2027-08-06T12:00:00Z', NULL, '4ee1ea91-0000-4000-8000-00000000000b', NULL),
  ('4ee1ead1-0000-4000-8000-000000000003', '4ee10000-0000-4000-8000-00000000000a', 'L3', 'meta_ads', '2027-08-07T12:00:00Z', '2027-08-07T12:00:00Z', NULL, NULL, '4ee1ea91-0000-4000-8000-00000000000a'),
  ('4ee1ead1-0000-4000-8000-000000000004', '4ee10000-0000-4000-8000-00000000000a', 'L4', 'meta_ads', '2027-08-08T12:00:00Z', '2027-08-08T12:00:00Z', NULL, NULL, NULL),
  ('4ee1ead1-0000-4000-8000-000000000005', '4ee10000-0000-4000-8000-00000000000a', 'L5', 'meta_ads', '2027-08-09T12:00:00Z', '2027-08-09T12:00:00Z', '4ee1ea91-0000-4000-8000-00000000000a', NULL, NULL)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.pipeline_entries (id, organization_id, pipeline_id, lead_id, stage_id, stage_key, entered_at) VALUES
  ('4ee1c17e-0000-4000-8000-000000000001', '4ee10000-0000-4000-8000-00000000000a', '4ee19191-0000-4000-8000-000000000001', '4ee1ead1-0000-4000-8000-000000000001', '4ee15747-0000-4000-8000-000000000001', 'novo', '2027-08-05T12:00:00Z'),
  ('4ee1c17e-0000-4000-8000-000000000002', '4ee10000-0000-4000-8000-00000000000a', '4ee19191-0000-4000-8000-000000000001', '4ee1ead1-0000-4000-8000-000000000002', '4ee15747-0000-4000-8000-000000000001', 'novo', '2027-08-06T12:00:00Z'),
  ('4ee1c17e-0000-4000-8000-000000000003', '4ee10000-0000-4000-8000-00000000000a', '4ee19191-0000-4000-8000-000000000001', '4ee1ead1-0000-4000-8000-000000000003', '4ee15747-0000-4000-8000-000000000001', 'novo', '2027-08-07T12:00:00Z'),
  ('4ee1c17e-0000-4000-8000-000000000004', '4ee10000-0000-4000-8000-00000000000a', '4ee19191-0000-4000-8000-000000000001', '4ee1ead1-0000-4000-8000-000000000004', '4ee15747-0000-4000-8000-000000000001', 'novo', '2027-08-08T12:00:00Z'),
  -- L5 entra só no funil que NÃO está na configuração.
  ('4ee1c17e-0000-4000-8000-000000000005', '4ee10000-0000-4000-8000-00000000000a', '4ee19191-0000-4000-8000-000000000002', '4ee1ead1-0000-4000-8000-000000000005', '4ee15747-0000-4000-8000-000000000002', 'novo', '2027-08-09T12:00:00Z')
ON CONFLICT (id) DO NOTHING;

-- A Gestora é a única autorizada a ler o relatório.
INSERT INTO private.regional_sales_config (organization_id, pipeline_ids, report_user_ids, triage_member_id, instance_id) VALUES
  ('4ee10000-0000-4000-8000-00000000000a',
   ARRAY['4ee19191-0000-4000-8000-000000000001']::uuid[],
   ARRAY['4ee10053-0000-4000-8000-00000000000c']::uuid[],
   '4ee1ea91-0000-4000-8000-00000000000a',
   '4ee10171-0000-4000-8000-000000000001')
ON CONFLICT (organization_id) DO NOTHING;

-- O par (leads_criados, responsavel) passa a ser RESTRITO — e esta org está de
-- fora. Par sem nenhuma linha seria "liberado para todas", e aí (R1) passaria
-- verde sem trava nenhuma existir.
INSERT INTO public.metric_recorte_rollout (measure_id, recorte_id, organization_id) VALUES
  ('leads_criados', 'responsavel', '4ee10000-0000-4000-8000-00000000000b')
ON CONFLICT DO NOTHING;

SET LOCAL session_replication_role = origin;

-- A partir daqui, quem pergunta é a Gestora.
SELECT set_config('request.jwt.claims',
  '{"sub":"4ee10053-0000-4000-8000-00000000000c","role":"authenticated"}', true);

-- (R1) Sem a org na trava, o relatório recusa — como recusa o motor comum.
SELECT throws_ok(
  $$ SELECT private.regional_sales_metric('4ee10000-0000-4000-8000-00000000000a',
       '{"kind":"leaf","id":"leads_criados"}'::jsonb, 'responsavel', 'month',
       '2027-08-01'::date, NULL, NULL, '{}'::jsonb) $$,
  '22023',
  'Indicador ou recorte não disponível neste relatório',
  'R1: org fora de metric_recorte_rollout não recebe o recorte nem por este motor');

-- Libera ESTA org. Daqui para baixo o recorte responde.
INSERT INTO public.metric_recorte_rollout (measure_id, recorte_id, organization_id) VALUES
  ('leads_criados', 'responsavel', '4ee10000-0000-4000-8000-00000000000a')
ON CONFLICT DO NOTHING;

-- (R2) Três baldes: A (L1 venda + L3 legado), B (L2 pré-venda) e o órfão (L4).
SELECT is(
  jsonb_array_length(private.regional_sales_metric('4ee10000-0000-4000-8000-00000000000a',
    '{"kind":"leaf","id":"leads_criados"}'::jsonb, 'responsavel', 'month',
    '2027-08-01'::date, NULL, NULL, '{}'::jsonb) -> 'series'),
  3,
  'R2: um balde por dono canônico, mais o órfão');

-- (R3) A SÉRIE FECHA COM O TOTAL. É o contrato da #2632, no escopo deste
-- relatório: L5 fica fora dos dois lados porque o funil dele não é autorizado.
SELECT is(
  (SELECT sum((s->>'value')::numeric)
     FROM jsonb_array_elements(private.regional_sales_metric('4ee10000-0000-4000-8000-00000000000a',
       '{"kind":"leaf","id":"leads_criados"}'::jsonb, 'responsavel', 'month',
       '2027-08-01'::date, NULL, NULL, '{}'::jsonb) -> 'series') s),
  (private.regional_sales_metric('4ee10000-0000-4000-8000-00000000000a',
    '{"kind":"leaf","id":"leads_criados"}'::jsonb, 'total', 'month',
    '2027-08-01'::date, NULL, NULL, '{}'::jsonb) ->> 'value')::numeric,
  'R3: a soma da série por responsável é o total da medida no mesmo escopo');

SELECT is(
  (private.regional_sales_metric('4ee10000-0000-4000-8000-00000000000a',
    '{"kind":"leaf","id":"leads_criados"}'::jsonb, 'total', 'month',
    '2027-08-01'::date, NULL, NULL, '{}'::jsonb) ->> 'value')::numeric,
  4::numeric,
  'R3b: são 4 leads no escopo — L5 está no funil de fora');

-- (R4) O lead de A pelo campo LEGADO conta para A. Trocar o COALESCE canônico
-- por uma chave só derrubaria esta.
SELECT is(
  (SELECT (s->>'value')::numeric
     FROM jsonb_array_elements(private.regional_sales_metric('4ee10000-0000-4000-8000-00000000000a',
       '{"kind":"leaf","id":"leads_criados"}'::jsonb, 'responsavel', 'month',
       '2027-08-01'::date, NULL, NULL, '{}'::jsonb) -> 'series') s
    WHERE s->>'label' = 'Vendedor A'),
  2::numeric,
  'R4: A tem L1 (venda) e L3 (só o legado responsible_id)');

-- (R5) O balde sem dono tem o MESMO rótulo do Estúdio comum, não o
-- "Não informado" genérico deste relatório.
SELECT is(
  (SELECT s->>'label'
     FROM jsonb_array_elements(private.regional_sales_metric('4ee10000-0000-4000-8000-00000000000a',
       '{"kind":"leaf","id":"leads_criados"}'::jsonb, 'responsavel', 'month',
       '2027-08-01'::date, NULL, NULL, '{}'::jsonb) -> 'series') s
    WHERE s->>'key' IS NULL),
  'Sem responsável',
  'R5: o balde órfão se chama "Sem responsável" nas duas telas');

-- (R6) `responsavel` vale só para leads_criados — o catálogo não casa o par com
-- nenhuma outra medida, e a porta não pode ser mais larga que a vitrine.
SELECT throws_ok(
  $$ SELECT private.regional_sales_metric('4ee10000-0000-4000-8000-00000000000a',
       '{"kind":"leaf","id":"receita"}'::jsonb, 'responsavel', 'month',
       '2027-08-01'::date, NULL, NULL, '{}'::jsonb) $$,
  '22023',
  'Indicador ou recorte não disponível neste relatório',
  'R6: receita por responsável continua recusada');

-- (R7) Os recortes que já existiam continuam inteiros: `closer` lê a chave de
-- VENDA, então A tem só L1 e o resto cai no balde sem closer.
SELECT is(
  (SELECT sum((s->>'value')::numeric)
     FROM jsonb_array_elements(private.regional_sales_metric('4ee10000-0000-4000-8000-00000000000a',
       '{"kind":"leaf","id":"leads_criados"}'::jsonb, 'closer', 'month',
       '2027-08-01'::date, NULL, NULL, '{}'::jsonb) -> 'series') s),
  4::numeric,
  'R7: o recorte por closer não mudou de total com a coluna nova');

SELECT is(
  (SELECT (s->>'value')::numeric
     FROM jsonb_array_elements(private.regional_sales_metric('4ee10000-0000-4000-8000-00000000000a',
       '{"kind":"leaf","id":"leads_criados"}'::jsonb, 'closer', 'month',
       '2027-08-01'::date, NULL, NULL, '{}'::jsonb) -> 'series') s
    WHERE s->>'key' = '4ee1ea91-0000-4000-8000-00000000000a'),
  1::numeric,
  'R7b: por closer, A tem só L1 — "closer" e "responsável" são perguntas diferentes');

-- (R8) O recorte efetivo volta no payload: a janela rotula o que mostra, e
-- rótulo divergente é o que faz o Estúdio mentir em silêncio.
SELECT is(
  private.regional_sales_metric('4ee10000-0000-4000-8000-00000000000a',
    '{"kind":"leaf","id":"leads_criados"}'::jsonb, 'responsavel', 'month',
    '2027-08-01'::date, NULL, NULL, '{}'::jsonb) ->> 'recorte',
  'responsavel',
  'R8: o payload declara o recorte pedido');

SELECT * FROM finish();
ROLLBACK;
