import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { BulkActionBar, LIMITE_EXCLUIR_SEM_DIGITAR } from "./BulkActionBar";
import { MockPipeOpsProvider } from "../../pipe-ops/testing";
import { FakeLossReasonGateProvider, makeFakeLossReasonGate } from "../../loss-reason-gate/testing";

const rpc = vi.fn();
vi.mock("@/integrations/supabase/entry-metadata", () => ({ patchEntryMetadata: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: (...a: unknown[]) => rpc(...a), from: () => ({}) },
}));
vi.mock("@/modules/identity", () => ({
  useTeamMembers: () => ({ data: [] }),
  useOrganization: () => ({ organizationId: "org-1", isReady: true }),
  useCanDo: () => ({ allowed: true, isLoading: false }),
  useOrganizationSettings: () => ({ settings: { default_pipeline_id: null } }),
}));
vi.mock("@/modules/leads/hooks/useTags", () => ({ useTags: () => ({ data: [] }) }));
vi.mock("./QuickBlastDialog", () => ({ QuickBlastDialog: () => null }));
vi.mock("framer-motion", () => ({
  motion: new Proxy({}, { get: () => (p: Record<string, unknown>) => {
    const { children, className } = p as { children?: React.ReactNode; className?: string };
    return <div className={className}>{children}</div>;
  } }),
  AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

/** Os ids que a ação recebeu na RPC de exclusão. */
const idsExcluidos = () => (rpc.mock.calls.find(([nome]) => nome === "bulk_delete_leads")?.[1] as { p_lead_ids: string[] } | undefined)?.p_lead_ids;

function renderBar(props: { selecionados: string[]; naPagina: string[]; todaASelecao?: boolean }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MockPipeOpsProvider port={{ useFunnels: (() => ({ data: [], isLoading: false })) as never, useFunnelStages: (() => ({ data: [], isLoading: false })) as never }}>
        <FakeLossReasonGateProvider gate={makeFakeLossReasonGate()}>
          <BulkActionBar
            selectedIds={new Set(props.selecionados)}
            onClear={() => {}}
            leadIds={props.naPagina}
            agirSobreTodaASelecao={props.todaASelecao}
          />
        </FakeLossReasonGateProvider>
      </MockPipeOpsProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  rpc.mockReset();
  rpc.mockResolvedValue({ data: null, error: null });
});

describe("BulkActionBar — seleção que atravessa páginas", () => {
  it("padrão: age só nos selecionados que estão na página (contrato do funil)", async () => {
    renderBar({ selecionados: ["a", "b", "c"], naPagina: ["a"] });
    fireEvent.click(screen.getByRole("button", { name: /^excluir$/i }));
    fireEvent.click(await screen.findByRole("button", { name: /excluir 3 leads/i }));
    await waitFor(() => expect(idsExcluidos()).toBeDefined());
    expect(idsExcluidos()).toEqual(["a"]);
  });

  it("com agirSobreTodaASelecao: age em TODOS os marcados, inclusive os de outras páginas", async () => {
    renderBar({ selecionados: ["a", "b", "c"], naPagina: ["a"], todaASelecao: true });
    fireEvent.click(screen.getByRole("button", { name: /^excluir$/i }));
    fireEvent.click(await screen.findByRole("button", { name: /excluir 3 leads/i }));
    await waitFor(() => expect(idsExcluidos()).toBeDefined());
    expect(idsExcluidos()).toEqual(["a", "b", "c"]);
  });
});

describe("BulkActionBar — excluir seleção grande", () => {
  const muitos = Array.from({ length: LIMITE_EXCLUIR_SEM_DIGITAR + 1 }, (_, i) => `l-${i}`);

  it("acima do limite, o botão só libera depois de digitar EXCLUIR", async () => {
    renderBar({ selecionados: muitos, naPagina: muitos.slice(0, 50), todaASelecao: true });
    fireEvent.click(screen.getByRole("button", { name: /^excluir$/i }));
    const confirmar = await screen.findByRole("button", { name: new RegExp(`excluir ${muitos.length} leads`, "i") });
    expect(confirmar).toBeDisabled();

    fireEvent.change(screen.getByLabelText(/digite excluir/i), { target: { value: "excluir" } });
    expect(confirmar).toBeEnabled();
    fireEvent.click(confirmar);
    await waitFor(() => expect(idsExcluidos()).toHaveLength(muitos.length));
  });

  it("palavra errada mantém travado", async () => {
    renderBar({ selecionados: muitos, naPagina: muitos.slice(0, 50), todaASelecao: true });
    fireEvent.click(screen.getByRole("button", { name: /^excluir$/i }));
    const confirmar = await screen.findByRole("button", { name: new RegExp(`excluir ${muitos.length} leads`, "i") });
    fireEvent.change(screen.getByLabelText(/digite excluir/i), { target: { value: "apagar" } });
    expect(confirmar).toBeDisabled();
  });

  it("no limite ou abaixo, segue com um clique (sem campo de confirmação)", async () => {
    const poucos = muitos.slice(0, LIMITE_EXCLUIR_SEM_DIGITAR);
    renderBar({ selecionados: poucos, naPagina: poucos, todaASelecao: true });
    fireEvent.click(screen.getByRole("button", { name: /^excluir$/i }));
    await screen.findByRole("button", { name: new RegExp(`excluir ${poucos.length} leads`, "i") });
    expect(screen.queryByLabelText(/digite excluir/i)).toBeNull();
  });
});
