import { useFeatureFlag } from "./useFeatureFlag";

/**
 * Flag por org (`organizations.feature_flags`): a coluna de uma etapa com
 * transição automática (ex.: ✅ Qualificado → funil de negociação) mostra quantos
 * leads passaram por ela hoje / na semana / no mês, e a lista deles, mesmo depois
 * que o card foi para o outro funil. Primeira org: Café Jurerê (15/12).
 */
export const FLAG_FUNIL_QUALIFICADOS_HISTORICO = "funil_qualificados_historico";

/** `useFeatureFlag` já é fail-closed: sem org ou carregando, devolve `false`. */
export function useQualificadosHistorico(): { ativa: boolean } {
  const { enabled } = useFeatureFlag(FLAG_FUNIL_QUALIFICADOS_HISTORICO);
  return { ativa: enabled };
}
