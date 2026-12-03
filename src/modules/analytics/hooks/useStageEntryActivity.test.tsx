import { type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { studioInterval } from "@/modules/analytics/lib/metrics-studio-interval";
import { useStageEntryActivity } from "./useStageEntryActivity";

const fetchEvents = vi.hoisted(() => vi.fn<typeof fetch>());

vi.mock("@/integrations/supabase/client", async () => {
  const { createClient } = await import("@supabase/supabase-js");
  return {
    supabase: createClient("https://example.test", "test-key", {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: fetchEvents },
    }),
  };
});

vi.mock("@/modules/identity", () => ({
  useIdentity: () => ({ userId: "viewer" }),
  useOrganization: () => ({ organizationId: "org-1", timezone: "America/Sao_Paulo", isReady: true }),
}));

it("filtra entradas reais na etapa de destino e soma todas as páginas por dia e autor", async () => {
  const firstPage = Array.from({ length: 500 }, (_, index) => ({
    id: String(index + 1),
    actor: "vendedora-a",
    actor_name: "Ana",
    occurred_at: "2024-12-04T02:59:59Z",
  }));
  fetchEvents
    .mockResolvedValueOnce(new Response(JSON.stringify(firstPage)))
    .mockResolvedValueOnce(new Response(JSON.stringify([
      { ...firstPage[0], id: "501", occurred_at: "2024-12-04T03:00:00Z" },
      { ...firstPage[0], id: "502", actor: "vendedora-b", actor_name: "Bia" },
    ])));
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  const range = studioInterval("custom", new Date("2024-12-04T18:00Z"), "America/Sao_Paulo", {
    from: "2024-12-03",
    to: "2024-12-04",
  });
  const { result } = renderHook(() => useStageEntryActivity("remarcar", "ligacao-feita", range), { wrapper });

  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(result.current.data).toEqual([
    { day: "2024-12-03", actor: "vendedora-a", name: "Ana", count: 500 },
    { day: "2024-12-04", actor: "vendedora-a", name: "Ana", count: 1 },
    { day: "2024-12-03", actor: "vendedora-b", name: "Bia", count: 1 },
  ]);
  const first = new URL(String(fetchEvents.mock.calls[0][0]));
  expect(first.pathname).toBe("/rest/v1/pipeline_stage_events");
  expect(first.searchParams.get("select")).toContain("pipelines!pipeline_stage_events_pipeline_id_fkey!inner");
  expect(first.searchParams.get("organization_id")).toBe("eq.org-1");
  expect(first.searchParams.get("pipeline_id")).toBe("eq.remarcar");
  expect(first.searchParams.get("to_stage_key")).toBe("eq.ligacao-feita");
  expect(first.searchParams.get("from_stage_key")).toBe("not.is.null");
  expect(first.searchParams.get("source")).toBe("eq.trigger");
  expect(first.searchParams.get("actor")).toBe("not.is.null");
  expect(first.searchParams.getAll("occurred_at")).toEqual([
    "gte.2024-12-03T03:00:00.000Z", "lt.2024-12-05T03:00:00.000Z",
  ]);
  expect(new URL(String(fetchEvents.mock.calls[1][0])).searchParams.get("id")).toBe("gt.500");
});
