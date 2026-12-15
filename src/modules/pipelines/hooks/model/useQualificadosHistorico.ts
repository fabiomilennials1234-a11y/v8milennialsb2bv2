import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useOrganization } from "@/modules/identity";

/** Recorte do histórico; `tudo` = sem corte. Cortado NO SERVIDOR, no fuso da org. */
export type PeriodoQualificados = "hoje" | "semana" | "mes" | "tudo";

export interface ContagemQualificados {
  hoje: number;
  semana: number;
  mes: number;
  total: number;
}

export interface QualificadoDoHistorico {
  leadId: string;
  nome: string | null;
  empresa: string | null;
  telefone: string | null;
  responsavel: string | null;
  /** Instante (ISO) da qualificação mais recente dentro do período. */
  qualificadoEm: string;
  /** Quantas vezes passou pela etapa dentro do período. */
  vezes: number;
  /** Onde o lead está agora (ex.: "VAREJO - NEGOCIAÇÃO" › "Leads para Atendimento"). */
  atualFunil: string | null;
  atualEtapa: string | null;
}

export interface ListaQualificados {
  itens: QualificadoDoHistorico[];
  /** Total do período, inteiro (não o da página). */
  total: number;
}

interface LinhaContagem {
  hoje: number | string | null;
  semana: number | string | null;
  mes: number | string | null;
  total: number | string | null;
}

interface LinhaLista {
  lead_id: string;
  lead_name: string | null;
  lead_company: string | null;
  lead_phone: string | null;
  responsavel: string | null;
  qualified_at: string;
  vezes: number | string;
  atual_funil: string | null;
  atual_etapa: string | null;
  total: number | string;
}

/** `bigint` chega do PostgREST como número ou texto, conforme o tamanho. */
const n = (v: number | string | null | undefined): number => Number(v ?? 0) || 0;

const REFRESCO_MS = 60_000;

/**
 * Quantos leads passaram pela etapa (hoje / semana / mês / total). Só roda com
 * `ativo` (flag da org ligada E etapa com transição automática): sem isso, o
 * quadro do funil não faz nenhuma chamada a mais.
 */
export function useQualificadosContagem(pipelineId: string, stageId: string | null, ativo: boolean) {
  const { organizationId } = useOrganization();
  return useQuery({
    queryKey: ["pipeline-qualificados", "contagem", organizationId, pipelineId, stageId],
    enabled: ativo && !!organizationId && !!stageId,
    staleTime: 30_000,
    refetchInterval: REFRESCO_MS,
    queryFn: async (): Promise<ContagemQualificados> => {
      const { data, error } = await supabase.rpc(
        "get_qualificados_contagem" as never,
        { p_pipeline_id: pipelineId, p_stage_id: stageId, p_org_id: organizationId } as never,
      );
      if (error) throw error;
      const linha = ((data ?? []) as unknown as LinhaContagem[])[0];
      return { hoje: n(linha?.hoje), semana: n(linha?.semana), mes: n(linha?.mes), total: n(linha?.total) };
    },
  });
}

/** Os leads qualificados no período, mais recente primeiro. `limite` cresce no "Ver mais". */
export function useQualificadosLista(
  pipelineId: string,
  stageId: string | null,
  periodo: PeriodoQualificados,
  limite: number,
  ativo: boolean,
) {
  const { organizationId } = useOrganization();
  return useQuery({
    queryKey: ["pipeline-qualificados", "lista", organizationId, pipelineId, stageId, periodo, limite],
    enabled: ativo && !!organizationId && !!stageId,
    staleTime: 30_000,
    refetchInterval: REFRESCO_MS,
    // Ao pedir "Ver mais" ou trocar o período, a lista anterior segue na tela até a nova chegar.
    placeholderData: (anterior) => anterior,
    queryFn: async (): Promise<ListaQualificados> => {
      const { data, error } = await supabase.rpc(
        "get_qualificados_lista" as never,
        {
          p_pipeline_id: pipelineId,
          p_stage_id: stageId,
          p_org_id: organizationId,
          p_periodo: periodo === "tudo" ? null : periodo,
          p_limit: limite,
          p_offset: 0,
        } as never,
      );
      if (error) throw error;
      const linhas = (data ?? []) as unknown as LinhaLista[];
      return {
        total: n(linhas[0]?.total),
        itens: linhas.map((l) => ({
          leadId: l.lead_id,
          nome: l.lead_name,
          empresa: l.lead_company,
          telefone: l.lead_phone,
          responsavel: l.responsavel,
          qualificadoEm: l.qualified_at,
          vezes: n(l.vezes),
          atualFunil: l.atual_funil,
          atualEtapa: l.atual_etapa,
        })),
      };
    },
  });
}
