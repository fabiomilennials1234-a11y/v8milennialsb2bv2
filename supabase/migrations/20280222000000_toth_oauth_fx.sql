-- ============================================================
-- Toth OAuth 2.1 (`/toth/oauth/*` + `/toth/fx/crm/*`) — dezembro/2026
-- ============================================================
--
-- O fornecedor (SCL) substituiu os dois serviços antigos (`/toth/services` e
-- `/flow/crm`) por um servidor HTTPS único com OAuth 2.1: authorization code +
-- PKCE (S256), cliente confidencial, access token de 15 min e refresh token de
-- 30 dias, deslizante e ROTATIVO (o anterior morre a cada renovação; reuso fora
-- da tolerância de 60 s revoga o vínculo inteiro).
--
-- Consequências de desenho que esta migration materializa:
--
--  1. Os tokens vivem em tabela PRÓPRIA e deny-all (`toth_oauth_tokens`), não no
--     cofre de usuário/senha: rotacionam a cada 15 min e precisam de lease para
--     que só UMA renovação por vínculo aconteça por vez.
--  2. O `state` do PKCE e o `code_verifier` ficam num registro de uso único e
--     curto (`toth_oauth_states`), cifrado em repouso.
--  3. A conexão ganha `auth_mode` (`legacy` | `oauth_fx`). Só vira `oauth_fx`
--     quando o vínculo conclui — é ele que desliga o caminho antigo, que está
--     fora do ar. Sem flag em organizations: o estado da própria conexão manda.
--  4. Disjuntor persistido (`fx_breaker_until`): o firewall do ERP bane o IP por
--     falha de autenticação repetida ou rota inexistente. Depois de 401/403/
--     invalid_grant a integração PARA até alguém agir — nunca retenta em laço.
--
-- ⚠️ Antes de aplicar: leia o LEDGER de prod, não só este diretório (colisão de
-- prefixo só aparece no apply). E a migration vai ANTES das edge functions que
-- leem estas colunas.

-- ── 1. Conexão ───────────────────────────────────────────────────────────────

ALTER TABLE public.toth_connections
  ADD COLUMN IF NOT EXISTS auth_mode TEXT NOT NULL DEFAULT 'legacy',
  ADD COLUMN IF NOT EXISTS fx_base_url TEXT,
  ADD COLUMN IF NOT EXISTS fx_ca_pem TEXT,
  ADD COLUMN IF NOT EXISTS fx_link_status TEXT NOT NULL DEFAULT 'unlinked',
  ADD COLUMN IF NOT EXISTS fx_linked_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS fx_linked_by UUID,
  ADD COLUMN IF NOT EXISTS fx_last_refresh_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS fx_breaker_until TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS fx_breaker_reason TEXT;

ALTER TABLE public.toth_connections
  DROP CONSTRAINT IF EXISTS toth_auth_mode_valido;
ALTER TABLE public.toth_connections
  ADD CONSTRAINT toth_auth_mode_valido CHECK (auth_mode IN ('legacy', 'oauth_fx'));

ALTER TABLE public.toth_connections
  DROP CONSTRAINT IF EXISTS toth_fx_link_status_valido;
ALTER TABLE public.toth_connections
  ADD CONSTRAINT toth_fx_link_status_valido
    CHECK (fx_link_status IN ('unlinked', 'linked', 'link_required'));

-- Só HTTPS, sem exceção — a razão de existir desta migração é sair do http puro.
ALTER TABLE public.toth_connections
  DROP CONSTRAINT IF EXISTS toth_fx_base_url_https;
ALTER TABLE public.toth_connections
  ADD CONSTRAINT toth_fx_base_url_https
    CHECK (fx_base_url IS NULL OR fx_base_url ~ '^https://[^[:space:]/]+(:[0-9]+)?$');

-- `oauth_fx` sem endereço nem vínculo concluído é uma conexão que a tela
-- mostraria como pronta e a sincronização recusaria.
ALTER TABLE public.toth_connections
  DROP CONSTRAINT IF EXISTS toth_oauth_fx_exige_endereco;
ALTER TABLE public.toth_connections
  ADD CONSTRAINT toth_oauth_fx_exige_endereco
    CHECK (auth_mode <> 'oauth_fx' OR fx_base_url IS NOT NULL);

COMMENT ON COLUMN public.toth_connections.auth_mode IS
  'legacy = /toth/services e /flow/crm (fora do ar desde nov/2026). oauth_fx = '
  'OAuth 2.1 em /toth/oauth + /toth/fx/crm. Vira oauth_fx só quando o vínculo conclui.';
COMMENT ON COLUMN public.toth_connections.fx_base_url IS
  'Origem HTTPS do Toth OAuth, ex.: https://host:8443 (sem caminho). Os caminhos '
  '/toth/oauth/* e /toth/fx/crm/* são fixos no código.';
COMMENT ON COLUMN public.toth_connections.fx_ca_pem IS
  'Certificado/CA PÚBLICO (PEM) para validar um TLS autoassinado. Nunca desligamos '
  'a validação; sem isto vale a cadeia pública do runtime.';
