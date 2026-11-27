-- 20280131120100_venda_avulsa_so_pela_rpc.sql
--
-- CONTRACT de 20280131120000_venda_avulsa_rpc.sql: venda avulsa em `deals`
-- só por `registrar_venda_avulsa` / `listar_vendas_avulsas`.
--
-- Uma policy RESTRITIVA para `authenticated`, em todos os comandos, recusa a
-- linha marcada `metadata.venda_avulsa = true`:
--   • INSERT/UPDATE: não grava venda avulsa nem transforma negócio comum em
--     venda avulsa (WITH CHECK);
--   • SELECT/UPDATE/DELETE: a linha não aparece, não muda e não some pelo
--     PostgREST (USING).
-- As RPCs são SECURITY DEFINER (dono com BYPASSRLS) e seguem gravando e lendo.
-- Funções DEFINER que já leem `deals` (métricas, API) não mudam. Venda avulsa
-- não tem `pipeline_entries` nem `sale_events`, então nenhuma delas a mostra.
--
-- 🔴 Ordem: aplicar SÓ DEPOIS que o front que chama as RPCs estiver no ar
-- (conferir no bundle). Com o front do #2569 ainda servido, a policy faz o
-- botão parar de gravar e a lista voltar vazia.
--
-- Custo: a expressão é um `->>` sobre `metadata` (58,7 mil linhas, média de
-- 48 bytes, nenhuma passa de 136 bytes em prod, 27/11): nada vai para o TOAST.
-- CREATE POLICY pede lock exclusivo em `deals` por um instante; lock_timeout
-- de 3 s aborta limpo se não conseguir.
--
-- Rollback: supabase/migrations/rollback/20280131120100_venda_avulsa_so_pela_rpc.sql

BEGIN;

SET LOCAL lock_timeout = '3s';

DROP POLICY IF EXISTS venda_avulsa_so_pela_rpc ON public.deals;

CREATE POLICY venda_avulsa_so_pela_rpc ON public.deals
  AS RESTRICTIVE
  FOR ALL
  TO authenticated
  USING ((metadata ->> 'venda_avulsa') IS DISTINCT FROM 'true')
  WITH CHECK ((metadata ->> 'venda_avulsa') IS DISTINCT FROM 'true');

COMMENT ON POLICY venda_avulsa_so_pela_rpc ON public.deals IS
  'Venda avulsa (metadata.venda_avulsa) só por registrar_venda_avulsa/listar_vendas_avulsas, que conferem permissão e vendedor.';

COMMIT;
