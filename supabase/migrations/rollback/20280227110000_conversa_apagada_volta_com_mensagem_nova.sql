-- Rollback de 20280227110000. As conversas que voltaram seguem visíveis e a
-- coluna fica: apagá-la perderia a data que protege o histórico excluído. Por
-- isso a purga também NÃO é revertida. A checagem de admin da org em
-- soft_delete_whatsapp_conversation e a guarda das colunas de exclusão são
-- correções de segurança e ficam.
CREATE OR REPLACE FUNCTION private.unarchive_conversation_on_inbound()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  BEGIN
    UPDATE public.whatsapp_conversations c
       SET archived_at = NULL
     WHERE c.organization_id = NEW.organization_id
       AND c.instance_id = NEW.instance_id
       AND c.normalized_phone = NEW.normalized_phone
       AND c.deleted_at IS NULL
       AND c.archived_at IS NOT NULL
       AND c.archived_at <= NEW."timestamp";
  EXCEPTION WHEN others THEN
    RAISE WARNING 'unarchive_conversation_on_inbound: não aplicado (SQLSTATE %)', SQLSTATE;
  END;
  RETURN NULL;
END
$$;

DO $contador$
DECLARE
  v_def text := pg_get_functiondef('public.get_unread_counts(uuid[])'::regprocedure);
BEGIN
  EXECUTE replace(v_def, 'SELECT w.archived_at IS NOT NULL OR w.deleted_at IS NOT NULL',
                         'SELECT w.archived_at IS NOT NULL AND w.deleted_at IS NULL');
END
$contador$;
