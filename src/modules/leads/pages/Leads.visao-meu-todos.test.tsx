/** Ver o describe. Harness: o mesmo de `Leads.busca-debounce.test.tsx`. */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { m, query, mutation, nada, visao, ficha } = vi.hoisted(() => ({
  ficha: { on: false },
  visao: { disponivel: false, visao: "todos" as "meu" | "todos", setVisao: () => {}, donoForcado: null as string | null },
  m: { header: vi.fn(), openLead: vi.fn(), useLeads: vi.fn(), useLeadsCount: vi.fn(), useLeadsStats: vi.fn() },
  query: (data: unknown = undefined) => ({ data, isLoading: false, isFetching: false, isSuccess: true }),
  mutation: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
  nada: () => null,
}));

vi.mock("@/modules/identity", () => ({
  useOrganization: () => ({ organizationId: "org-1", teamMemberId: "tm-1", timezone: "America/Sao_Paulo" }),
  useCanDo: () => ({ allowed: true }),
  useFeaturePermission: () => ({ allowed: true }),
  useCurrentTeamMember: () => ({ data: { id: "tm-1" }, isLoading: false, isFetching: false }),
  useResponsibleMembers: () => [],
}));
vi.mock("@/modules/platform/hooks/useLeadsLabel", () => ({ useLeadsLabel: () => "Leads" }));
vi.mock("@/modules/platform/hooks/useFeatureFlag", () => ({ useFeatureFlag: () => ({ enabled: ficha.on, isLoading: false }) }));
vi.mock("@/modules/platform/hooks/useVisaoMeuTodos", () => ({
  useVisaoMeuTodos: () => visao,
}));
vi.mock("@/lib/analytics", () => ({ trackModuleVisit: vi.fn() }));
vi.mock("@/shared/errors", () => ({ notifyError: vi.fn() }));
vi.mock("@/shared/hooks/use-viewport", () => ({ useViewport: () => ({ isMobile: false }) }));
vi.mock("@/components/ui/page-header", () => ({
  PageHeader: (props: { title: ReactNode }) => {
    m.header(props.title);
    return <h1>{props.title}</h1>;
  },
}));
vi.mock("../hooks/useLeads", () => ({
  LEADS_PAGE_SIZE: 50,
  useLeads: (params: unknown, options: { enabled?: boolean }) => {
    m.useLeads(params, options);
    return query([]);
  },
  useLeadsCount: (params: unknown) => {
    m.useLeadsCount(params);
    return query({ value: 0, capped: false });
  },
  useCreateLead: mutation,
  useUpdateLead: mutation,
  useDeleteLead: mutation,
}));
vi.mock("../hooks/useLeadsCarteiraMetrics", () => ({ useLeadsCarteiraMetrics: () => query({}) }));
vi.mock("../hooks/useLeadsSalesMetrics", () => ({ useLeadsSalesMetrics: () => query({}) }));
vi.mock("../hooks/useLeadsDeals", () => ({ useLeadsDeals: () => query({}) }));
vi.mock("../hooks/useLeadsReorderCycle", () => ({ useLeadsReorderCycle: () => query({}) }));
vi.mock("../hooks/useLeadsStats", () => ({
  useLeadsStats: (params: unknown) => {
    m.useLeadsStats(params);
    return query(undefined);
  },
  monthStartInTz: () => new Date(0),
}));
vi.mock("../hooks/useLeadClassificacao", () => ({ useLeadClassificacao: mutation }));
vi.mock("../hooks/useClassificacaoCafeJurere", () => ({ useClassificacaoCafeJurere: () => false }));
vi.mock("../hooks/useOrgUsaLeiDoErp", () => ({ useOrgUsaLeiDoErp: () => ({ usaLeiDoErp: false }) }));
// Lista fria (ADR-0042): org sem a flag. A aba e o cartão de buscas nem entram na tela.
vi.mock("@/modules/lista-fria", () => ({
  useListaFriaAcesso: () => ({ carregando: false, habilitada: false, podeVer: false, podeEditar: false }),
  useSaldos: () => ({ data: undefined }),
  BuscasCard: () => null,
  NovaBuscaDialog: () => null,
}));
vi.mock("../pipe-ops", () => ({
  usePipeOps: () => ({
    useCustomPipelines: () => query([]),
    useCustomPipelineStages: () => query([]),
    useAddLeadToCustomPipe: mutation,
    useAllPipelineStageOptions: () => ({ stagesByPipe: {} }),
    useCreatePipeWhatsapp: mutation,
    useCreatePipeConfirmacao: mutation,
    useCreatePipeProposta: mutation,
    useSystemPipes: () => query([]),
  }),
}));
vi.mock("../components/lead-detail", () => ({
  LeadPanelProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
  useLeadSheet: () => ({ openLead: m.openLead }),
}));
vi.mock("../components/deal-detail/DealPanelProvider", () => ({
  DealPanelProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock("@/modules/platform/components/layout/LeadPanelLayout", () => ({
  LeadPanelLayout: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock("../components/lead-card/LeadCardPanel", () => ({ LeadCardPanel: nada }));
vi.mock("../components/deal-card/DealCardPanel", () => ({ DealCardPanel: nada }));
vi.mock("../components/leads/LeadListRow", () => ({ LeadListRow: nada, LeadListHeader: nada, LEAD_LIST_MIN_WIDTH: 0 }));
vi.mock("../components/leads/LeadListRowV2", () => ({ LeadListRowV2: nada, LeadListHeaderV2: nada }));
vi.mock("../components/leads/LeadsStatsV2", () => ({ LeadsStatsV2: nada }));
vi.mock("../components/leads/LeadsPageSegments", () => ({ LeadsPageSegments: nada }));
vi.mock("../components/leads/LeadMobileCard", () => ({ LeadMobileCard: nada }));
vi.mock("../components/leads/LeadMobileSortBar", () => ({ LeadMobileSortBar: nada }));
vi.mock("../components/leads/ExportLeadsModal", () => ({ ExportLeadsModal: nada }));
vi.mock("../components/leads/ImportLeadsModal", () => ({ ImportLeadsModal: nada }));
vi.mock("../components/leads/ImportHistoryPanel", () => ({ ImportHistoryPanel: nada }));
vi.mock("@/modules/leads/components/bulk-actions/BulkActionBar", () => ({ BulkActionBar: nada }));
vi.mock("@/modules/platform/components/saved-views/SavedViewsDropdown", () => ({ SavedViewsDropdown: nada }));

// O dono por N donos não é o alvo aqui.
vi.mock("../hooks/useLeadOwners", () => ({ useLeadOwnersEnabled: () => false }));
// O painel de filtros lê as etiquetas da org; a página não é o alvo destes testes.
vi.mock("../hooks/useTags", () => ({ useTags: () => ({ data: [] }) }));
vi.mock("../hooks/useCidadesErp", () => ({ useCidadesErp: () => ({ data: [], isLoading: false, isError: false }) }));
vi.mock("../hooks/useSelecionarTodosDoFiltro", () => ({
  useSelecionarTodosDoFiltro: () => ({ estado: { fase: "ocioso" }, selecionar: vi.fn(), cancelar: vi.fn() }),
}));

import Leads from "./Leads";

/**
 * Visão Meus · Todos (flag `visao_meu_todos`, só admin). "Meus" tem que chegar
 * como dono em TODO hook que recorta a lista — lista, contagens das abas e
 * estatísticas — senão a aba diz um número e a lista mostra outro.
 */
const renderLeads = (url = "/leads") =>
  render(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route path="/leads" element={<Leads />} />
      </Routes>
    </MemoryRouter>,
  );

type ComDono = { filterResponsible?: string };
const donos = (fn: { mock: { calls: unknown[][] } }) => [
  ...new Set(fn.mock.calls.map(([p]) => (p as ComDono).filterResponsible ?? "all")),
];

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  Object.assign(visao, { disponivel: false, visao: "todos", donoForcado: null });
  ficha.on = false;
});

describe("Leads.tsx — visão Meus · Todos", () => {
  it("sem a visão (membro, ou org sem flag): sem controle e sem dono forçado", () => {
    renderLeads();
    act(() => {});
    expect(screen.queryByRole("radiogroup", { name: "Visão dos leads" })).toBeNull();
    for (const fn of [m.useLeads, m.useLeadsCount]) expect(donos(fn)).toEqual(["all"]);
  });

  it("admin em 'Todos': controle aparece e a lista segue o filtro da tela", () => {
    Object.assign(visao, { disponivel: true, visao: "todos", donoForcado: null });
    renderLeads();
    expect(screen.getByRole("radiogroup", { name: "Visão dos leads" })).toBeTruthy();
    for (const fn of [m.useLeads, m.useLeadsCount]) expect(donos(fn)).toEqual(["all"]);
  });

  it("admin em 'Meus': lista e TODAS as contagens recortam pelo próprio membro; o chip de dono sai", () => {
    Object.assign(visao, { disponivel: true, visao: "meu", donoForcado: "tm-1" });
    renderLeads();
    for (const fn of [m.useLeads, m.useLeadsCount, m.useLeadsStats]) expect(donos(fn)).toEqual(["tm-1"]);
    expect(screen.queryByText("Dono da conta")).toBeNull();
  });
});

type ComAgenda = { filterAgenda?: string };
const agendas = (fn: { mock: { calls: unknown[][] } }) => [
  ...new Set(fn.mock.calls.map(([p]) => (p as ComAgenda).filterAgenda ?? "all")),
];

describe("Leads.tsx — filtro Agendados / Não agendados (Ficha do Parceiro)", () => {
  it("sem a flag: nenhum chip, e ?agenda= na URL é ignorado em lista, contagem e cards", () => {
    renderLeads("/leads?agenda=sem");
    expect(screen.queryByText("Agenda")).toBeNull();
    expect(screen.queryByText("Não agendados")).toBeNull();
    for (const fn of [m.useLeads, m.useLeadsCount, m.useLeadsStats]) expect(agendas(fn)).toEqual(["all"]);
  });

  it("com a flag e sem ?agenda=: só o botão Filtros aparece, sem chip, e ninguém recorta", () => {
    ficha.on = true;
    renderLeads();
    expect(screen.getByRole("button", { name: /Filtros/ })).toBeTruthy();
    expect(screen.queryByText("Agendados")).toBeNull();
    expect(screen.queryByText("Não agendados")).toBeNull();
    for (const fn of [m.useLeads, m.useLeadsCount, m.useLeadsStats]) expect(agendas(fn)).toEqual(["all"]);
  });

  it("?agenda=sem recorta lista, contagem e cards pelo MESMO valor, e o chip diz qual", () => {
    ficha.on = true;
    renderLeads("/leads?agenda=sem");
    expect(screen.getByText("Não agendados")).toBeTruthy();
    for (const fn of [m.useLeads, m.useLeadsCount, m.useLeadsStats]) expect(agendas(fn)).toEqual(["sem"]);
  });

  it("?agenda=com vira Agendados", () => {
    ficha.on = true;
    renderLeads("/leads?agenda=com");
    expect(screen.getByText("Agendados")).toBeTruthy();
    for (const fn of [m.useLeads, m.useLeadsCount, m.useLeadsStats]) expect(agendas(fn)).toEqual(["com"]);
  });

  it("valor fora do contrato na URL não vira predicado: cai em Todos", () => {
    ficha.on = true;
    renderLeads("/leads?agenda=%27%3B%20drop");
    for (const fn of [m.useLeads, m.useLeadsCount, m.useLeadsStats]) expect(agendas(fn)).toEqual(["all"]);
  });
});

type ComFicha = { ficha?: unknown };
const fichas = (fn: { mock: { calls: unknown[][] } }) => [
  ...new Set(fn.mock.calls.map(([p]) => JSON.stringify((p as ComFicha).ficha ?? null))),
];

describe("Leads.tsx — painel de filtros (Ficha do Parceiro)", () => {
  it("sem a flag: não há botão Filtros e nenhuma coluna nova é pedida", () => {
    renderLeads();
    expect(screen.queryByRole("button", { name: /Filtros/ })).toBeNull();
    for (const fn of [m.useLeads, m.useLeadsCount, m.useLeadsStats]) expect(fichas(fn)).toEqual(["null"]);
  });

  it("aplicar pelo painel chega na lista, na contagem e nos cards pelo MESMO valor", async () => {
    ficha.on = true;
    renderLeads();
    fireEvent.click(screen.getByRole("button", { name: /Filtros/ }));
    fireEvent.click(await screen.findByRole("radio", { name: "Com negócio aberto" }));
    fireEvent.click(screen.getByRole("button", { name: /^Aplicar/ }));

    await waitFor(() => {
      for (const fn of [m.useLeads, m.useLeadsCount, m.useLeadsStats]) {
        expect(fichas(fn)).toContain(JSON.stringify({ filterNegocios: "aberto" }));
      }
    });
    // O que foi aplicado fica na tela como chip removível.
    expect(screen.getByText("Com negócio aberto")).toBeTruthy();
  });

  it("remover o chip desliga o filtro", async () => {
    ficha.on = true;
    renderLeads();
    fireEvent.click(screen.getByRole("button", { name: /Filtros/ }));
    fireEvent.click(await screen.findByRole("radio", { name: "Mais de um negócio" }));
    fireEvent.click(screen.getByRole("button", { name: /^Aplicar/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Remover filtro: Mais de um negócio" }));

    await waitFor(() => expect(screen.queryByText("Mais de um negócio")).toBeNull());
    const ultima = m.useLeads.mock.calls.at(-1)![0] as ComFicha;
    expect(ultima.ficha).toBeUndefined();
  });

  it("agenda e UF aplicadas juntas não se apagam na URL", async () => {
    ficha.on = true;
    renderLeads();
    fireEvent.click(screen.getByRole("button", { name: /Filtros/ }));
    fireEvent.click(await screen.findByRole("radio", { name: "Agendados" }));
    fireEvent.click(screen.getByRole("button", { name: "SP" }));
    fireEvent.click(screen.getByRole("button", { name: /^Aplicar/ }));

    await waitFor(() => {
      const p = m.useLeads.mock.calls.at(-1)![0] as { filterAgenda?: string; filterUf?: string };
      expect(p.filterAgenda).toBe("com");
      expect(p.filterUf).toBe("SP");
    });
  });
});
