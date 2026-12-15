import type { ReactNode } from "react";
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ENGINE_BY_ID } from "@/modules/analytics/lib/metrics-studio-engine-map";
import { VendedorFiltroProvider } from "@/modules/analytics/components/metrics-studio/VendedorFiltroProvider";

const useMetricMeasure = vi.hoisted(() => vi.fn());
vi.mock("./useMetricMeasure", () => ({ useMetricMeasure }));
vi.mock("@/modules/identity", () => ({ useOrganization: () => ({ timezone: "America/Sao_Paulo" }) }));
vi.mock("./useStudioClock", () => ({ useStudioClock: () => new Date("2026-12-15T15:00:00Z") }));

import { useMetricWindowData } from "./useMetricWindowData";

const medida = { data: null, isLoading: false, isError: false, refetch: vi.fn() };
const comVendedor = (vendedorId: string | null) =>
  ({ children }: { children: ReactNode }) => <VendedorFiltroProvider vendedorId={vendedorId}>{children}</VendedorFiltroProvider>;

const filtrosEnviados = () => useMetricMeasure.mock.calls.map(([args]) => args.filters);

describe("useMetricWindowData com vendedor escolhido", () => {
  beforeEach(() => {
    useMetricMeasure.mockReset();
    useMetricMeasure.mockReturnValue(medida);
  });

  it("manda o mesmo member_id na consulta principal e no comparativo", () => {
    renderHook(() => useMetricWindowData(ENGINE_BY_ID.get("receita")!, "total", "month"), { wrapper: comVendedor("membro-1") });
    // Principal e comparativo: a setinha compara o vendedor com ele mesmo.
    expect(filtrosEnviados()).toEqual([{ member_id: "membro-1" }, { member_id: "membro-1" }]);
  });

  it("sem vendedor não manda member_id", () => {
    renderHook(() => useMetricWindowData(ENGINE_BY_ID.get("receita")!, "total", "month"), { wrapper: comVendedor(null) });
    expect(filtrosEnviados().every((f) => f === undefined)).toBe(true);
  });

  it("medida que o motor não recorta por vendedor segue sem member_id", () => {
    renderHook(() => useMetricWindowData(ENGINE_BY_ID.get("leads_sem_responsavel")!, "total", "month"), { wrapper: comVendedor("membro-1") });
    expect(filtrosEnviados().every((f) => f === undefined)).toBe(true);
  });
});
