/**
 * Conversa apagada que voltou porque o cliente escreveu de novo.
 *
 * O banco reabre a conversa (`trg_unarchive_on_inbound`) e guarda em
 * `historico_apagado_ate` a data da exclusão. O que é anterior a ela foi apagado
 * por um admin e só espera a purga de 30 dias: não pode voltar para a tela.
 * Enquanto ela segue apagada, a data é `deleted_at` (ficha do lead e link direto
 * abrem a thread sem passar pela lista).
 */
import { supabase } from "@/integrations/supabase/client";

/** Data da exclusão mais recente entre as caixas do chip, ou `null`. */
export async function buscarHistoricoApagadoAte(
  organizationId: string,
  instanceIds: readonly string[],
  normalizedPhone: string,
): Promise<string | null> {
  const { data, error } = await supabase
    .from("whatsapp_conversations")
    .select("historico_apagado_ate, deleted_at")
    .eq("organization_id", organizationId)
    .in("instance_id", [...instanceIds])
    .eq("normalized_phone", normalizedPhone)
    .or("historico_apagado_ate.not.is.null,deleted_at.not.is.null");
  // Falha sobe: abrir a thread sem a data mostraria o que o admin apagou.
  if (error) throw error;
  const datas = (data ?? [])
    .flatMap((c) => [c.historico_apagado_ate, c.deleted_at])
    .filter((d): d is string => d !== null);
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
