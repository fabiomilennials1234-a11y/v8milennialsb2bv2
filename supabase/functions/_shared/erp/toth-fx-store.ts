/**
 * Armazenamento do vínculo OAuth do Toth: credencial do aplicativo, par de
 * tokens, `state` do PKCE e disjuntor. Único módulo que toca `toth_oauth_tokens`
 * e `toth_oauth_states` (as duas são deny-all: só `service_role`).
 *
 * 🔴 Refresh token ROTATIVO muda tudo aqui. A cada renovação o ERP invalida o
 * refresh anterior, e reusar um refresh já trocado (fora da tolerância de 60 s)
 * REVOGA O VÍNCULO INTEIRO. Por isso:
 *
 *  - **uma renovação por vez**, com lease no banco (`refreshing_until`, atualizado
 *    por compare-and-set). Edge Functions são N processos sem memória comum — um
 *    mutex em memória não serviria;
 *  - **o par novo é gravado ANTES de ser usado**;
 *  - quem leva 401 não renova às cegas: compara `generation`. Se outro processo
 *    já renovou, só recarrega o par novo — gasta zero refresh;
 *  - falha de rede DEPOIS de enviar a renovação é ambígua (o ERP pode ter
 *    rotacionado): reenviamos UMA vez na hora, dentro da tolerância de 60 s.
 */

import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { encryptSecret, decryptSecret } from "../crypto.ts";
import { TOTH_ENCRYPTION_KEY_HEX, TOTH_ENCRYPTION_KEY_ID } from "./toth-credentials.ts";
import {
  TOTH_FX_EXPIRY_SKEW_MS,
  TothFxAuthError,
  TothFxClient,
  TothFxTransientError,
  fxNeedsHumanAction,
  makeFxFetch,
  normalizeFxOrigin,
  refreshAccessToken,
  sha256Hex,
  type TothFxAccess,
  type TothFxAppCredentials,
  type TothFxHttpDeps,
  type TothFxTokenProvider,
  type TothFxTokenSet,
} from "./toth-fx.ts";
import { scrubCredentials } from "./toth-flow-client.ts";

/** Quanto um worker segura a renovação antes de outro poder assumir. */
export const FX_LEASE_MS = 45_000;
/** Quanto quem não conseguiu o lease espera pelo par renovado pelo outro. */
export const FX_WAIT_FOR_PEER_MS = 15_000;
/** Validade do `state`/`code_verifier` de um vínculo em andamento. */
export const FX_STATE_TTL_MS = 10 * 60_000;
/** Disjuntor aberto por falha que exige gente: "para até alguém agir". */
export const FX_BREAKER_MS = 365 * 24 * 3_600_000;

function requireKey(): string {
  if (!TOTH_ENCRYPTION_KEY_HEX) throw new Error("TOTH_ENCRYPTION_KEY não configurada");
  return TOTH_ENCRYPTION_KEY_HEX;
}

/**
 * `redirect_uri` do vínculo. O ERP compara pelo TEXTO EXATO (esquema, host, porta
 * e caminho) com o que a SCL cadastrou — em prod:
 * `https://<ref>.supabase.co/functions/v1/toth-oauth-callback`. Start e callback
 * leem daqui, nunca montam a string por conta própria. `TOTH_OAUTH_REDIRECT_URI`
 * só existe para ambiente de desenvolvimento.
 */
export function fxRedirectUri(): string {
  const override = Deno.env.get("TOTH_OAUTH_REDIRECT_URI")?.trim();
  if (override) return override;
  const base = (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/+$/, "");
  return `${base}/functions/v1/toth-oauth-callback`;
}

// ─────────────────────────────────────────────────────────────────────────────
// Conexão
// ─────────────────────────────────────────────────────────────────────────────

export interface TothFxConnection {
  id: string;
  organizationId: string;
  status: string;
  authMode: "legacy" | "oauth_fx";
  origin: string | null;
  caPem: string | null;
  linkStatus: "unlinked" | "linked" | "link_required";
  breakerUntil: Date | null;
  breakerReason: string | null;
}

