-- 20280224140000_modelos_de_funil_charger_maverick_mustang_venda.sql
-- ROLLBACK pareado: rollback/20280224140000_modelos_de_funil_charger_maverick_mustang_venda.sql
--
-- Completa o catálogo de modelos de funil com o board de implantação do Miro
-- (uXjVHsVdQ6o): quatro famílias, Charger, Mustang, Maverick e Opala.
--
--   + Charger  (Reuniões, Vendas, Carteira)        variação única "Padrão"
--   + Maverick (Pós Venda, Carteira)               variação única "Padrão"
--   ~ Mustang  variações passam de Completo/Sem Propostas para o critério do
--              board, tipo de venda:
--                por_reuniao   Reunião, Confirmação, Vendas, Carteira
--                por_mensagem  Funil de Vendas (Propostas), Vendas, Carteira
--   = Opala    inalterado (Com reunião / Sem reunião)
--
-- Só dado: nenhuma coluna, política ou função muda. As variações antigas do
-- Mustang nunca foram aplicadas a uma org (a RPC foi criada minutos antes),
-- então removê-las não deixa funil órfão. Snapshot da org Funil Milennials.

INSERT INTO public.funnel_models (key, label, description, color, position) VALUES
  ('charger',  'Charger',  'Campanha de agendamento automático: reuniões, vendas e carteira.', '#eab308', 2),
  ('maverick', 'Maverick', 'Pedido automático: pós-venda e carteira de clientes recorrentes.',  '#22c55e', 3)
ON CONFLICT (key) DO NOTHING;

UPDATE public.funnel_models
   SET description = 'Operação comercial com venda por reunião ou por mensagem, mais vendas e carteira de clientes.'
 WHERE key = 'mustang';

CREATE TEMP TABLE _seed_funis (model_key text, key text, name text, color text, position int, stages jsonb);

INSERT INTO _seed_funis VALUES
('charger','charger-reunioes','Charger - Reuniões','#eab308',0,'[
  {"s":"confirmar_reuniao","n":"Confirmar reunião","role":"meeting_booked"},
  {"s":"remarcar","n":"Remarcar"},
  {"s":"reuniao_comparecida","n":"Reunião Comparecida","role":"meeting_held"},
  {"s":"perdido_desqualificado","n":"Perdido / Desqualificado","fn":true,"role":"lost"}]'),
('charger','charger-vendas','Charger - Vendas','#eab308',1,'[
  {"s":"negociando_frio","n":"Negociando Frio"},
  {"s":"negociando_quente","n":"Negociando Quente"},
  {"s":"futuro","n":"Futuro"},
  {"s":"vendido","n":"Vendido","fp":true,"role":"won"},
  {"s":"perdido_desqualificado","n":"Perdido / Desqualificado","fn":true,"role":"lost"}]'),
('charger','charger-carteira','Charger - Carteira','#eab308',2,'[
  {"s":"novo_lead","n":"Novo Cliente"},
  {"s":"campeao","n":"Campeão"},
  {"s":"cliente_fiel","n":"Cliente Fiel"},
  {"s":"resgate","n":"Resgate"},
  {"s":"inativos","n":"Inativos"},
  {"s":"bloqueados","n":"Bloqueados"}]'),
('maverick','maverick-pos-venda','Maverick - Pós Venda','#22c55e',0,'[
  {"s":"vendido","n":"Vendido","fp":true,"role":"won"},
  {"s":"negociando","n":"Negociando"},
  {"s":"recomprou","n":"Recomprou","fp":true,"role":"won"},
  {"s":"perdido","n":"Perdido","fn":true,"role":"lost"}]'),
('maverick','maverick-carteira','Maverick - Carteira','#22c55e',1,'[
  {"s":"cliente_recorrente","n":"Cliente Recorrente"},
  {"s":"resgate","n":"Resgate"},
  {"s":"inativos","n":"Inativos"},
  {"s":"bloqueados","n":"Bloqueados"}]');

INSERT INTO public.funnel_model_pipelines (model_key, key, name, description, icon, color, position, stages)
SELECT f.model_key, f.key, f.name, 'Modelo Milennials', 'kanban', f.color, f.position,
  (SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
      'stage_key',         e.value->>'s',
      'name',              e.value->>'n',
      'color',             COALESCE(e.value->>'c', f.color),
      'is_active',         NOT COALESCE((e.value->>'inactive')::boolean, false),
      'is_final_positive', COALESCE((e.value->>'fp')::boolean, false),
      'is_final_negative', COALESCE((e.value->>'fn')::boolean, false),
      'stage_role',        COALESCE(e.value->>'role', 'open'),
      'target',            e.value->'target'
    )) ORDER BY e.ord)
   FROM jsonb_array_elements(f.stages) WITH ORDINALITY AS e(value, ord))
FROM _seed_funis f
ON CONFLICT (model_key, key) DO NOTHING;

DROP TABLE _seed_funis;

DELETE FROM public.funnel_model_variants
 WHERE model_key = 'mustang' AND key IN ('completo', 'sem_propostas');

INSERT INTO public.funnel_model_variants (model_key, key, label, description, position, pipeline_keys) VALUES
  ('mustang', 'por_reuniao', 'Venda por reunião',
   'O lead vira reunião antes da venda: Reunião, Confirmação, Vendas e Carteira.', 0,
   ARRAY['mustang-reuniao','mustang-confirmacao','mustang-vendas','mustang-carteira']),
  ('mustang', 'por_mensagem', 'Venda por mensagem',
   'A venda corre pela conversa, sem reunião: Funil de Vendas, Vendas e Carteira.', 1,
   ARRAY['mustang-propostas','mustang-vendas','mustang-carteira']),
  ('charger', 'padrao', 'Padrão',
   'Reuniões, Vendas e Carteira.', 0,
   ARRAY['charger-reunioes','charger-vendas','charger-carteira']),
  ('maverick', 'padrao', 'Padrão',
   'Pós Venda e Carteira.', 0,
   ARRAY['maverick-pos-venda','maverick-carteira'])
ON CONFLICT (model_key, key) DO NOTHING;
