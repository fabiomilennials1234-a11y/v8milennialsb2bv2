/**
 * O que um admin apagou não volta para a tela enquanto espera a purga.
 *
 * A data de corte vem de `cortes_de_historico`, que cobre a conversa ainda
 * apagada, a que voltou porque o cliente escreveu de novo e a de caixa excluída
 * e recriada com o mesmo número.
 */
import { supabase } from "@/integrations/supabase/client";

/** Data da exclusão mais recente entre as caixas do chip, ou `null`. */
export async function buscarHistoricoApagadoAte(
  organizationId: string,
  instanceIds: readonly string[],
  normalizedPhone: string,
): Promise<string | null> {
  const { data, error } = await supabase.rpc("cortes_de_historico", {
    p_org: organizationId,
    p_phones: [normalizedPhone],
  });
  // Falha sobe: abrir a thread sem a data mostraria o que o admin apagou.
  if (error) throw error;
  const datas = (data ?? [])
    .filter((c) => instanceIds.includes(c.instance_id))
    .map((c) => c.apagado_ate);
  return datas.sort((a, b) => Date.parse(b) - Date.parse(a))[0] ?? null;
}

export function semHistoricoApagado<T extends { timestamp: string }>(
  mensagens: T[],
  apagadoAte: string | null,
): T[] {
  if (!apagadoAte) return mensagens;
  const corte = Date.parse(apagadoAte);
  return mensagens.filter((m) => Date.parse(m.timestamp) > corte);
}