export async function loadFxConnection(
  admin: SupabaseClient,
  organizationId: string,
): Promise<TothFxConnection | null> {
  const { data } = await admin
    .from("toth_connections")
    // Literal única: concatenar alarga o tipo e o supabase-js devolve GenericStringError.
    .select("id, organization_id, status, auth_mode, fx_base_url, fx_ca_pem, fx_link_status, fx_breaker_until, fx_breaker_reason")
    .eq("organization_id", organizationId)
    .maybeSingle();
  if (!data) return null;
  return {
    id: data.id as string,
    organizationId: data.organization_id as string,
    status: data.status as string,
    authMode: data.auth_mode === "oauth_fx" ? "oauth_fx" : "legacy",
    origin: (data.fx_base_url as string | null) ?? null,
    caPem: (data.fx_ca_pem as string | null) ?? null,
    linkStatus: (data.fx_link_status as TothFxConnection["linkStatus"]) ?? "unlinked",
    breakerUntil: data.fx_breaker_until ? new Date(data.fx_breaker_until as string) : null,
    breakerReason: (data.fx_breaker_reason as string | null) ?? null,
  };
}

/**
 * Revalida a origem gravada no banco ANTES de qualquer uso.
 *
 * 🔴 `toth_connections_admin_all` + `GRANT UPDATE TO authenticated` deixam o admin
 * da org escrever `fx_base_url` direto pelo PostgREST, sem passar por
 * `toth-fx-configure` (que valida). O CHECK do banco só garante "https://host",
 * não que o host seja público. Sem esta revalidação, um admin apontaria a
 * integração para a rede interna do provedor (SSRF) e leria a resposta em
 * `last_error`. Devolve `null` para origem inválida.
 */
export function validatedOrigin(raw: string | null): string | null {
  if (!raw) return null;
  try {
    return normalizeFxOrigin(raw, { allowPrivateHosts: Deno.env.get("TOTH_ALLOW_PRIVATE_HOSTS") === "1" });
  } catch {
    return null;
  }
}

export function isBreakerOpen(conn: Pick<TothFxConnection, "breakerUntil">, now = Date.now()): boolean {
  return conn.breakerUntil !== null && conn.breakerUntil.getTime() > now;
}

// ─────────────────────────────────────────────────────────────────────────────
// Credencial do aplicativo (client_id / client_secret)
// ─────────────────────────────────────────────────────────────────────────────

export async function storeFxAppCredentials(
  admin: SupabaseClient,
  params: { connectionId: string; organizationId: string; clientId: string; clientSecret: string },
): Promise<void> {
  const key = requireKey();
  const id = await encryptSecret(params.clientId, key);
  const secret = await encryptSecret(params.clientSecret, key);
  // `upsert`: numa conexão só-OAuth a linha de segredo ainda não existe (usuário e
  // senha do cofre antigo agora são NULLABLE).
  const { error } = await admin.from("toth_connection_secrets").upsert(
    {
      connection_id: params.connectionId,
      organization_id: params.organizationId,
      fx_client_id_ciphertext: id.ciphertext,
      fx_client_id_nonce: id.nonce,
      fx_client_secret_ciphertext: secret.ciphertext,
      fx_client_secret_nonce: secret.nonce,
      encryption_key_id: TOTH_ENCRYPTION_KEY_ID,
    },
    { onConflict: "connection_id" },
  );
  if (error) throw new Error(`Falha ao salvar a credencial do aplicativo Toth: ${error.message}`);
}

