import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useOrganization } from "@/modules/identity";

export interface CidadeErp {
  cidade: string;
  total: number;
}

/**
 * Cidades do cadastro do ERP da org, com a contagem de clientes — as opções do
 * filtro de cidade da Ficha do Parceiro.
 *
 * `enabled` só liga com o painel aberto: a lista tem mais de mil linhas e não
 * precisa ir ao banco para quem nunca abre o filtro. O corte por org é do banco
 * (RLS do chamador + `get_my_organization_ids`); a chave de cache leva a org
 * para a lista de uma não aparecer na outra.
 *
 * 🔴 Exige a migration `20280212000000` aplicada.
 */
export function useCidadesErp(enabled: boolean) {
  const { organizationId, isReady } = useOrganization();
  return useQuery<CidadeErp[]>({
    queryKey: ["leads", "cidades-erp", organizationId],
    enabled: enabled && isReady && !!organizationId,
    staleTime: 10 * 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("filtro_cidades_erp" as never);
      if (error) throw error;
      return ((data ?? []) as Array<{ cidade: string; total: number | string }>).map((r) => ({
        cidade: r.cidade,
        total: Number(r.total),
      }));
    },
  });
}
