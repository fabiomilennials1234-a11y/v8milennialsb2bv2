-- Rollback de 20280225110000_informar_valor_da_venda_da_entrada.sql
-- A tela volta a não oferecer valor para card ganho sem negócio (o botão some
-- sozinho: o front trata a RPC ausente como indisponível). Vendas já corrigidas
-- por ela ficam como estão — `sale_events` é append-only.
DROP FUNCTION IF EXISTS public.informar_valor_da_venda_da_entrada(uuid, numeric, date, text);
NOTIFY pgrst, 'reload schema';
