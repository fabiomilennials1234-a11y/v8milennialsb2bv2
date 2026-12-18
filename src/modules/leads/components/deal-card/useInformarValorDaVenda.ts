import { useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { isMissingSchemaError } from "@/lib/rpc-errors";
import { toast } from "sonner";
import type { CorrecaoVendaHistorica } from "@/modules/leads/components/deal-card/types";
import { CHAVES_DA_VENDA, correcaoVendaError } from "./useCorrigirVendaHistorica";

const errors: Record<string, string> = {
  entry_not_found: "Card não encontrado. Atualize a ficha.",
  entry_not_won: "Este card não está numa etapa de venda. Atualize a ficha.",
  sale_already_linked: "Esta venda já tem negócio. Atualize a ficha e use “Corrigir data e valor da venda”.",
};

export function informarValorError(error: { message?: string; code?: string }) {
  if (isMissingSchemaError(error)) return "A correção de vendas ainda não está disponível neste ambiente.";
  return (
    Object.entries(errors).find(([code]) => error.message?.includes(code))?.[1] ??
    correcaoVendaError(error)
  );
}

/**
 * Valor (e data) da venda de um card que ganhou SEM negócio: não há `deal_id`
 * para `corrigir_venda_ganha`, então a RPC materializa o negócio, estorna a
 * venda órfã e regrava com o valor. Mesma forma de `useCorrigirVendaHistorica`,
 * para entrar no mesmo formulário do painel.
 */
export function useInformarValorDaVenda(entryId: string | null, organizationId: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (correcao: CorrecaoVendaHistorica) => {
      if (!entryId || !organizationId) throw new Error(errors.entry_not_found);
      const { error } = await supabase.rpc(
        "informar_valor_da_venda_da_entrada" as never,
        {
          p_entry_id: entryId,
          p_value: correcao.valor,
          p_date: correcao.data,
          p_reason: correcao.motivo,
        } as never,
      );
      if (error) throw new Error(informarValorError(error));
    },
    onSuccess: async () => {
      toast.success("Valor da venda registrado: negócio, receita e pedido foram atualizados.");
      await Promise.all(CHAVES_DA_VENDA.map((key) => qc.invalidateQueries({ queryKey: [key] })));
    },
  });
}