COMMENT ON COLUMN public.toth_connections.fx_breaker_until IS
  'Disjuntor: enquanto no futuro, nenhum sync fala com o ERP. Aberto por 401/403/'
  'invalid_grant (o firewall bane IP por falha de auth repetida). Só reabre com ação humana.';

-- ── 2. Credencial do aplicativo OAuth no cofre ──────────────────────────────

ALTER TABLE public.toth_connection_secrets
  ADD COLUMN IF NOT EXISTS fx_client_id_ciphertext TEXT,
  ADD COLUMN IF NOT EXISTS fx_client_id_nonce TEXT,
  ADD COLUMN IF NOT EXISTS fx_client_secret_ciphertext TEXT,
  ADD COLUMN IF NOT EXISTS fx_client_secret_nonce TEXT;

ALTER TABLE public.toth_connection_secrets
  DROP CONSTRAINT IF EXISTS toth_fx_secret_par_completo;
ALTER TABLE public.toth_connection_secrets
  ADD CONSTRAINT toth_fx_secret_par_completo
    CHECK (
      num_nonnulls(
        fx_client_id_ciphertext,
        fx_client_id_nonce,
        fx_client_secret_ciphertext,
        fx_client_secret_nonce
      ) IN (0, 4)
    );

-- O fluxo OAuth não tem usuário/senha do `/toth/services`: o cofre antigo exigia
-- `user_ciphertext` NOT NULL. Conectar só pelo OAuth não pode obrigar a inventar
-- uma senha que não existe.
ALTER TABLE public.toth_connection_secrets
  ALTER COLUMN user_ciphertext DROP NOT NULL,
  ALTER COLUMN user_nonce DROP NOT NULL,
  ALTER COLUMN password_ciphertext DROP NOT NULL,
  ALTER COLUMN password_nonce DROP NOT NULL;

-- ── 3. Tokens (access + refresh) ────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.toth_oauth_tokens (
  connection_id        UUID PRIMARY KEY REFERENCES public.toth_connections(id) ON DELETE CASCADE,
  organization_id      UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  access_ciphertext    TEXT NOT NULL,
  access_nonce         TEXT NOT NULL,
  refresh_ciphertext   TEXT NOT NULL,
  refresh_nonce        TEXT NOT NULL,
  access_expires_at    TIMESTAMPTZ NOT NULL,
  -- Cada renovação reinicia os 30 dias; sem renovar até aqui o vínculo morre.
  refresh_issued_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Sobe a cada par gravado. É como um worker que levou 401 descobre que OUTRO
  -- já renovou (generation mudou) e só recarrega, sem gastar um refresh.
  generation           BIGINT NOT NULL DEFAULT 1,
  -- Lease de renovação: UMA renovação por vez por vínculo. Duas renovações com
  -- o mesmo refresh_token fazem uma invalidar a outra e a seguinte revoga tudo.
  refreshing_until     TIMESTAMPTZ,
  encryption_key_id    TEXT NOT NULL DEFAULT 'v1',
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_toth_oauth_tokens_org
  ON public.toth_oauth_tokens (organization_id);

ALTER TABLE public.toth_oauth_tokens ENABLE ROW LEVEL SECURITY;
-- Sem policy: deny-all. Só service_role (BYPASSRLS) toca nesta tabela.

COMMENT ON TABLE public.toth_oauth_tokens IS
  'Par de tokens do vínculo OAuth do Toth, AES-256-GCM. Deny-all: só service_role. '
  'generation + refreshing_until implementam a renovação single-flight.';

-- ── 4. State do PKCE (uso único, curto) ─────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.toth_oauth_states (
  state_hash            TEXT PRIMARY KEY,          -- SHA-256 hex do state; o state em claro nunca é gravado
  connection_id         UUID NOT NULL REFERENCES public.toth_connections(id) ON DELETE CASCADE,
  organization_id       UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  user_id               UUID NOT NULL,
  verifier_ciphertext   TEXT NOT NULL,
  verifier_nonce        TEXT NOT NULL,
  expires_at            TIMESTAMPTZ NOT NULL,
  consumed_at           TIMESTAMPTZ,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_toth_oauth_states_expires
  ON public.toth_oauth_states (expires_at);

ALTER TABLE public.toth_oauth_states ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE public.toth_oauth_states IS
  'state + code_verifier do PKCE do vínculo Toth. Uso único (consumed_at), vale 10 min. Deny-all.';

-- ── 5. Grants: o default do schema NÃO é o que você escreveu ────────────────
--
-- `ALTER DEFAULT PRIVILEGES` age em toda tabela nova de `public` e já entregou
-- SELECT a `anon` e escrita a `authenticated` em tabelas de ERP. Revogar aqui e
-- PROVAR por `pg_class.relacl` depois do apply (`role_table_grants` mente).

REVOKE ALL ON public.toth_oauth_tokens FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.toth_oauth_states FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.toth_oauth_tokens TO service_role;
GRANT ALL ON public.toth_oauth_states TO service_role;

-- Conferência pós-apply (NÃO confiar no SQL acima):
--   SELECT relname, relacl FROM pg_class
--    WHERE relname IN ('toth_oauth_tokens','toth_oauth_states');
--   -- esperado: só postgres e service_role (mais o mcp_readonly, se o ambiente o criar).
