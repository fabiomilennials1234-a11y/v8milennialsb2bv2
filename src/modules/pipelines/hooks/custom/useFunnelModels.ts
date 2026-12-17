import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

/** Variação de um modelo: um subconjunto dos funis do modelo. */
export interface FunnelModelVariant {
  key: string;
  label: string;
  description: string | null;
  position: number;
  pipeline_keys: string[];
}

export interface FunnelModelPipeline {
  key: string;
  name: string;
  position: number;
  stages: Array<{ name: string }>;
}

export interface FunnelModel {
  key: string;
  label: string;
  description: string | null;
  color: string;
  position: number;
  pipelines: FunnelModelPipeline[];
  variants: FunnelModelVariant[];
}

export interface ApplyFunnelModelResult {
  created: Array<{ id: string; key: string; name: string; slug: string }>;
  skipped: Array<{ key: string; name: string; reason: string }>;
}

export const FUNNEL_MODELS_KEY = ["funnel-models"] as const;

type ModelRow = Omit<FunnelModel, "pipelines" | "variants"> & {
  pipelines: FunnelModelPipeline[];
  variants: FunnelModelVariant[];
};

/** Modelos de funil aplicáveis por master. A RLS devolve vazio para não-master. */
export function useFunnelModels(enabled: boolean) {
  return useQuery({
    queryKey: FUNNEL_MODELS_KEY,
    enabled,
    staleTime: 5 * 60_000,
    queryFn: async (): Promise<FunnelModel[]> => {
      // Tabelas novas ainda fora dos tipos gerados.
      const { data, error } = await supabase
        .from("funnel_models" as never)
        .select(
          "key,label,description,color,position,"
            + "pipelines:funnel_model_pipelines(key,name,position,stages),"
            + "variants:funnel_model_variants(key,label,description,position,pipeline_keys)",
        )
        .eq("is_active" as never, true as never)
        .order("position" as never);
      if (error) throw error;

      return ((data ?? []) as unknown as ModelRow[]).map((model) => ({
        ...model,
        pipelines: [...model.pipelines].sort((a, b) => a.position - b.position),
        variants: [...model.variants].sort((a, b) => a.position - b.position),
      }));
    },
  });
}

/** Cria na org os funis e etapas da variação escolhida (RPC master-only, idempotente). */
export function useApplyFunnelModel() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (input: {
      organizationId: string;
      modelKey: string;
      variantKey: string;
    }): Promise<ApplyFunnelModelResult> => {
      const { data, error } = await supabase.rpc("master_aplicar_modelo_de_funil" as never, {
        p_organization_id: input.organizationId,
        p_model_key: input.modelKey,
        p_variant_key: input.variantKey,
      } as never);
      if (error) throw error;
      return data as unknown as ApplyFunnelModelResult;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["custom_pipelines"] });
      queryClient.invalidateQueries({ queryKey: ["pipelines"] });
    },
  });
}
