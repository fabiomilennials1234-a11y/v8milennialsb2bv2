import { type ComponentProps, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  entries: { data: undefined as unknown, isLoading: false, isError: false },
  lastArgs: null as null | [readonly string[], boolean],
  completions: [] as unknown[],
}));

vi.mock("@/modules/analytics/hooks/useStageCallEntries", () => ({
  useStageCallEntries: (ids: readonly string[], enabled: boolean) => {
    m.lastArgs = [ids, enabled];
    return m.entries;
  },
}));
vi.mock("@/modules/analytics/hooks/useStageCallActivity", () => ({
  stageCallDay: () => "2026-12-08",
  useStageCallActivity: () => ({ data: [], isLoading: false, isError: false }),
  useStageCallCompletions: () => ({ data: m.completions, isLoading: false, isError: false }),
}));
vi.mock("@/modules/identity", () => ({
  useOrganization: () => ({ timezone: "America/Sao_Paulo" }),
  useTeamMembers: () => ({ data: [{ user_id: "u1", name: "Ana", is_active: true, metric_type: "sales" }], isLoading: false, isError: false }),
}));
vi.mock("@/modules/pipelines", () => ({
  isPipelineVisible: () => true,
  sortPipelinesForNavigation: <T,>(rows: T[]) => rows,
  usePipelines: () => ({ data: [{ id: "p1", name: "Venda Direta", is_active: true }], isLoading: false, isError: false }),
  useStagesDoFunil: () => ({ data: [{ id: "s1", name: "Ligação feita", stage_key: "ligacao_feita" }], isLoading: false, isError: false }),
}));

import { StageCallCompletionsCard } from "./StageCallActivityCard";

const range = { start: new Date("2026-12-08T03:00:00Z"), end: new Date("2026-12-09T02:59:59Z"), daysTotal: 1, dayOfPeriod: 0 };
const selection = { pipelineId: "p1", stageId: "s1" };

function renderCard() {
  const qc = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  const props = { range, stageSelection: selection } as unknown as ComponentProps<typeof StageCallCompletionsCard>;
  return render(<StageCallCompletionsCard {...props} />, { wrapper });
}

beforeEach(() => {
  m.lastArgs = null;
  m.entries = { data: undefined, isLoading: true, isError: false };
  m.completions = [{ day: "2026-12-08", actor: "u1", count: 3, entryIds: ["e1", "e2", "e3"] }];
});

it("não busca os negócios até o hover abrir", () => {
  renderCard();
  expect(screen.getByRole("button", { name: /3 ligações de Ana/ })).toBeInTheDocument();
  expect(m.lastArgs?.[1]).toBe(false);
});

it("ao focar o número lista os negócios contados, com empresa", async () => {
  m.entries = {
    data: [
      { id: "e1", name: "Padaria Sol", company: "Sol Ltda" },
      { id: "e2", name: "Mercado Norte", company: null },
      { id: "e3", name: "Zeta", company: null },
    ],
    isLoading: false,
    isError: false,
  };
  renderCard();
  fireEvent.focus(screen.getByRole("button", { name: /3 ligações de Ana/ }));
  expect(await screen.findByText("Padaria Sol")).toBeInTheDocument();
  expect(screen.getByText("Sol Ltda")).toBeInTheDocument();
  expect(screen.getByText("Mercado Norte")).toBeInTheDocument();
  expect(m.lastArgs).toEqual([["e1", "e2", "e3"], true]);
  expect(screen.queryByText(/não está/)).not.toBeInTheDocument();
});

it("avisa quantos negócios não vieram (excluídos ou fora do acesso)", async () => {
  m.entries = { data: [{ id: "e1", name: "Padaria Sol", company: null }], isLoading: false, isError: false };
  renderCard();
  fireEvent.focus(screen.getByRole("button", { name: /3 ligações de Ana/ }));
  expect(await screen.findByText(/2 negócios não estão disponíveis/)).toBeInTheDocument();
});

it("mostra erro quando a busca falha", async () => {
  m.entries = { data: undefined, isLoading: false, isError: true };
  renderCard();
  fireEvent.focus(screen.getByRole("button", { name: /3 ligações de Ana/ }));
  expect(await screen.findByText("Não foi possível carregar os negócios.")).toBeInTheDocument();
});

it("linha sem ids (contagem manual) fica só com o número", () => {
  m.completions = [{ day: "2026-12-08", actor: "u1", count: 3 }];
  renderCard();
  expect(screen.queryByRole("button", { name: /ver os negócios/ })).not.toBeInTheDocument();
  expect(screen.getByText("3")).toBeInTheDocument();
});
