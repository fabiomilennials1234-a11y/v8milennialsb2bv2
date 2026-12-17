/**
 * toth-oauth-callback
 *
 * `redirect_uri` do vínculo OAuth do Toth — cadastrado na SCL pelo TEXTO EXATO.
 * Recebe o navegador do usuário depois do login no ERP:
 *
 *   GET ?code&state&iss                      sucesso
 *   GET ?error&error_description&state&iss   recusa
 *
 * Sem JWT (é navegação do ERP, não chamada do app): a autenticação é o `state` de
 * uso único que nós mesmos emitimos em `toth-oauth-start`.
 *
 * Regras de segurança desta função:
 *  - o `state` é consumido ANTES de qualquer outra coisa, mesmo na recusa;
 *  - `iss` tem de bater com o servidor para o qual mandamos o usuário (RFC 9207);
 *  - `code`, `state`, token e verifier não entram em log, em erro nem em redirect;
 *  - o redirect final leva só um código curto de resultado.
 *
 * 🔴 Por isso esta função NÃO usa `withErrorBoundary`: ele registra `req.url` em
 * toda exceção, e aqui a URL carrega o `code` (vale 90 s, mas é credencial) e o
 * `state`. Todo caminho de erro termina num redirect com código fixo.
 */

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { withSecurityHeaders } from "../_shared/security-headers.ts";
import { logRuntime } from "../_shared/logger.ts";
import {
  exchangeAuthorizationCode,
  issuerMatches,
  makeFxFetch,
} from "../_shared/erp/toth-fx.ts";
import {
  consumeOauthState,
  fxRedirectUri,
  loadFxAppCredentials,
  loadFxConnection,
  saveFxTokenSet,
  tripBreakerIfNeeded,
} from "../_shared/erp/toth-fx-store.ts";

const DEFAULT_APP_URL = "https://torquecrm.com.br";

/** Erros do authorize que a tela pode mostrar com texto próprio. Resto vira genérico. */
const KNOWN_DENIALS = new Set([
  "access_denied",
  "login_required",
  "invalid_request",
  "unauthorized_client",
  "invalid_scope",
  "server_error",
]);

/** `APP_URL` malformado não pode derrubar o callback — cairia no boundary e na URL com `code`. */
function appUrl(): URL {
  try {
    return new URL(Deno.env.get("APP_URL") ?? DEFAULT_APP_URL);
  } catch {
    return new URL(DEFAULT_APP_URL);
  }
}

function redirect(params: Record<string, string>): Response {
  const target = new URL("/configuracoes", appUrl());
  target.search = new URLSearchParams({ tab: "integracoes", ...params }).toString();
  return new Response(null, {
    status: 302,
    headers: withSecurityHeaders({
      Location: target.toString(),
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    }),
  });
}

async function handle(req: Request): Promise<Response> {
  if (req.method !== "GET") return new Response(null, { status: 405 });

  const url = new URL(req.url);
  const state = url.searchParams.get("state") ?? "";
  if (!state) return redirect({ toth: "error", reason: "state_invalido" });

  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });

  // Consome primeiro: uso único, inclusive quando o ERP devolve recusa.
  const consumed = await consumeOauthState(admin, state);
  if (!consumed) return redirect({ toth: "error", reason: "state_invalido" });

  const denial = url.searchParams.get("error");
  if (denial) {
    return redirect({
      toth: "error",
      reason: "autorizacao_recusada",
      detail: KNOWN_DENIALS.has(denial) ? denial : "erro",
    });
  }

  const code = url.searchParams.get("code");
  if (!code) return redirect({ toth: "error", reason: "codigo_ausente" });

  // O admin que iniciou ainda é admin desta org?
  const { data: member } = await admin
    .from("team_members")
    .select("role")
    .eq("user_id", consumed.userId)
    .eq("organization_id", consumed.organizationId)
    .maybeSingle();
  if (!member || !["admin", "master"].includes(member.role as string)) {
    return redirect({ toth: "error", reason: "sem_permissao" });
  }

  const conn = await loadFxConnection(admin, consumed.organizationId);
  if (!conn || conn.id !== consumed.connectionId || !conn.origin) {
    return redirect({ toth: "error", reason: "conexao_invalida" });
  }
  // `loadFxAppCredentials` revalida a origem (a RLS deixa o admin gravá-la direto).
  const creds = await loadFxAppCredentials(admin, conn);
  if (!creds) return redirect({ toth: "error", reason: "credencial_ausente" });
  if (!issuerMatches(url.searchParams.get("iss"), creds.origin)) {
    return redirect({ toth: "error", reason: "servidor_inesperado" });
  }

  let tokens;
  try {
    tokens = await exchangeAuthorizationCode(
      creds,
      { code, redirectUri: fxRedirectUri(), codeVerifier: consumed.verifier },
      { fetchImpl: makeFxFetch(conn.caPem) },
    );
  } catch (err) {
    // Troca recusada pelo Toth, ou seja, aplicativo ou credencial incorretos. Não
    // retenta (o código já foi gasto de qualquer modo) e abre o disjuntor.
    await tripBreakerIfNeeded(admin, conn.id, err);
    return redirect({ toth: "error", reason: "troca_recusada" });
  }

  await saveFxTokenSet(admin, {
    connectionId: conn.id,
    organizationId: conn.organizationId,
    tokens,
  });

  const now = new Date().toISOString();
  await admin
    .from("toth_connections")
    .update({
      auth_mode: "oauth_fx",
      status: "connected",
      fx_link_status: "linked",
      fx_linked_at: now,
      fx_linked_by: consumed.userId,
      fx_last_refresh_at: now,
      fx_breaker_until: null,
      fx_breaker_reason: null,
      last_error: null,
      connected_at: now,
    })
    .eq("id", conn.id);

  await logRuntime({
    organizationId: conn.organizationId,
    module: "general",
    action: "toth_oauth_linked",
    status: "success",
  });
  return redirect({ toth: "linked" });
}

Deno.serve(async (req) => {
  try {
    return await handle(req);
  } catch {
    // Nem exceção de SDK nem do ERP podem carregar `code`/token para o redirect.
    return redirect({ toth: "error", reason: "erro_na_integracao" });
  }
});
