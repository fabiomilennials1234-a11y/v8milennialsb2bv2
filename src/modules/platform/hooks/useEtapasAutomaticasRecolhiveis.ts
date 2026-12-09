import { useFeatureFlag } from "./useFeatureFlag";

/**
 * Flag por org (`organizations.feature_flags`): o quadro do funil destaca as
 * etapas marcadas como automáticas (`pipeline_stages.is_automatic`) com borda
 * azulada e deixa o usuário minimizá-las, para não ocupar a tela. Etapa de
 * atendimento humano segue como está.
 * Primeira org: Emdisa (09/12).
 */
export const FLAG_ETAPAS_AUTOMATICAS_RECOLHIVEIS = "etapas_automaticas_recolhiveis";

/** `useFeatureFlag` já é fail-closed: sem org ou carregando, devolve `false`. */
export function useEtapasAutomaticasRecolhiveis(): { ativa: boolean } {
  const { enabled } = useFeatureFlag(FLAG_ETAPAS_AUTOMATICAS_RECOLHIVEIS);
  return { ativa: enabled };
}
