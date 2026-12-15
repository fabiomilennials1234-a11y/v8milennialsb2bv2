import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useOrganization } from "@/modules/identity";
import { useAuth } from "@/modules/identity";
import { toast } from "sonner";
import { notifyError } from "@/shared/errors/notify";

export interface ApiKey {
  id: string;
  name: string;
  key_prefix: string;
  scopes: string[];
  rate_limit_per_minute: number;
  last_used_at: string | null;
  expires_at: string | null;
  is_active: boolean;
  created_at: string;
}

export function useApiKeys() {
  const { organizationId } = useOrganization();
  const orgId = organizationId;

  return useQuery<ApiKey[]>({
    queryKey: ["api-keys", orgId],
    queryFn: async () => {
      const { data, error } = await (supabase.from as any)("api_keys")
        .select("id, name, key_prefix, scopes, rate_limit_per_minute, last_used_at, expires_at, is_active, created_at")
        .eq("organization_id", orgId!)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return (data ?? []) as ApiKey[];
    },
    enabled: !!orgId,
  });
}

/**
 * Tradução, para quem cria ou revoga uma chave, dos erros que `generate_api_key`
 * e as checagens deste módulo levantam. `undefined` = sem tradução de domínio; o
 * catálogo de erros (ADR-0038) decide a mensagem.
 *
 * O erro do supabase-js é um objeto com `message`, não `instanceof Error`.
 */
export function mensagemDeErroDaChave(error: unknown): string | undefined {
  const raw =
    typeof error === "object" && error !== null && typeof (error as { message?: unknown }).message === "string"
      ? (error as { message: string }).message
      : "";
  if (raw.includes("Forbidden")) return "Só administradores da organização podem criar chaves de API.";
  // Mensagens que a própria função e o hook escrevem para o usuário.
  if (raw.startsWith("Escopo inválido") || raw.startsWith("A chave ")) return raw;
  return undefined;
}

export function useCreateApiKey() {
  const queryClient = useQueryClient();
  const { organizationId } = useOrganization();
  const { user } = useAuth();

  return useMutation({
    mutationFn: async (input: {
      name: string;
      scopes?: string[];
      rate_limit_per_minute?: number;
      expires_at?: string;
    }) => {
      // Escopos, limite e validade vão no MESMO chamado. O padrão anterior era
      // criar e depois `UPDATE api_keys SET scopes`, do lado do cliente — e a
      // RLS filtrava esse UPDATE em silêncio para quem é master sem vínculo
      // ativo na organização: o supabase-js devolve sucesso com zero linhas
      // afetadas. A chave nascia com o default da coluna e o erro só aparecia
      // depois, como 403 na integração.
      const { data, error } = await supabase.rpc("generate_api_key", {
        p_org_id: organizationId!,
        p_name: input.name,
        p_created_by: user!.id,
        // `?? null` passava com os tipos antigos, em que os parâmetros
        // opcionais da RPC chegavam como `any`. Nos tipos gerados de prod eles
        // são `T | undefined`: "não informado" em argumento de RPC é ausência,
        // não nulo.
        p_scopes: input.scopes ?? undefined,
        p_rate_limit_per_minute: input.rate_limit_per_minute ?? undefined,
        p_expires_at: input.expires_at ?? undefined,
      });
      if (error) throw error;

      const result = data as {
        key_id: string;
        raw_key: string;
        prefix: string;
        scopes: string[];
      };

      // A função devolve o que FICOU gravado. Se divergir do pedido, quem criou
      // precisa saber agora — não na primeira chamada que tomar 403.
      const pedidos = input.scopes ?? [];
      const faltando = pedidos.filter((s) => !(result.scopes ?? []).includes(s));
      if (faltando.length > 0) {
        throw new Error(
          `A chave foi criada, mas sem os escopos: ${faltando.join(", ")}. Fale com o suporte antes de usá-la.`,
        );
      }

      return { id: result.key_id, key: result.raw_key, scopes: result.scopes ?? [] };
    },
    onSuccess: () => {
      toast.success("API key criada — copie agora, não será exibida novamente");
      queryClient.invalidateQueries({ queryKey: ["api-keys"] });
    },
    // Sem isto o erro sumia: a tela faz `catch {}` e o handler global só relata.
    // Para quem clicava, "Criar chave" simplesmente não fazia nada.
    onError: (error) => {
      notifyError(error, {
        fallback: "Não foi possível criar a chave de API.",
        message: mensagemDeErroDaChave(error),
        context: { feature: "api_keys" },
      });
      // Uma chave pode ter sido criada com escopos faltando: a lista precisa mostrá-la.
      queryClient.invalidateQueries({ queryKey: ["api-keys"] });
    },
  });
}

export function useRevokeApiKey() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (keyId: string) => {
      // `.select` devolve as linhas afetadas: a RLS filtra o UPDATE sem erro, e
      // zero linhas não pode virar "API key revogada".
      const { data, error } = await (supabase.from as any)("api_keys")
        .update({ is_active: false, revoked_at: new Date().toISOString() })
        .eq("id", keyId)
        .select("id");
      if (error) throw error;
      if (!data || data.length === 0) {
        throw new Error("A chave não foi revogada: só administradores da organização podem revogar chaves.");
      }
    },
    onSuccess: () => {
      toast.success("API key revogada");
      queryClient.invalidateQueries({ queryKey: ["api-keys"] });
    },
    onError: (error) => {
      notifyError(error, {
        fallback: "Não foi possível revogar a chave de API.",
        message: mensagemDeErroDaChave(error),
        context: { feature: "api_keys" },
      });
    },
  });
}
