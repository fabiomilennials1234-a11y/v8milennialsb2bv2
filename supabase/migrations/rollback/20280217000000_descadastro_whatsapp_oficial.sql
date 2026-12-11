-- Rollback de 20280217000000_descadastro_whatsapp_oficial.sql
-- Remove o gatilho e a função. Etiquetas "Não perturbe" e movimentos já feitos não são desfeitos.
DROP TRIGGER IF EXISTS trg_channel_messages_descadastro ON public.channel_messages;
DROP FUNCTION IF EXISTS public.trg_channel_messages_descadastro();
NOTIFY pgrst, 'reload schema';
