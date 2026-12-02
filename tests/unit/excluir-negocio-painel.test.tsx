/**
 * O painel apaga pela fonte canônica — e não fecha em cima de uma recusa.
 *
 * `excluir-negocio.test.tsx` prova o hook isolado. Este arquivo prova o elo com
 * o painel real: cards de sistema e custom entregam o mesmo `entryId`, e ambos
 * precisam ser removidos de `pipeline_entries`, a fonte única.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { useMetricMeasure } from "@/modules/analytics/hooks/useMetricMeasure";
import type { DealCardData } from "@/modules/leads/components/deal-card/types";
import { NEGOCIO_ESTAGNADO } from "@/modules/leads/components/deal-card/fixtures";

const negocioRef: { value: DealCardData | null } = { value: null };
const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/modules/leads/components/deal-card/useDealCardData", () => ({
  useDealCardData: () => ({ data: negocioRef.value, isLoading: false, organizacaoId: "org-1" }),
}));

interface Escrita {
  tabela: string;
  op: string;
}
const escritas: Escrita[] = [];
/** Quantas linhas o DELETE devolve. `[]` = recusado pela RLS. */
let linhasApagadas: unknown[] = [{ id: "e1" }];
/** O que um SELECT de conferência encontra. */
let linhaAindaLa: unknown = { id: "e1" };

vi.mock("@/integrations/supabase/client", () => {
  function construtor(tabela: string) {
    const estado = { op: "" };
    const resolver = () => {
      escritas.push({ tabela, op: estado.op || "select" });
      if (estado.op === "delete") return { data: linhasApagadas, error: null };
      return { data: linhasApagadas.length ? [] : [], error: null };
    };
    const no: Record<string, unknown> = {
      delete: () => ((estado.op = "delete"), no),
      update: () => ((estado.op = "update"), no),
      insert: () => ((estado.op = "insert"), no),
      select: () => no,
      eq: () => no,
      in: () => no,
      order: () => no,
      limit: () => no,
      is: () => no,
      maybeSingle: () => {
        escritas.push({ tabela, op: "confere" });
        return Promise.resolve({ data: linhaAindaLa, error: null });
      },
      single: () => Promise.resolve({ data: null, error: null }),
      then: (r: (v: unknown) => unknown) => Promise.resolve(resolver()).then(r),
    };
    return no;
  }
  return { supabase: { from: (t: string) => construtor(t), rpc } };
});

vi.mock("@/modules/identity/permissions/hooks/useUserRole", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useFeaturePermission: () => ({ allowed: true, isLoading: false, hasError: false }),
}));
vi.mock("@/modules/identity/org-team/hooks/useOrganization", () => ({
  useOrganization: () => ({ organizationId: "org-1", isReady: true }),
}));
vi.mock("@/shared/hooks/useLogLeadAction", () => ({
  useLogLeadAction: () => vi.fn(),
  logLeadActionDirect: vi.fn(),
}));
vi.mock("@/modules/leads/components/lead-detail/modal/pipes/useCrossPipeMove", () => ({
  useCrossPipeMove: () => ({ move: vi.fn(), pendingStageKey: null, recentlyMovedStageKey: null }),
}));
vi.mock("@/modules/leads/components/lead-card/useLeadCardData", () => ({
  useLeadCardData: () => ({ data: null, isLoading: false, visibility: "not_found" }),
}));
/** A coluna da pessoa monta `useUpdateLead`, que desce até `useAuth`. */
vi.mock("@/modules/leads/hooks/useLeads", () => ({
  useUpdateLead: () => ({ mutateAsync: vi.fn().mockResolvedValue({}), mutate: vi.fn() }),
  useToggleLeadAI: () => ({ mutate: vi.fn() }),
  useDeleteLead: () => ({ mutateAsync: vi.fn().mockResolvedValue({}) }),
}));
vi.mock("@/modules/leads/hooks/useLeadCustomFields", () => ({
  useSaveCustomFieldValue: () => ({ mutateAsync: vi.fn().mockResolvedValue({}) }),
}));
vi.mock("@/shared/hooks/use-viewport", () => ({
  useViewport: () => ({ isMobile: false, isTablet: false, isDesktop: true }),
}));
vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
}));

import { DealPanelProvider } from "@/modules/leads/components/deal-detail/DealPanelProvider";
import { useDealSheet } from "@/modules/leads/components/deal-detail/deal-sheet-context";
import { DealCardPanel } from "@/modules/leads/components/deal-card/DealCardPanel";
import { LeadPanelProvider } from "@/modules/leads/components/lead-detail/hooks/useLeadSheet";

function Abridor() {
  const { openDeal } = useDealSheet();
  return (
    <button type="button" onClick={() => openDeal("e1", "l1")}>
      abrir
    </button>
  );
}

function VendasDoEstudio() {
  const { data } = useMetricMeasure({ measureRef: { kind: "leaf", id: "num_vendas" }, recorte: "total" });
  return <output>Vendas no Estúdio: {data?.value ?? "—"}</output>;
}

function montar(qc = new QueryClient({ defaultOptions: { queries: { retry: false } } }), metricas?: React.ReactNode) {
  return render(
    <QueryClientProvider client={qc}>
      {metricas}
      <LeadPanelProvider>
        <DealPanelProvider>
          <Abridor />
          <DealCardPanel />
        </DealPanelProvider>
      </LeadPanelProvider>
    </QueryClientProvider>,
  );
}

