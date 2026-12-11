-- Rollback de 20280218000000_disparo_controlado.sql
DO $cron$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'disparo-tick';
  END IF;
END
$cron$;
DROP TRIGGER IF EXISTS trg_channel_messages_lead_cache ON public.channel_messages;
DROP FUNCTION IF EXISTS public.trg_channel_messages_lead_cache();
DROP FUNCTION IF EXISTS public.disparo_tick();
DROP FUNCTION IF EXISTS public.disparo_saude(uuid);
DROP FUNCTION IF EXISTS public.disparo_pausar(uuid, text);
-- As tabelas guardam o histórico dos lotes; apague só se for o caso:
-- DROP TABLE public.disparo_lotes; DROP TABLE public.disparo_campanhas;
NOTIFY pgrst, 'reload schema';
