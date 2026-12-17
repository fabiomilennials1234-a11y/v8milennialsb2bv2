/**
 * toth-fx-configure
 *
 * Configura o Toth novo (OAuth 2.1) de uma org — admin apenas. NÃO fala com o ERP:
 * só grava endereço, certificado público e a credencial do aplicativo. Quem fala
 * com o ERP é o vínculo (`toth-oauth-start` + callback) e os syncs.
 *
 * Body (`action` default "save"):
 *   { action?: "save", origin, client_id?, client_secret?, ca_pem? }
 *   { action: "reset_breaker" }   // reativa depois de corrigir a causa
 *   { action: "unlink" }          // desfaz o vínculo (revoga no ERP e apaga os tokens)
 *
 * Resposta: estado público da conexão. Nunca devolve segredo.
 */

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { getCorsHeaders } from "../_shared/cors.ts";
import { withSecurityHeaders } from "../_shared/security-headers.ts";
import { withErrorBoundary } from "../_shared/error-boundary.ts";
import { logRuntime } from "../_shared/logger.ts";
import { resolveAdminOrg } from "../_shared/erp/erp-admin-auth.ts";
import { UnsafeErpUrlError } from "../_shared/erp/toth-url.ts";
import { makeFxFetch, normalizeFxOrigin, revokeRefreshToken } from "../_shared/erp/toth-fx.ts";
import {
  loadFxAppCredentials,
  loadFxConnection,
  resetBreaker,
  storeFxAppCredentials,
} from "../_shared/erp/toth-fx-store.ts";
import { decryptSecret } from "../_shared/crypto.ts";
import { TOTH_ENCRYPTION_KEY_HEX } from "../_shared/erp/toth-credentials.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

const MAX_PEM_BYTES = 16_000;

const json = (body: unknown, headers: Record<string, string>, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...headers, "Content-Type": "application/json" },
  });

/** Só certificado PÚBLICO. Chave privada colada aqui seria gravada em coluna legível por membro. */
function validatePem(raw: string): string | null {
  const pem = raw.trim();
  if (!pem) return null;
  if (pem.length > MAX_PEM_BYTES) throw new UnsafeErpUrlError("O certificado é grande demais.");
  if (/PRIVATE KEY/i.test(pem)) {
    throw new UnsafeErpUrlError("Isto é uma chave PRIVADA. Envie apenas o certificado público (BEGIN CERTIFICATE).");
  }
  if (!/^-----BEGIN CERTIFICATE-----[\s\S]+-----END CERTIFICATE-----$/.test(pem)) {
    throw new UnsafeErpUrlError("Certificado inválido. Use o formato PEM (-----BEGIN CERTIFICATE-----).");
  }
  return pem;
}

