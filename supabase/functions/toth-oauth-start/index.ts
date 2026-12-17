/**
 * toth-oauth-start
 *
 * Começa o vínculo do usuário do ERP (authorization code + PKCE S256). Admin da
 * org apenas. Gera `state` e `code_verifier`, guarda os dois (uso único, 10 min,
 * verifier cifrado) e devolve a URL de autorização do Toth para a tela abrir.
 *
 * Esta função NÃO fala com o ERP: só monta uma URL. O usuário digita a senha na
 * tela de login do próprio Toth — o CRM nunca a vê.
 *
 * Resposta: { authorize_url }
 */

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { getCorsHeaders } from "../_shared/cors.ts";
import { withSecurityHeaders } from "../_shared/security-headers.ts";
import { withErrorBoundary } from "../_shared/error-boundary.ts";
import { logRuntime } from "../_shared/logger.ts";
import { resolveAdminOrg } from "../_shared/erp/erp-admin-auth.ts";
import { buildAuthorizeUrl, createPkce, createState } from "../_shared/erp/toth-fx.ts";
import {
  createOauthState,
  fxRedirectUri,
  loadFxAppCredentials,
  loadFxConnection,
} from "../_shared/erp/toth-fx-store.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

const json = (body: unknown, headers: Record<string, string>, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...headers, "Content-Type": "application/json" },
  });

Deno.serve(
  withErrorBoundary("toth-oauth-start", async (req) => {
    const cors = withSecurityHeaders(getCorsHeaders(req.headers.get("origin")));
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (req.method !== "POST") return json({ error: "Método não permitido" }, cors, 405);

    const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });

    const auth = await resolveAdminOrg(admin, req.headers.get("Authorization"), "vincular o ERP");
    if (!auth.ok) return json({ error: auth.error }, cors);
    const { organizationId, userId } = auth;

    const conn = await loadFxConnection(admin, organizationId);
    if (!conn?.origin) {
      return json({ error: "Informe o endereço do Toth e a credencial do aplicativo antes de vincular." }, cors);
    }
    const creds = await loadFxAppCredentials(admin, conn);
    if (!creds) {
      return json({ error: "Informe o client_id e o client_secret do aplicativo antes de vincular." }, cors);
    }

    const { verifier, challenge } = await createPkce();
    const state = createState();
    await createOauthState(admin, {
      connectionId: conn.id,
      organizationId,
      userId,
      state,
      verifier,
    });

    await logRuntime({ organizationId, module: "general", action: "toth_oauth_start", status: "success" });

    return json(
      {
        authorize_url: buildAuthorizeUrl({
          origin: creds.origin,
          clientId: creds.clientId,
          redirectUri: fxRedirectUri(),
          state,
          challenge,
        }),
      },
      cors,
    );
  }),
);
