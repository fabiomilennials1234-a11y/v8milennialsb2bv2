import { type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { useStageCallEntries } from "./useStageCallEntries";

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
  useOrganization: () => ({ organizationId: "org-1" }),
}));

function wrapper() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}

beforeEach(() => fetchCalls.mockReset());

it("não busca enquanto desabilitado", () => {
  renderHook(() => useStageCallEntries(["a"], false), { wrapper: wrapper() });
  expect(fetchCalls).not.toHaveBeenCalled();
});

it("busca por org e ids, ordena por nome e tolera lead sem nome", async () => {
  fetchCalls.mockResolvedValueOnce(new Response(JSON.stringify([
    { id: "b", lead: { name: "Zeta", company: null } },
    { id: "a", lead: { name: "Alfa", company: "Alfa SA" } },
    { id: "c", lead: null },
  ])));
  const { result } = renderHook(() => useStageCallEntries(["b", "a", "c"], true), { wrapper: wrapper() });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));

  expect(result.current.data).toEqual([
    { id: "a", name: "Alfa", company: "Alfa SA" },
    { id: "c", name: "Sem nome", company: null },
    { id: "b", name: "Zeta", company: null },
  ]);
  const url = new URL(String(fetchCalls.mock.calls[0][0]));
  expect(url.pathname).toBe("/rest/v1/pipeline_entries");
  expect(url.searchParams.get("organization_id")).toBe("eq.org-1");
  expect(url.searchParams.get("id")).toBe("in.(a,b,c)");
});

it("quebra em blocos de 100 ids", async () => {
  const ids = Array.from({ length: 150 }, (_, i) => `id-${String(i).padStart(3, "0")}`);
  fetchCalls.mockImplementation(async () => new Response("[]"));
  const { result } = renderHook(() => useStageCallEntries(ids, true), { wrapper: wrapper() });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(fetchCalls).toHaveBeenCalledTimes(2);
  expect(new URL(String(fetchCalls.mock.calls[1][0])).searchParams.get("id")?.split(",")).toHaveLength(50);
});
