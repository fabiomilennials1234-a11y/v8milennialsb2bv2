/**
 * Filtro de VENDEDOR do Estúdio de Métricas.
 *
 * O motor (`fn_metric_measure`) já aceita `member_id` em `p_filters`, mas cada
 * medida o lê de uma coluna diferente — e é isso que dá o sentido de "do
 * vendedor X" em cada card:
 *
 *   - faturamento, vendas, perdas, valor perdido, LTV → quem FECHOU (closer)
 *   - reuniões marcadas / comparecidas / sem registro → o SDR da reunião
 *   - leads que entraram, avaliados, qualidade        → o responsável do lead
 *   - tempo de resposta, sem resposta, disparos       → o responsável do lead
 *   - negócios abertos / na etapa, tempo na etapa,
 *     valor em aberto, curva ABC, conversão de etapas → o dono do negócio
 *   - clientes sem atuação                            → o closer da carteira
 *
 * Uma medida que NÃO lê `member_id` mostraria o número da organização inteira
 * sem dizer nada — mentira por omissão. A lista abaixo é o contrato dessa
 * honestidade: a tela avisa "organização inteira" nesses cards em vez de
 * fingir que filtrou.
 *
 * Razão e árvore herdam a restrição: se UM dos operandos não filtra, a conta
 * misturaria vendedor com organização (ex.: vendas do João ÷ negócios abertos
 * de todos) — número plausível e errado. Então a métrica toda fica sem filtro.
 */

import { medidasDe, type EngineMetric } from "./metrics-studio-engine-map";
import type { MetricFilters } from "./metric-vocabulary";

/**
 * Medidas que NÃO recortam por vendedor.
 *
 * `leads_sem_responsavel` é por definição: "sem responsável" por vendedor é
 * contradição. `leads_criados` é provisória (ver abaixo). As demais passaram a ler o filtro em
 * `20280219000500_metricas_de_estado_e_conversa_filtram_por_vendedor` — o front
 * que depende disso SÓ pode subir depois da migration aplicada, senão o card
 * volta a mostrar a organização inteira sem aviso nenhum.
 */
export const MEDIDAS_SEM_FILTRO_DE_VENDEDOR: ReadonlySet<string> = new Set([
  "leads_sem_responsavel",
  // PROVISÓRIO. O filtro de `leads_criados` ainda compara com
  // `leads.responsible_user_id` (6,8% dos leads em prod): mostraria 7% da
  // operação com cara de 100%. A correção é a migration
  // 20280219001000_leads_criados_filtro_de_vendedor_canonico, que depende da
  // #2632 (20280219000000) e ainda não está em prod. Quando as duas estiverem
  // aplicadas, REMOVA esta linha — e com ela "taxa de conversão por lead" e
  // "negócios por lead" voltam a filtrar.
  "leads_criados",
]);

/** `true` quando TODAS as medidas por trás da métrica respeitam o vendedor. */
export function respeitaFiltroDeVendedor(metric: EngineMetric): boolean {
  const medidas = medidasDe(metric);
  // Personalizada: os operandos vivem na árvore do banco e o front não os vê.
  // Sem prova de que filtram, a resposta honesta é "não".
  if (medidas.length === 0) return false;
  return medidas.every((id) => !MEDIDAS_SEM_FILTRO_DE_VENDEDOR.has(id));
}

/**
 * Filtros a enviar ao motor. Devolve a MESMA referência quando nada muda, para
 * não invalidar a query key à toa.
 */
export function filtrosComVendedor(metric: EngineMetric, vendedorId: string | null): MetricFilters | undefined {
  if (!vendedorId || !respeitaFiltroDeVendedor(metric)) return metric.filtrosFixos;
  return { ...metric.filtrosFixos, member_id: vendedorId };
}
