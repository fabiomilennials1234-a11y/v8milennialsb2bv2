import type { ReactNode } from "react";
import { VendedorFiltroContext } from "@/modules/analytics/hooks/useVendedorFiltro";

export function VendedorFiltroProvider({ vendedorId, children }: { vendedorId: string | null; children: ReactNode }) {
  return <VendedorFiltroContext.Provider value={vendedorId}>{children}</VendedorFiltroContext.Provider>;
}