Deno.serve(
  withErrorBoundary("toth-fx-configure", async (req) => {
    const cors = withSecurityHeaders(getCorsHeaders(req.headers.get("origin")));
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });

    const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });

    const auth = await resolveAdminOrg(admin, req.headers.get("Authorization"), "configurar o ERP");
    if (!auth.ok) return json({ error: auth.error }, cors);
    const { organizationId, userId } = auth;

    const body = await req.json().catch(() => ({}));
    const action = typeof body.action === "string" ? body.action : "save";

    // ── reativar depois de corrigir a causa ────────────────────────────────
    if (action === "reset_breaker") {
      const conn = await loadFxConnection(admin, organizationId);
      if (!conn) return json({ error: "Nenhuma conexão com o Toth." }, cors);
      await resetBreaker(admin, conn.id);
      await logRuntime({ organizationId, module: "general", action: "toth_fx_reset_breaker", status: "success" });
      return json({ success: true }, cors);
    }

    // ── desfazer o vínculo ─────────────────────────────────────────────────
    if (action === "unlink") {
      const conn = await loadFxConnection(admin, organizationId);
      if (!conn) return json({ error: "Nenhuma conexão com o Toth." }, cors);

      // Revogar no ERP é tentativa de boa-fé: se o ERP não responder, o vínculo é
      // apagado do nosso lado de qualquer jeito (o refresh morre sozinho em 30 dias).
      let revoked = false;
      try {
        const creds = await loadFxAppCredentials(admin, conn);
        const { data: row } = await admin
          .from("toth_oauth_tokens")
          .select("refresh_ciphertext, refresh_nonce")
          .eq("connection_id", conn.id)
          .maybeSingle();
        if (creds && row) {
          const refresh = await decryptSecret(row.refresh_ciphertext, row.refresh_nonce, TOTH_ENCRYPTION_KEY_HEX);
          await revokeRefreshToken(creds, refresh, { fetchImpl: makeFxFetch(conn.caPem) });
          revoked = true;
        }
      } catch {
        revoked = false;
      }
      await admin.from("toth_oauth_tokens").delete().eq("connection_id", conn.id);
      await admin
        .from("toth_connections")
        .update({
          auth_mode: "legacy",
          fx_link_status: "unlinked",
          fx_linked_at: null,
          fx_linked_by: null,
          fx_breaker_until: null,
          fx_breaker_reason: null,
        })
        .eq("id", conn.id);
      await logRuntime({ organizationId, module: "general", action: "toth_fx_unlink", status: "success" });
      return json({ success: true, revoked_at_erp: revoked }, cors);
    }

    if (action !== "save") return json({ error: "Ação desconhecida." }, cors, 400);

    // ── salvar endereço, certificado e credencial do aplicativo ────────────
    const clientId = typeof body.client_id === "string" ? body.client_id.trim() : "";
    const clientSecret = typeof body.client_secret === "string" ? body.client_secret.trim() : "";
    if (Boolean(clientId) !== Boolean(clientSecret)) {
      return json({ error: "Informe client_id e client_secret juntos, ou deixe os dois em branco." }, cors);
    }

    let origin: string;
    let caPem: string | null;
    try {
      origin = normalizeFxOrigin(typeof body.origin === "string" ? body.origin : "", {
        allowPrivateHosts: Deno.env.get("TOTH_ALLOW_PRIVATE_HOSTS") === "1",
      });
      caPem = typeof body.ca_pem === "string" ? validatePem(body.ca_pem) : null;
    } catch (err) {
      if (err instanceof UnsafeErpUrlError) return json({ error: err.message }, cors);
      throw err;
    }

    const existing = await loadFxConnection(admin, organizationId);
    let connectionId: string;

    if (!existing) {
      // `base_url` (legado) é NOT NULL: recebe a mesma origem, só para satisfazer o
      // schema — nenhum código do caminho novo a lê.
      const { data: created, error } = await admin
        .from("toth_connections")
        .insert({
          organization_id: organizationId,
          user_id: userId,
          status: "disconnected",
          base_url: origin,
          fx_base_url: origin,
          fx_ca_pem: caPem,
        })
        .select("id")
        .maybeSingle();
      if (error || !created) return json({ error: "Erro ao salvar a conexão." }, cors);
      connectionId = created.id as string;
    } else {
      connectionId = existing.id;
      const originMudou = existing.origin !== null && existing.origin !== origin;
      const { error } = await admin
        .from("toth_connections")
        .update({
          fx_base_url: origin,
          // Ausente no corpo = mantém; string vazia = remove.
          ...(typeof body.ca_pem === "string" ? { fx_ca_pem: caPem } : {}),
          // Outro servidor invalida tokens e vínculo: refazer do zero.
          ...(originMudou
            ? { auth_mode: "legacy", fx_link_status: "unlinked", fx_linked_at: null, fx_linked_by: null }
            : {}),
        })
        .eq("id", connectionId);
      if (error) return json({ error: "Erro ao salvar a conexão." }, cors);
      if (originMudou) await admin.from("toth_oauth_tokens").delete().eq("connection_id", connectionId);
    }

    if (clientId && clientSecret) {
      try {
        await storeFxAppCredentials(admin, { connectionId, organizationId, clientId, clientSecret });
      } catch (err) {
        return json({ error: err instanceof Error ? err.message : "Erro ao salvar credenciais." }, cors);
      }
    }

    await logRuntime({ organizationId, module: "general", action: "toth_fx_configure", status: "success" });

    const conn = await loadFxConnection(admin, organizationId);
    const { data: sec } = await admin
      .from("toth_connection_secrets")
      .select("fx_client_id_ciphertext")
      .eq("connection_id", connectionId)
      .maybeSingle();
    return json(
      {
        success: true,
        origin,
        has_ca: Boolean(conn?.caPem),
        has_credentials: Boolean(sec?.fx_client_id_ciphertext),
        link_status: conn?.linkStatus ?? "unlinked",
        auth_mode: conn?.authMode ?? "legacy",
      },
      cors,
    );
  }),
);
