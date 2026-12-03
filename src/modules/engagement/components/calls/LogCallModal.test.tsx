import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { LogCallModal } from "./LogCallModal";

const { fetchCalls, notifyError } = vi.hoisted(() => ({
  fetchCalls: vi.fn<typeof fetch>(),
  notifyError: vi.fn(),
}));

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
  useAuth: () => ({ user: { id: "vendedor-1" } }),
  useOrganization: () => ({ organizationId: "org-1" }),
}));

vi.mock("@/shared/errors", () => ({ notifyError }));

it("registra a ligação do negócio sem telefonia e reaproveita o id se a confirmação falhar", async () => {
  const inserts: Array<Record<string, unknown>> = [];
  fetchCalls.mockImplementation(async (_input, options) => {
    if (options?.method === "POST") {
      inserts.push(JSON.parse(String(options.body)));
      return inserts.length === 1
        ? new Response(JSON.stringify({ code: "500", message: "Resposta perdida" }), { status: 500 })
        : new Response(JSON.stringify({ code: "23505", message: "Já registrado" }), { status: 409 });
    }
    return new Response(JSON.stringify([{ id: inserts[0].id }]));
  });

  const onOpenChange = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <LogCallModal open onOpenChange={onOpenChange} leadId="lead-1" pipelineEntryId="entrada-1" />
    </QueryClientProvider>,
  );

  const registrar = screen.getByRole("button", { name: "Registrar" });
  fireEvent.click(registrar);
  await waitFor(() => expect(notifyError).toHaveBeenCalledOnce());
  await waitFor(() => expect(registrar.hasAttribute("disabled")).toBe(false));
  fireEvent.click(registrar);
  await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));

  expect(inserts).toHaveLength(2);
  expect(inserts[0]).toMatchObject({
    id: expect.any(String),
    organization_id: "org-1",
    user_id: "vendedor-1",
    lead_id: "lead-1",
    pipeline_entry_id: "entrada-1",
    direction: "outbound",
  });
  expect(inserts[1]).toEqual(inserts[0]);
  expect(inserts[0]).not.toHaveProperty("voip_call_id");
});
