-- Rollback de 20280131000000_agenda_editar_agendamento.sql
-- Remove as duas funções. Nada de dado se perde: elas só escrevem em linhas
-- que já existiam. Rode ANTES de reverter o front (o front novo as chama).

BEGIN;
DROP FUNCTION IF EXISTS public.reuniao_definir_participantes(uuid, uuid[]);
DROP FUNCTION IF EXISTS public.agenda_contato_editar(uuid, date, text, uuid);
COMMIT;

NOTIFY pgrst, 'reload schema';
