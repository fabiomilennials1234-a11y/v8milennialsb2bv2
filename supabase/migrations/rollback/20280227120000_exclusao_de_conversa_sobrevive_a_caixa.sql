-- Reverter o front e a summarize-conversation ANTES: os dois chamam
-- cortes_de_historico e falham fechado sem ela.
-- A tabela private.historico_apagado fica: apagá-la perderia as datas guardadas.
DROP FUNCTION IF EXISTS public.cortes_de_historico(uuid, text[]);
DROP TRIGGER IF EXISTS trg_guardar_exclusao_de_conversa ON public.whatsapp_conversations;
DROP FUNCTION IF EXISTS private.guardar_exclusao_de_conversa();
DROP TRIGGER IF EXISTS trg_descartar_resumo_de_conversa_apagada ON public.whatsapp_conversations;
DROP FUNCTION IF EXISTS private.descartar_resumo_de_conversa_apagada();
DROP FUNCTION IF EXISTS private.caixas_do_mesmo_numero(uuid, uuid);
DROP INDEX IF EXISTS public.idx_whatsapp_conversations_exclusao;
