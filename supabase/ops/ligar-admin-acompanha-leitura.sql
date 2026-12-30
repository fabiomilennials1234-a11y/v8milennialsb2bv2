-- Liga "a equipe lê, o admin acompanha" na Riofix e limpa o acúmulo uma vez.
-- Pré-requisito: migration 20280227090000 aplicada.
-- Outra org: trocar o id nas duas linhas.
-- Desligar: UPDATE public.organizations SET feature_flags = feature_flags - 'admin_acompanha_leitura' WHERE id = '<org>';
BEGIN;

UPDATE public.organizations
   SET feature_flags = COALESCE(feature_flags, '{}'::jsonb) || '{"admin_acompanha_leitura": true}'::jsonb
 WHERE id = '36971ff5-fd73-4f30-a733-04bf8c90e5b6'  -- Riofix
RETURNING id, name, feature_flags -> 'admin_acompanha_leitura' AS ligada;

SELECT private.aplicar_leitura_da_equipe_aos_admins('36971ff5-fd73-4f30-a733-04bf8c90e5b6') AS leituras_propagadas;

COMMIT;
