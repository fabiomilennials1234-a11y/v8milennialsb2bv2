-- rollback/20280224140000_modelos_de_funil_charger_maverick_mustang_venda.sql
--
-- Remove Charger e Maverick do catálogo (cascata leva funis e variações) e
-- devolve o Mustang às variações Completo / Sem Propostas. Funis já criados
-- em orgs por esses modelos NÃO são apagados: são funis comuns da org.

DELETE FROM public.funnel_models WHERE key IN ('charger', 'maverick');

DELETE FROM public.funnel_model_variants
 WHERE model_key = 'mustang' AND key IN ('por_reuniao', 'por_mensagem');

INSERT INTO public.funnel_model_variants (model_key, key, label, description, position, pipeline_keys) VALUES
  ('mustang', 'completo', 'Completo', 'Propostas, Reunião, Confirmação, Vendas e Carteira.', 0,
   ARRAY['mustang-propostas','mustang-reuniao','mustang-confirmacao','mustang-vendas','mustang-carteira']),
  ('mustang', 'sem_propostas', 'Sem Propostas', 'Reunião, Confirmação, Vendas e Carteira.', 1,
   ARRAY['mustang-reuniao','mustang-confirmacao','mustang-vendas','mustang-carteira'])
ON CONFLICT (model_key, key) DO NOTHING;

UPDATE public.funnel_models
   SET description = 'Operação comercial completa: reunião, propostas, confirmação, vendas e carteira de clientes.'
 WHERE key = 'mustang';
