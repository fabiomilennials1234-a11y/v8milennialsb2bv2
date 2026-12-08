import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useOrganization } from "@/modules/identity";

export interface StageCallEntry {
  id: string;
  name: string;
  company: string | null;
}

interface EntryRow {
  id: string;
  lead: { name: string | null; company: string | null } | null;
}

// 100 uuids ≈ 4 KB de URL: folga para o limite do gateway.
const CHUNK = 100;

/**
 * Os negócios que formam uma contagem de "Ligações concluídas".
 *
 * Lazy (`enabled`): só busca quando o hover abre — a tabela inteira tem uma
 * linha por dia e vendedor, e quase ninguém abre todas. Ids sem linha de volta
 * (card excluído, ou fora do alcance do RLS de quem vê) não entram na lista;
 * quem chama compara com `entryIds.length` para avisar.
 */
export function useStageCallEntries(entryIds: readonly string[], enabled: boolean) {
  const { organizationId } = useOrganization();
  const ids = [...entryIds].sort();

  return useQuery({
    queryKey: ["stage-call-entries", organizationId, ids],
    enabled: enabled && !!organizationId && ids.length > 0,
    staleTime: 60_000,
    queryFn: async ({ signal }): Promise<StageCallEntry[]> => {
      if (!organizationId) return [];
      const found: StageCallEntry[] = [];
      for (let i = 0; i < ids.length; i += CHUNK) {
        const { data, error } = await supabase
          .from("pipeline_entries")
          .select("id, lead:leads(name, company)")
          .eq("organization_id", organizationId)
          .in("id", ids.slice(i, i + CHUNK))
          .abortSignal(signal)
          .overrideTypes<EntryRow[], { merge: false }>();
        if (error) throw error;
        for (const row of data) {
          found.push({ id: row.id, name: row.lead?.name?.trim() || "Sem nome", company: row.lead?.company ?? null });
        }
      }
      return found.sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
    },
  });
}
