import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useOrganization } from "@/modules/identity";
import { applyLeadListFilters } from "@/modules/leads/lib/lead-list-filters";
import { useClassificacaoCafeJurere } from "@/modules/leads/hooks/useClassificacaoCafeJurere";
import { useOrgUsaLeiDoErp } from "@/modules/leads/hooks/useOrgUsaLeiDoErp";
import { PAGINA_SEM_AGENDA, filtrosSemAgenda } from "@/modules/analytics/lib/clientes-sem-agenda";

export interface ClienteSemAgenda {
  id: string;
  name: string | null;
  company: string | null;
  phone: string | null;
  erpCode: string | null;
  uf: string | null;
}

interface Params {
  busca: string;
  /** `team_members.id` na visão "Meus"; `null` = a org inteira. */
  donoId: string | null;
  page: number;
  /** Só consulta quando a visão "Sem agenda" está aberta. */
  ativo: boolean;
}

/**
 * Clientes sem nenhum compromisso aberto, por página, com a contagem exata.
 *
 * 🔴 EXIGE a migration `20280206000000` (coluna `leads.tem_agenda`), já em
 * produção desde 07/12. Sem ela o PostgREST devolve 400 e a lista dá erro, que
 * a tela mostra com "Tentar de novo" — não some em silêncio.
 *
 * O recorte vem de `applyLeadListFilters`, a fonte única da lista de leads. Ela
 * não põe a org nem o guard de apagado/sombra: isso é de quem chama, e aqui é
 * repetido como em `applyLeadsFilters` (hooks/useLeads) e `useLeadsStats`.
 */
export function useClientesSemAgenda({ busca, donoId, page, ativo }: Params) {
  const { organizationId, isReady } = useOrganization();
  const usaCadastroErpCafeJurere = useClassificacaoCafeJurere();
  const { usaLeiDoErp, isLoading: carregandoLei } = useOrgUsaLeiDoErp();
  const termo = busca.trim();

  return useQuery({
    queryKey: [
      "comando", "agenda-unificada", "sem-agenda",
      organizationId, page, termo, donoId, usaCadastroErpCafeJurere, usaLeiDoErp,
    ],
    // A lei da org decide quem é "cliente": consultar antes de sabê-la mostraria
    // a lista errada por um instante.
    enabled: ativo && isReady && !!organizationId && !carregandoLei,
    staleTime: 30_000,
    // Trocar de página não pisca a lista inteira.
    placeholderData: keepPreviousData,
    queryFn: async (): Promise<{ linhas: ClienteSemAgenda[]; total: number }> => {
      let q = supabase
        .from("leads")
        .select("id, name, company, phone, erp_code, uf", { count: "exact" })
        .eq("organization_id", organizationId as string)
        .is("deleted_at", null)
        .or("is_shadow.is.null,is_shadow.eq.false");
      q = applyLeadListFilters(q, filtrosSemAgenda({ busca: termo, donoId, usaCadastroErpCafeJurere, usaLeiDoErp }));
      const { data, error, count } = await q
        .order("name", { ascending: true })
        .order("id", { ascending: true })
        .range(page * PAGINA_SEM_AGENDA, (page + 1) * PAGINA_SEM_AGENDA - 1);
      if (error) throw error;
      return {
        total: count ?? 0,
        linhas: (data ?? []).map((l) => ({
          id: l.id as string,
          name: (l.name as string | null) ?? null,
          company: (l.company as string | null) ?? null,
          phone: (l.phone as string | null) ?? null,
          erpCode: (l.erp_code as string | null) ?? null,
          uf: (l.uf as string | null) ?? null,
        })),
      };
    },
  });
}
