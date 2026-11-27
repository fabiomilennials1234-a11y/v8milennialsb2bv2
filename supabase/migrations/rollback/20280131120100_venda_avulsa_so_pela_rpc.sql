-- Rollback de 20280131120100_venda_avulsa_so_pela_rpc.sql
-- Tira a trava: venda avulsa volta a ser lida e gravada direto em `deals`,
-- com a permissão conferida só na tela. Rode ANTES de voltar ao front do #2569.

BEGIN;

SET LOCAL lock_timeout = '3s';

DROP POLICY IF EXISTS venda_avulsa_so_pela_rpc ON public.deals;

COMMIT;
