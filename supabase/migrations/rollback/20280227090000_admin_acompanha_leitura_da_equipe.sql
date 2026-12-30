-- Rollback de 20280227090000_admin_acompanha_leitura_da_equipe.sql
-- As leituras já propagadas ficam: não há como distingui-las de leitura própria.
-- Para desligar uma org sem rollback, basta remover a flag admin_acompanha_leitura.
DROP TRIGGER IF EXISTS trg_admin_acompanha_leitura ON public.conversation_read_state;
DROP FUNCTION IF EXISTS private.fn_admin_acompanha_leitura();
DROP FUNCTION IF EXISTS private.aplicar_leitura_da_equipe_aos_admins(uuid);
DROP FUNCTION IF EXISTS private.pode_ler_chave_de_conversa(uuid, text);
DROP FUNCTION IF EXISTS private.admins_que_acompanham_leitura(uuid, text);
DROP FUNCTION IF EXISTS private.leads_da_chave_de_conversa(uuid, text);
DROP FUNCTION IF EXISTS private.caixa_da_chave_de_conversa(text);
