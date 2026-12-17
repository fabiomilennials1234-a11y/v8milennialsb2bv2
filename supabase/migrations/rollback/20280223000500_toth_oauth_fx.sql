-- Rollback de 20280223000500_toth_oauth_fx.sql
--
-- Ordem: PRIMEIRO publique a edge function sem as colunas novas, DEPOIS rode
-- este SQL. Derrubar as colunas com a edge antiga no ar faz os syncs falharem
-- no SELECT.
--
-- ⚠️ Destrutivo: apaga os tokens e os states do vínculo OAuth. O vínculo precisa
-- ser refeito com login do usuário do ERP. O NOT NULL de usuário/senha só volta
-- se nenhuma linha de segredo estiver sem eles.

DROP TABLE IF EXISTS public.toth_oauth_states;
DROP TABLE IF EXISTS public.toth_oauth_tokens;

ALTER TABLE public.toth_connection_secrets
  DROP CONSTRAINT IF EXISTS toth_fx_secret_par_completo,
  DROP COLUMN IF EXISTS fx_client_id_ciphertext,
  DROP COLUMN IF EXISTS fx_client_id_nonce,
  DROP COLUMN IF EXISTS fx_client_secret_ciphertext,
  DROP COLUMN IF EXISTS fx_client_secret_nonce;

ALTER TABLE public.toth_connections
  DROP CONSTRAINT IF EXISTS toth_oauth_fx_exige_endereco,
  DROP CONSTRAINT IF EXISTS toth_fx_base_url_https,
  DROP CONSTRAINT IF EXISTS toth_fx_link_status_valido,
  DROP CONSTRAINT IF EXISTS toth_auth_mode_valido,
  DROP COLUMN IF EXISTS fx_breaker_reason,
  DROP COLUMN IF EXISTS fx_breaker_until,
  DROP COLUMN IF EXISTS fx_last_refresh_at,
  DROP COLUMN IF EXISTS fx_linked_by,
  DROP COLUMN IF EXISTS fx_linked_at,
  DROP COLUMN IF EXISTS fx_link_status,
  DROP COLUMN IF EXISTS fx_ca_pem,
  DROP COLUMN IF EXISTS fx_base_url,
  DROP COLUMN IF EXISTS auth_mode;

-- Reaplicar NOT NULL só se for seguro (linhas só-OAuth não têm usuário/senha).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.toth_connection_secrets
     WHERE user_ciphertext IS NULL OR password_ciphertext IS NULL
  ) THEN
    ALTER TABLE public.toth_connection_secrets
      ALTER COLUMN user_ciphertext SET NOT NULL,
      ALTER COLUMN user_nonce SET NOT NULL,
      ALTER COLUMN password_ciphertext SET NOT NULL,
      ALTER COLUMN password_nonce SET NOT NULL;
  END IF;
END $$;