export async function loadFxAppCredentials(
  admin: SupabaseClient,
  conn: Pick<TothFxConnection, "id" | "origin">,
): Promise<TothFxAppCredentials | null> {
  const origin = validatedOrigin(conn.origin);
  if (!origin) return null;
  const { data } = await admin
    .from("toth_connection_secrets")
    .select("fx_client_id_ciphertext, fx_client_id_nonce, fx_client_secret_ciphertext, fx_client_secret_nonce")
    .eq("connection_id", conn.id)
    .maybeSingle();
  if (!data?.fx_client_id_ciphertext || !data.fx_client_secret_ciphertext) return null;
  try {
    const key = requireKey();
    return {
      origin,
      clientId: await decryptSecret(data.fx_client_id_ciphertext, data.fx_client_id_nonce, key),
      clientSecret: await decryptSecret(data.fx_client_secret_ciphertext, data.fx_client_secret_nonce, key),
    };
  } catch {
    return null;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Tokens
// ─────────────────────────────────────────────────────────────────────────────

interface TokenRow {
  access_ciphertext: string;
  access_nonce: string;
  refresh_ciphertext: string;
  refresh_nonce: string;
  access_expires_at: string;
  generation: number;
}

async function readTokenRow(admin: SupabaseClient, connectionId: string): Promise<TokenRow | null> {
  const { data } = await admin
    .from("toth_oauth_tokens")
    .select("access_ciphertext, access_nonce, refresh_ciphertext, refresh_nonce, access_expires_at, generation")
    .eq("connection_id", connectionId)
    .maybeSingle();
  return (data as TokenRow | null) ?? null;
}

/**
 * Grava o par de tokens. Quem chama TEM o lease (ou é o callback, que cria o
 * vínculo), então não há escritor concorrente e `generation + 1` é seguro.
 * Tenta 3 vezes: perder o par DEPOIS de o ERP rotacionar é irrecuperável.
 */
export async function saveFxTokenSet(
  admin: SupabaseClient,
  params: { connectionId: string; organizationId: string; tokens: TothFxTokenSet; now?: number },
): Promise<number> {
  const key = requireKey();
  const now = params.now ?? Date.now();
  const access = await encryptSecret(params.tokens.accessToken, key);
  const refresh = await encryptSecret(params.tokens.refreshToken, key);
  const current = await readTokenRow(admin, params.connectionId);
  const generation = (current?.generation ?? 0) + 1;

  let lastError = "";
  for (let attempt = 0; attempt < 3; attempt++) {
    const { error } = await admin.from("toth_oauth_tokens").upsert(
      {
        connection_id: params.connectionId,
        organization_id: params.organizationId,
        access_ciphertext: access.ciphertext,
        access_nonce: access.nonce,
        refresh_ciphertext: refresh.ciphertext,
        refresh_nonce: refresh.nonce,
        access_expires_at: new Date(now + params.tokens.expiresInSec * 1000).toISOString(),
        refresh_issued_at: new Date(now).toISOString(),
        generation,
        refreshing_until: null,
        encryption_key_id: TOTH_ENCRYPTION_KEY_ID,
        updated_at: new Date(now).toISOString(),
      },
      { onConflict: "connection_id" },
    );
    if (!error) return generation;
    lastError = error.message;
  }
  throw new Error(`Falha ao gravar o par de tokens do Toth: ${lastError}`);
}

async function acquireLease(admin: SupabaseClient, connectionId: string, now: number): Promise<boolean> {
  // Compare-and-set: só uma UPDATE acha a linha com lease nulo/vencido.
  const { data, error } = await admin
    .from("toth_oauth_tokens")
    .update({ refreshing_until: new Date(now + FX_LEASE_MS).toISOString() })
    .eq("connection_id", connectionId)
    .or(`refreshing_until.is.null,refreshing_until.lt.${new Date(now).toISOString()}`)
    .select("generation");
  return !error && Array.isArray(data) && data.length === 1;
}

async function releaseLease(admin: SupabaseClient, connectionId: string): Promise<void> {
  await admin.from("toth_oauth_tokens").update({ refreshing_until: null }).eq("connection_id", connectionId);
}

export interface FxProviderDeps extends TothFxHttpDeps {
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export class SupabaseTothFxTokenProvider implements TothFxTokenProvider {
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(
    private readonly admin: SupabaseClient,
    private readonly conn: Pick<TothFxConnection, "id" | "organizationId">,
    private readonly creds: TothFxAppCredentials,
    private readonly deps: FxProviderDeps = {},
  ) {
    this.now = deps.now ?? (() => Date.now());
    this.sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  private fresh(row: TokenRow): boolean {
    return new Date(row.access_expires_at).getTime() - TOTH_FX_EXPIRY_SKEW_MS > this.now();
  }

  private async accessOf(row: TokenRow): Promise<TothFxAccess> {
    return {
      token: await decryptSecret(row.access_ciphertext, row.access_nonce, requireKey()),
      generation: Number(row.generation),
    };
  }

  async getAccessToken(): Promise<TothFxAccess> {
    const row = await readTokenRow(this.admin, this.conn.id);
    if (!row) {
      throw new TothFxAuthError("O Toth ainda não foi vinculado (sem tokens). Faça o vínculo na tela do ERP.", "link_required");
    }
    if (this.fresh(row)) return this.accessOf(row);
    return this.renew(null);
  }

  refreshAfterRejection(rejected: TothFxAccess): Promise<TothFxAccess> {
    return this.renew(rejected.generation);
  }

  /**
   * `rejectedGeneration === null`: o token venceu pelo relógio. Senão: o ERP
   * recusou o par dessa geração. Em ambos, só um processo renova por vez.
   */
  private async renew(rejectedGeneration: number | null): Promise<TothFxAccess> {
    const deadline = this.now() + FX_WAIT_FOR_PEER_MS;

    for (;;) {
      const row = await readTokenRow(this.admin, this.conn.id);
      if (!row) throw new TothFxAuthError("Vínculo com o Toth inexistente. Faça o vínculo de novo.", "link_required");
      const jaRenovado = rejectedGeneration === null ? this.fresh(row) : Number(row.generation) > rejectedGeneration;
      if (jaRenovado) return this.accessOf(row); // outro processo já fez: zero refresh gasto

      if (await acquireLease(this.admin, this.conn.id, this.now())) break;
      if (this.now() >= deadline) {
        throw new TothFxTransientError("Renovação do token em andamento em outro processo; tente de novo.", null);
      }
      await this.sleep(500);
    }

    try {
      // Reconferir COM o lease: outro processo pode ter terminado entre a leitura e o CAS.
      const row = await readTokenRow(this.admin, this.conn.id);
      if (!row) throw new TothFxAuthError("Vínculo com o Toth inexistente. Faça o vínculo de novo.", "link_required");
      const jaRenovado = rejectedGeneration === null ? this.fresh(row) : Number(row.generation) > rejectedGeneration;
      if (jaRenovado) return this.accessOf(row);

      const refreshToken = await decryptSecret(row.refresh_ciphertext, row.refresh_nonce, requireKey());
      let tokens: TothFxTokenSet;
      try {
        tokens = await refreshAccessToken(this.creds, refreshToken, this.deps);
      } catch (err) {
        // Falha de rede depois de enviar: o ERP pode ter rotacionado e a resposta
        // se perdeu. Reenviar o MESMO refresh em até 60 s é tolerado — uma vez, já.
        if (err instanceof TothFxTransientError && err.ambiguous) {
          tokens = await refreshAccessToken(this.creds, refreshToken, this.deps);
        } else {
          throw err;
        }
      }

      const generation = await saveFxTokenSet(this.admin, {
        connectionId: this.conn.id,
        organizationId: this.conn.organizationId,
        tokens,
        now: this.now(),
      });
      await this.admin
        .from("toth_connections")
        .update({ fx_last_refresh_at: new Date(this.now()).toISOString() })
        .eq("id", this.conn.id);
      return { token: tokens.accessToken, generation };
    } catch (err) {
      await tripBreakerIfNeeded(this.admin, this.conn.id, err);
      throw err;
    } finally {
      await releaseLease(this.admin, this.conn.id);
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Disjuntor
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Erro que pede uma PESSOA → abre o disjuntor e marca o vínculo. Nada mais
 * conversa com o ERP até alguém agir: falha de auth repetida é exatamente o que
 * o firewall pune com ban de IP. Erro transitório (5xx, rede) NÃO abre: o
 * próximo ciclo tenta de novo.
 *
 * Devolve `true` se abriu.
 */
export async function tripBreakerIfNeeded(
  admin: SupabaseClient,
  connectionId: string,
  err: unknown,
  now = Date.now(),
): Promise<boolean> {
  if (!fxNeedsHumanAction(err)) return false;
  const code = (err as TothFxAuthError).code;
  const needsRelink = code === "invalid_grant" || code === "invalid_token" || code === "link_required";
  await admin
    .from("toth_connections")
    .update({
      fx_breaker_until: new Date(now + FX_BREAKER_MS).toISOString(),
      fx_breaker_reason: code,
      ...(needsRelink ? { fx_link_status: "link_required" } : {}),
      last_error: scrubCredentials((err as Error).message).slice(0, 500),
    })
    .eq("id", connectionId);
  return true;
}

/** Grava a falha em `last_error` (que membro da org lê) já sem credencial. */
export async function recordFxError(admin: SupabaseClient, connectionId: string, err: unknown): Promise<void> {
  const msg = err instanceof Error ? err.message : String(err);
  await admin.from("toth_connections").update({ last_error: scrubCredentials(msg).slice(0, 500) }).eq("id", connectionId);
}

export async function resetBreaker(admin: SupabaseClient, connectionId: string): Promise<void> {
  await admin
    .from("toth_connections")
    .update({ fx_breaker_until: null, fx_breaker_reason: null, last_error: null })
    .eq("id", connectionId);
}

// ─────────────────────────────────────────────────────────────────────────────
// State do PKCE
// ─────────────────────────────────────────────────────────────────────────────

export async function createOauthState(
  admin: SupabaseClient,
  params: {
    connectionId: string;
    organizationId: string;
    userId: string;
    state: string;
    verifier: string;
    now?: number;
  },
): Promise<void> {
  const now = params.now ?? Date.now();
  const verifier = await encryptSecret(params.verifier, requireKey());
  // Limpeza oportunista: state vencido há mais de 1 h não serve a ninguém.
  await admin.from("toth_oauth_states").delete().lt("expires_at", new Date(now - 3_600_000).toISOString());
  const { error } = await admin.from("toth_oauth_states").insert({
    state_hash: await sha256Hex(params.state),
    connection_id: params.connectionId,
    organization_id: params.organizationId,
    user_id: params.userId,
    verifier_ciphertext: verifier.ciphertext,
    verifier_nonce: verifier.nonce,
    expires_at: new Date(now + FX_STATE_TTL_MS).toISOString(),
  });
  if (error) throw new Error(`Falha ao registrar o state do vínculo: ${error.message}`);
}

export interface ConsumedOauthState {
  connectionId: string;
  organizationId: string;
  userId: string;
  verifier: string;
}

/**
 * Consome o state: uso único e dentro da validade. O UPDATE condicional é o que
 * garante "uma vez" — dois callbacks com o mesmo state, só um recebe a linha.
 * `null` para qualquer problema (state desconhecido, vencido, já usado): quem
 * chama não deve distinguir os casos para o usuário.
 */
export async function consumeOauthState(
  admin: SupabaseClient,
  state: string,
  now = Date.now(),
): Promise<ConsumedOauthState | null> {
  const { data, error } = await admin
    .from("toth_oauth_states")
    .update({ consumed_at: new Date(now).toISOString() })
    .eq("state_hash", await sha256Hex(state))
    .is("consumed_at", null)
    .gt("expires_at", new Date(now).toISOString())
    .select("connection_id, organization_id, user_id, verifier_ciphertext, verifier_nonce");
  if (error || !data || data.length !== 1) return null;
  const row = data[0];
  try {
    return {
      connectionId: row.connection_id as string,
      organizationId: row.organization_id as string,
      userId: row.user_id as string,
      verifier: await decryptSecret(row.verifier_ciphertext, row.verifier_nonce, requireKey()),
    };
  } catch {
    return null;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Fábrica para os syncs
// ─────────────────────────────────────────────────────────────────────────────

export type FxClientResult =
  | { ok: true; client: TothFxClient; connection: TothFxConnection }
  | {
      ok: false;
      reason:
        | "no_connection"
        | "not_oauth"
        | "not_linked"
        | "breaker_open"
        | "no_credentials"
        | "invalid_origin"
        | "tls_unsupported";
      message: string;
      connection: TothFxConnection | null;
    };

/**
 * Monta o cliente do Toth novo para uma org, ou diz por que NÃO deve falar com o
 * ERP agora. `not_oauth` é o estado normal das orgs que usam o caminho antigo.
 */
export async function createTothFxClientForOrg(
  admin: SupabaseClient,
  organizationId: string,
  deps: FxProviderDeps = {},
): Promise<FxClientResult> {
  const connection = await loadFxConnection(admin, organizationId);
  if (!connection) {
    return { ok: false, reason: "no_connection", message: "Nenhuma conexão com o ERP Toth.", connection };
  }
  if (connection.authMode !== "oauth_fx" || !connection.origin) {
    return { ok: false, reason: "not_oauth", message: "A conexão não usa o OAuth do Toth.", connection };
  }
  if (!validatedOrigin(connection.origin)) {
    return {
      ok: false,
      reason: "invalid_origin",
      message: "O endereço do Toth gravado na conexão não é um endereço público HTTPS válido. Salve-o de novo na tela do ERP.",
      connection,
    };
  }
  if (isBreakerOpen(connection, deps.now?.() ?? Date.now())) {
    return {
      ok: false,
      reason: "breaker_open",
      message: `Integração pausada (${connection.breakerReason ?? "falha de autorização"}). Corrija e reative na tela do ERP.`,
      connection,
    };
  }
  if (connection.linkStatus !== "linked" || connection.status !== "connected") {
    return { ok: false, reason: "not_linked", message: "O usuário do ERP ainda não foi vinculado.", connection };
  }
  const creds = await loadFxAppCredentials(admin, connection);
  if (!creds) {
    return { ok: false, reason: "no_credentials", message: "Credencial do aplicativo Toth indisponível. Informe-a de novo.", connection };
  }

  let fetchImpl: typeof fetch;
  try {
    fetchImpl = deps.fetchImpl ?? makeFxFetch(connection.caPem);
  } catch (err) {
    return {
      ok: false,
      reason: "tls_unsupported",
      message: err instanceof Error ? err.message : "Runtime sem suporte a certificado próprio.",
      connection,
    };
  }

  const provider = new SupabaseTothFxTokenProvider(admin, connection, creds, { ...deps, fetchImpl });
  return { ok: true, client: new TothFxClient(creds.origin, provider, { ...deps, fetchImpl }), connection };
}