async function abrirEConfirmarExclusao() {
  const usuario = userEvent.setup();
  fireEvent.click(screen.getByText("abrir"));
  await usuario.click(await screen.findByTestId("deal-card-kebab"));
  await usuario.click(await screen.findByTestId("deal-card-excluir"));
  await usuario.click(await screen.findByTestId("deal-card-excluir-confirmar"));
}

const apagou = () => escritas.filter((e) => e.op === "delete");

beforeEach(() => {
  rpc.mockReset().mockResolvedValue({ data: { outcome: "won" }, error: null });
  escritas.length = 0;
  linhasApagadas = [{ id: "e1" }];
  linhaAindaLa = { id: "e1" };
  negocioRef.value = null;
});

describe("O desfecho atualiza as métricas da organização", () => {
  it("atualiza a contagem de um painel aberto após o clique em Ganhou", async () => {
    negocioRef.value = { ...NEGOCIO_ESTAGNADO, funilEhSystem: true };
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    const other = ["metric-measure", "org-2", { kind: "leaf", id: "num_vendas" }];
    let vendas = 0;
    rpc.mockImplementation(async (nome: string) => {
      if (nome === "fn_metric_measure") return { data: { value: vendas }, error: null };
      if (nome === "definir_desfecho_da_entrada") {
        vendas = 1;
        return { data: { outcome: "won" }, error: null };
      }
      return { data: null, error: null };
    });
    qc.setQueryData(other, { value: 4 });
    montar(qc, <VendasDoEstudio />);
    await screen.findByText("Vendas no Estúdio: 0");
    fireEvent.click(screen.getByText("abrir"));
    fireEvent.click(await screen.findByRole("button", { name: "Ganhou" }));
    await screen.findByText("Vendas no Estúdio: 1");
    expect(rpc).toHaveBeenCalledWith("definir_desfecho_da_entrada", expect.objectContaining({ p_entry_id: "e1", p_outcome: "won" }));
    expect(qc.getQueryState(other)?.isInvalidated).toBe(false);
  });

  it("uma recusa ao salvar não muda as métricas", async () => {
    negocioRef.value = { ...NEGOCIO_ESTAGNADO, funilEhSystem: true };
    rpc.mockResolvedValue({ data: null, error: { message: "access_denied" } });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const metric = ["metric-measure", "org-1", "num_vendas"];
    qc.setQueryData(metric, { value: 0 });
    montar(qc);
    fireEvent.click(screen.getByText("abrir"));
    fireEvent.click(await screen.findByRole("button", { name: "Ganhou" }));
    await waitFor(() => expect(rpc).toHaveBeenCalled());
    expect(qc.getQueryState(metric)?.isInvalidated).toBe(false);
  });
});

describe("O painel apaga qualquer funil pela fonte canônica", () => {
  it("funil de sistema fora do trio de slugs vai para pipeline_entries", async () => {
    negocioRef.value = {
      ...NEGOCIO_ESTAGNADO,
      funilEhSystem: true,
      funil: "Carteira",
    };
    montar();

    await abrirEConfirmarExclusao();

    await waitFor(() => expect(apagou()).toHaveLength(1));
    expect(apagou()[0].tabela).toBe("pipeline_entries");
  });

  it("funil custom também vai para pipeline_entries", async () => {
    negocioRef.value = {
      ...NEGOCIO_ESTAGNADO,
      funilEhSystem: false,
      funil: "Reativação",
    };
    montar();

    await abrirEConfirmarExclusao();

    await waitFor(() => expect(apagou()).toHaveLength(1));
    expect(apagou()[0].tabela).toBe("pipeline_entries");
  });

  it("funil de sistema COM view de compat continua em pipeline_entries", async () => {
    negocioRef.value = {
      ...NEGOCIO_ESTAGNADO,
      funilEhSystem: true,
    };
    montar();

    await abrirEConfirmarExclusao();

    await waitFor(() => expect(apagou()).toHaveLength(1));
    expect(apagou()[0].tabela).toBe("pipeline_entries");
  });
});

describe("A caixa de confirmação não fecha em cima de uma recusa", () => {
  it("DELETE recusado (0 linhas, linha ainda lá) mantém a confirmação na tela", async () => {
    negocioRef.value = { ...NEGOCIO_ESTAGNADO, funilEhSystem: false };
    linhasApagadas = []; // a RLS recusou, sem erro
    linhaAindaLa = { id: "e1" }; // e a linha continua no banco
    montar();

    await abrirEConfirmarExclusao();

    // Fechar aqui reproduziria o sintoma que este diff veio matar: "confirmei,
    // a caixa sumiu, e o negócio continua na tela".
    await waitFor(() => expect(apagou()).toHaveLength(1));
    expect(screen.queryByTestId("deal-card-excluir-dialogo")).toBeTruthy();
  });

  it("card que já não existe fecha tudo em vez de prender o usuário", async () => {
    negocioRef.value = { ...NEGOCIO_ESTAGNADO, funilEhSystem: false };
    linhasApagadas = []; // 0 linhas...
    linhaAindaLa = null; // ...porque alguém já apagou noutra aba
    montar();

    await abrirEConfirmarExclusao();

    await waitFor(() =>
      expect(screen.queryByTestId("deal-card-excluir-dialogo")).toBeNull(),
    );
    expect(screen.queryByTestId("deal-card-kebab")).toBeNull();
  });
});
