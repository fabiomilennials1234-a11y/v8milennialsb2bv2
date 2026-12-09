import { useOrganization } from "@/modules/identity";
import { useFeatureFlag } from "./useFeatureFlag";

/**
 * Flag por org (`organizations.feature_flags`): o quadro do funil destaca as
 * etapas marcadas como automáticas (`pipeline_stages.is_automatic`) com borda
 * azulada e deixa o usuário minimizá-las, para não ocupar a tela. Etapa de
 * atendimento humano segue como está.
 * Primeira org: Emdisa (09/12).
 */
export const FLAG_ETAPAS_AUTOMATICAS_RECOLHIVEIS = "etapas_automaticas_recolhiveis";

export function useEtapasAutomaticasRecolhiveis(): { ativa: boolean } {
  const { organizationId } = useOrganization();
  const { enabled } = useFeatureFlag(FLAG_ETAPAS_AUTOMATICAS_RECOLHIVEIS);
  // Fail-closed: sem org ou ainda carregando, o quadro fica como sempre foi.
  return { ativa: !!organizationId && enabled };
}
