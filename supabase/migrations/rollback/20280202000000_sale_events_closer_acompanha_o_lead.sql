-- Reversão: remove só o trigger e as funções. Nunca apaga evento do caderno
-- (append-only): os pares estorno + venda nova já gravados permanecem.
BEGIN;
DROP TRIGGER IF EXISTS trg_leads_closer_para_vendas ON public.leads;
DROP FUNCTION IF EXISTS public.trg_leads_closer_para_vendas();
DROP FUNCTION IF EXISTS public.fn_sale_events_preencher_closer(uuid, uuid, uuid);
COMMIT;
