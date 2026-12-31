import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

/**
 * Interface para resumo de conversa
 */
interface ConversationSummary {
  id: string;
  lead_id: string;
  conversation_id: string | null;
  summary: string;
  key_points: string[];
  sentiment: 'positive' | 'neutral' | 'negative';
  lead_temperature: 'cold' | 'warm' | 'hot';
  objections: string[];
  questions_asked: string[];
  next_action: string;
  coaching_tips: string[];
  message_count: number;
  created_at: string;
  updated_at: string;
}

/**
 * Hook para buscar resumo da conversa
 */
export function useConversationSummary(leadId: string | null) {
  return useQuery({
    queryKey: ["conversation-summary", leadId],
    queryFn: async () => {
      if (!leadId) return null;

      const { data, error } = await supabase
        .from("conversation_summaries")
        .select("*")
        .eq("lead_id", leadId)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (error) {
        console.error("[useConversationSummary] Error:", error);
        return null;
      }

      return data as ConversationSummary | null;
    },
    enabled: !!leadId,
  });
}

/**
 * Hook para gerar/regenerar resumo da conversa
 */
export function useGenerateSummary() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ leadId, forceRegenerate = false }: { leadId: string; forceRegenerate?: boolean }) => {
      const { data, error } = await supabase.functions.invoke("summarize-conversation", {
        body: {
          lead_id: leadId,
          force_regenerate: forceRegenerate,
        },
      });

      // Relança o `FunctionsHttpError` intacto. Embrulhá-lo num `new Error(...)`
      // jogava fora o corpo — e com `error` setado, `data` vem `null`, então o
      // `data?.error` nunca achava a recusa. O `notifyError` de quem chama lê o
      // corpo e mostra a recusa em PT da `summarize-conversation` (ADR-0038).
      if (error) throw error;

      return data as ConversationSummary;
    },
    onSuccess: (_, variables) => {
      queryClient.invalidateQueries({ queryKey: ["conversation-summary", variables.leadId] });
    },
  });
}
