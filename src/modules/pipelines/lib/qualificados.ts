/**
 * Regras puras do histórico de qualificados da coluna do funil. Sem React: o
 * componente só desenha o que estas funções decidem.
 */

const FUSO_PADRAO = "America/Sao_Paulo";

/** `YYYY-MM-DD` de um instante no fuso dado (en-CA formata em ISO). */
function diaNoFuso(instante: Date, fuso: string): string {
  try {
    return instante.toLocaleDateString("en-CA", { timeZone: fuso });
  } catch {
    return instante.toLocaleDateString("en-CA", { timeZone: FUSO_PADRAO });
  }
}

function horaNoFuso(instante: Date, fuso: string): string {
  const opcoes = { hour: "2-digit", minute: "2-digit", hourCycle: "h23" } as const;
  try {
    return instante.toLocaleTimeString("pt-BR", { ...opcoes, timeZone: fuso });
  } catch {
    return instante.toLocaleTimeString("pt-BR", { ...opcoes, timeZone: FUSO_PADRAO });
  }
}

/** Dia anterior de um `YYYY-MM-DD`, sem depender do fuso do navegador. */
function diaAnterior(dia: string): string {
  const [a, m, d] = dia.split("-").map(Number);
  const anterior = new Date(Date.UTC(a, m - 1, d - 1));
  return anterior.toISOString().slice(0, 10);
}

/**
 * "hoje 14:32" · "ontem 09:10" · "12/12 16:05" — no fuso da org, não no do
 * navegador de quem olha (o dia da qualificação é o da operação).
 */
export function rotuloDaQualificacao(iso: string, agora: Date, fuso: string | null | undefined): string {
  const tz = fuso || FUSO_PADRAO;
  const quando = new Date(iso);
  if (Number.isNaN(quando.getTime())) return "";
  const dia = diaNoFuso(quando, tz);
  const hoje = diaNoFuso(agora, tz);
  const hora = horaNoFuso(quando, tz);
  if (dia === hoje) return `hoje ${hora}`;
  if (dia === diaAnterior(hoje)) return `ontem ${hora}`;
  const [, mes, diaDoMes] = dia.split("-");
  return `${diaDoMes}/${mes} ${hora}`;
}

/** "VAREJO - NEGOCIAÇÃO › Leads para Atendimento"; vazio se o lead não tem card em funil nenhum. */
export function ondeEstaAgora(funil: string | null, etapa: string | null): string | null {
  if (!funil && !etapa) return null;
  return [funil, etapa].filter(Boolean).join(" › ");
}

/** Só a etapa que move o card para outro funil guarda histórico de qualificados. */
export function etapaGuardaQualificados(stage: { target_pipeline_id?: string | null }): boolean {
  return !!stage.target_pipeline_id;
}

export const OPCOES_PERIODO_QUALIFICADOS = [
  { value: "hoje", label: "Hoje" },
  { value: "semana", label: "Semana" },
  { value: "mes", label: "Mês" },
  { value: "tudo", label: "Tudo" },
] as const;

/** Quantos qualificados a lista carrega por vez. */
export const PASSO_DA_LISTA = 20;
