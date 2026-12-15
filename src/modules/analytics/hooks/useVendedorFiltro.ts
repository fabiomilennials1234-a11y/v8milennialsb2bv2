import { createContext, useContext } from "react";

/**
 * Vendedor escolhido na barra do Estúdio (`team_members.id`), ou `null` para a
 * organização inteira.
 *
 * É estado de VISUALIZAÇÃO de quem está olhando — nunca entra no layout do
 * painel, que é compartilhado pela organização. Por contexto, e não por prop,
 * porque as janelas ficam quatro níveis abaixo da barra e `memo(MetricWindow)`
 * só deve re-renderizar quando o vendedor de fato muda.
 *
 * O Provider mora em `VendedorFiltroProvider.tsx`: um módulo que exporta
 * componente E hook quebra o Fast Refresh.
 */
export const VendedorFiltroContext = createContext<string | null>(null);

export function useVendedorFiltro(): string | null {
  return useContext(VendedorFiltroContext);
}
