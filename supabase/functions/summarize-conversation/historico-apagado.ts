/**
 * Mensagem de conversa que o admin apagou não entra no resumo da IA: ela só
 * espera a purga, e o resumo ficaria visível no card do lead.
 */
export interface CorteDeHistorico {
  instance_id: string;
  normalized_phone: string;
  apagado_ate: string;
}

interface MensagemDeWhatsApp {
  instance_id: string | null;
  normalized_phone: string | null;
  timestamp: string;
}

/** Mensagem sem caixa (histórico antigo) obedece a qualquer corte do telefone. */
export function semMensagensApagadas<T extends MensagemDeWhatsApp>(
  mensagens: T[],
  cortes: CorteDeHistorico[],
): T[] {
  return mensagens.filter((m) =>
    !cortes.some((c) =>
      c.normalized_phone === m.normalized_phone &&
      (m.instance_id === null || c.instance_id === m.instance_id) &&
      Date.parse(m.timestamp) <= Date.parse(c.apagado_ate)
    )
  );
}

/** `conversation_messages` não diz a caixa nem o telefone: vale o corte mais novo do lead. */
export function depoisDoUltimoCorte<T extends { created_at: string }>(
  mensagens: T[],
  cortes: CorteDeHistorico[],
): T[] {
  return mensagens.filter((m) => cortes.every((c) => Date.parse(m.created_at) > Date.parse(c.apagado_ate)));
}
