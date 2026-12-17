/**
 * Hook do vínculo OAuth 2.1 (authorization code + PKCE) com o ERP Toth.
 *
 * - Estado:    query direta a toth_connections (RLS: membro lê a própria org)
 * - Salvar:    Edge Function toth-fx-configure (endereço, credencial do app, CA)
 * - Vincular:  Edge Function toth-oauth-start → navegação completa ao Toth
 * - Reativar / Desfazer vínculo: toth-fx-configure com `action`
 *
 * 🔑 A senha do usuário do ERP nunca passa por aqui: o admin a digita na tela
 * de login do próprio Toth. O que o navegador manda é `client_id`/`client_secret`
 * do APLICATIVO, e só na ida — nada disso volta, e o PEM do certificado também
 * não (a leitura pergunta apenas se ele existe).
 *
 * As colunas `fx_*` ainda não estão no `types.ts` gerado, então a leitura passa
 * por `tothConnectionsTable()` com um tipo mínimo próprio, como o `useToth.ts`.
 */

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useOrganization } from "@/modules/identity";
import { toast } from "sonner";
import { notifyError } from "@/shared/errors";
import { tothConnectionsTable } from "../lib/toth-table";
import { extractFunctionError } from "./useToth";
import {
  tothOAuthPhase,
  type TothAuthMode,
  type TothLinkStatus,
  type TothOAuthPhase,
} from "../lib/toth-oauth";

// ─── Estado ─────────────────────────────────────────────────────────────────

/** Colunas lidas — espelho mínimo da migration do vínculo OAuth. */
interface TothOAuthRow {
  auth_mode: string | null;
  fx_base_url: string | null;
  /** Lida só para saber se existe; o conteúdo não é exibido. */
  fx_ca_pem: string | null;
  fx_link_status: string | null;
  fx_linked_at: string | null;
  fx_last_refresh_at: string | null;
  fx_breaker_until: string | null;
  fx_breaker_reason: string | null;
  last_error: string | null;
  status: string | null;
}

export interface TothOAuthState {
  authMode: TothAuthMode;
  origin: string | null;
  hasCa: boolean;
  linkStatus: TothLinkStatus;
  linkedAt: string | null;
  lastRefreshAt: string | null;
  breakerUntil: string | null;
  breakerReason: string | null;
  lastError: string | null;
  phase: TothOAuthPhase;
}

const EMPTY: TothOAuthState = {
  authMode: "legacy",
  origin: null,
  hasCa: false,
  linkStatus: "unlinked",
  linkedAt: null,
  lastRefreshAt: null,
  breakerUntil: null,
  breakerReason: null,
  lastError: null,
  phase: "unlinked",
};

const QUERY_KEY = "toth-oauth";

function asLinkStatus(v: string | null): TothLinkStatus {
  return v === "linked" || v === "link_required" ? v : "unlinked";
}

export function useTothOAuthState() {
  const { organizationId, isReady } = useOrganization();

  return useQuery({
    queryKey: [QUERY_KEY, organizationId],
    queryFn: async (): Promise<TothOAuthState> => {
      if (!organizationId) return EMPTY;

      const { data, error } = await tothConnectionsTable()
        .select(
          "auth_mode, fx_base_url, fx_ca_pem, fx_link_status, fx_linked_at, fx_last_refresh_at, " +
            "fx_breaker_until, fx_breaker_reason, last_error, status",
        )
        .eq("organization_id", organizationId)
        .maybeSingle();

      if (error) throw error;
      const row = data as TothOAuthRow | null;
      if (!row) return EMPTY;

      const linkStatus = asLinkStatus(row.fx_link_status);
      return {
        authMode: row.auth_mode === "oauth_fx" ? "oauth_fx" : "legacy",
        origin: row.fx_base_url ?? null,
        hasCa: !!row.fx_ca_pem,
        linkStatus,
        linkedAt: row.fx_linked_at ?? null,
        lastRefreshAt: row.fx_last_refresh_at ?? null,
        breakerUntil: row.fx_breaker_until ?? null,
        breakerReason: row.fx_breaker_reason ?? null,
        lastError: row.last_error ?? null,
        phase: tothOAuthPhase({ linkStatus, breakerUntil: row.fx_breaker_until ?? null }),
      };
    },
    enabled: isReady && !!organizationId,
    staleTime: 30_000,
  });
}

// ─── Chamadas ───────────────────────────────────────────────────────────────

/** Invoca a function e normaliza os dois jeitos de falhar (HTTP e `{error}` 200). */
async function invokeFx<T>(name: string, body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke(name, { body });
  if (error) throw await extractFunctionError(error);
  if (data?.error) throw new Error(data.error);
  return data as T;
}

export interface TothFxConfigureInput {
  /** `https://host:porta`, já normalizado. */
  origin: string;
  /** Juntos ou nenhum. Em branco = mantém o que está salvo. */
  clientId?: string;
  clientSecret?: string;
  /**
   * Certificado PÚBLICO do servidor. `undefined` mantém o salvo; string vazia
   * remove.
   */
  caPem?: string;
}

interface TothFxConfigureResult {
  success: boolean;
  origin: string;
  has_ca: boolean;
  has_credentials: boolean;
  link_status: TothLinkStatus;
  auth_mode: TothAuthMode;
}

export function useSaveTothFxConfig() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: TothFxConfigureInput) =>
      invokeFx<TothFxConfigureResult>("toth-fx-configure", {
        action: "save",
        origin: input.origin,
        ...(input.clientId && input.clientSecret
          ? { client_id: input.clientId, client_secret: input.clientSecret }
          : {}),
        ...(input.caPem !== undefined ? { ca_pem: input.caPem } : {}),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [QUERY_KEY] });
      queryClient.invalidateQueries({ queryKey: ["toth-status"] });
      toast.success("Configuração do Toth salva");
    },
    onError: (error: Error) => {
      notifyError(error, { fallback: "Não foi possível salvar a configuração do Toth." });
    },
  });
}

/** Pede o endereço de autorização e leva o navegador inteiro até o Toth. */
export function useStartTothOAuth() {
  return useMutation({
    mutationFn: async () => {
      const data = await invokeFx<{ authorize_url: string }>("toth-oauth-start", {});
      if (!data?.authorize_url) throw new Error("O Toth não devolveu o endereço de login.");
      return data.authorize_url;
    },
    onSuccess: (url) => {
      window.location.assign(url);
    },
    onError: (error: Error) => {
      notifyError(error, { fallback: "Não foi possível iniciar o vínculo com o Toth." });
    },
  });
}

export function useResetTothBreaker() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: () => invokeFx<{ success: boolean }>("toth-fx-configure", { action: "reset_breaker" }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [QUERY_KEY] });
      toast.success("Integração reativada");
    },
    onError: (error: Error) => {
      notifyError(error, { fallback: "Não foi possível reativar a integração." });
    },
  });
}

export function useUnlinkToth() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: () =>
      invokeFx<{ success: boolean; revoked_at_erp: boolean }>("toth-fx-configure", {
        action: "unlink",
      }),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: [QUERY_KEY] });
      queryClient.invalidateQueries({ queryKey: ["toth-status"] });
      toast.success("Vínculo desfeito", {
        // Sem a revogação no ERP o token antigo continua válido lá até expirar —
        // a pessoa precisa saber para pedir a revogação ao administrador.
        description: data?.revoked_at_erp
          ? undefined
          : "O Toth não confirmou a revogação. Peça ao administrador do ERP para revogar o acesso.",
      });
    },
    onError: (error: Error) => {
      notifyError(error, { fallback: "Não foi possível desfazer o vínculo." });
    },
  });
}
