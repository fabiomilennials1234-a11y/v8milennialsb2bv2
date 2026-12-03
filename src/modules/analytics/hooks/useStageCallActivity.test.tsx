import { type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { studioInterval } from "@/modules/analytics/lib/metrics-studio-interval";
import { useStageCallActivity } from "./useStageCallActivity";

const fetchCalls = vi.hoisted(() => vi.fn<typeof fetch>());

vi.mock("@/integrations/supabase/client", async () => {
  const { createClient } = await import("@supabase/supabase-js");
  return {
    supabase: createClient("https://example.test", "test-key", {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: fetchCalls },
    }),
  };
});

vi.mock("@/modules/identity", () => ({
  useIdentity: () => ({ userId: "viewer" }),
  useOrganization: () => ({ organizationId: "org-1", timezone: "America/Sao_Paulo", isReady: true }),
}));

it("filtra ligações manuais de saída na etapa e soma todas as páginas por dia e vendedor", async () => {
  const firstPage = Array.from({ length: 500 }, (_, index) => ({
    id: String(index + 1),
    user_id: "vendedora-a",
    started_at: "2024-12-04T02:59:59Z",
  }));
  fetchCalls
    .mockResolvedValueOnce(new Response(JSON.stringify(firstPage)))
    .mockResolvedValueOnce(new Response(JSON.stringify([
      { ...firstPage[0], id: "501", started_at: "2024-12-04T03:00:00Z" },
      { ...firstPage[0], id: "502", user_id: "vendedora-b" },
    ])));
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  const range = studioInterval("custom", new Date("2024-12-04T18:00Z"), "America/Sao_Paulo", {
    from: "2024-12-03",
    to: "2024-12-04",
  });
  const { result } = renderHook(() => useStageCallActivity("remarcar", "aguardando-contato", range), { wrapper });

  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(result.current.data).toEqual([
    { day: "2024-12-03", actor: "vendedora-a", count: 500 },
    { day: "2024-12-04", actor: "vendedora-a", count: 1 },
    { day: "2024-12-03", actor: "vendedora-b", count: 1 },
  ]);
  const first = new URL(String(fetchCalls.mock.calls[0][0]));
  expect(first.pathname).toBe("/rest/v1/call_logs");
  expect(first.searchParams.get("organization_id")).toBe("eq.org-1");
  expect(first.searchParams.get("pipeline_id")).toBe("eq.remarcar");
  expect(first.searchParams.get("stage_id")).toBe("eq.aguardando-contato");
  expect(first.searchParams.get("direction")).toBe("eq.outbound");
  expect(first.searchParams.get("voip_call_id")).toBe("is.null");
  expect(first.searchParams.get("voip_provider")).toBe("is.null");
  expect(first.searchParams.get("user_id")).toBe("not.is.null");
  expect(first.searchParams.getAll("started_at")).toEqual([
    "gte.2024-12-03T03:00:00.000Z", "lt.2024-12-05T03:00:00.000Z",
  ]);
  expect(new URL(String(fetchCalls.mock.calls[1][0])).searchParams.get("id")).toBe("gt.500");
});
