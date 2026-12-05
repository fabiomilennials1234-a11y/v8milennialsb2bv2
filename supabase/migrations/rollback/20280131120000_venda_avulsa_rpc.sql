-- Rollback de 20280131120000_venda_avulsa_rpc.sql
-- Remove as RPCs de venda avulsa e o gate. As vendas gravadas ficam em `deals`.
-- 🔴 Rode o rollback de 20280131120100 ANTES (sem as RPCs, a trava deixa a
-- venda avulsa inacessível) e volte o front antes ou junto: o front novo
-- chama as duas RPCs.

BEGIN;

DROP FUNCTION IF EXISTS public.listar_vendas_avulsas(uuid, date, uuid, boolean);
DROP FUNCTION IF EXISTS public.registrar_venda_avulsa(uuid, uuid, text, numeric, date, uuid);
DROP FUNCTION IF EXISTS private.venda_avulsa_org_do_funil(uuid);

COMMIT;

NOTIFY pgrst, 'reload schema';
