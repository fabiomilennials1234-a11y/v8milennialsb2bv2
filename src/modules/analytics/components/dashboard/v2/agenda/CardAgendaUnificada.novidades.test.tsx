import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { AgendaContato } from "@/modules/analytics/lib/agenda-contatos";
import { itemDoContato, type ItemAgenda } from "@/modules/analytics/lib/agenda-unificada";
import type { ClienteDaAgenda, ContatoDaReuniao } from "@/modules/analytics/hooks/useAgendaUnificada";

const h = vi.hoisted(() => ({
  itens: [] as ItemAgenda[],
  periodoRecebido: [] as unknown[],
}));

vi.mock("@/modules/analytics/hooks/useAgendaUnificada", () => ({
  useAgendaUnificada: (periodo: unknown, intervalo: unknown) => {
    h.periodoRecebido.push([periodo, intervalo]);
    return {
      hoje: "2026-11-27",
      itens: h.itens,
      clientes: new Map<string, ClienteDaAgenda>(),
      contatosDasReunioes: new Map<string, ContatoDaReuniao>(),
      isLoading: false,
      isError: false,
      indisponiveis: { eventos: false, contatos: false, atrasados: false },
      refetch: vi.fn(),
    };
  },
}));
vi.mock("@/modules/analytics/hooks/useAgendaContatos", () => ({
  useMarcarAgendaContato: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false, variables: undefined }),
  useConcluirAgendaContato: () => ({ mutate: vi.fn(), isPending: false, variables: undefined }),
  useEditarAgendaContato: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock("@/modules/analytics/hooks/useEscopoAgenda", async (orig) => ({
  ...(await orig<typeof import("@/modules/analytics/hooks/useEscopoAgenda")>()),
  useEscopoAgenda: () => ({ podeAlternar: false, visao: "meu", setVisao: vi.fn(), somenteMeus: true, vendoEquipe: false }),
}));
vi.mock("@/modules/engagement", () => ({
  // Aqui interessa COM QUEM a Nova agenda abre.
  CreateMeetingDialog: (p: { open: boolean; initialLeadId?: string | null; initialLeadName?: string | null }) =>
    p.open && p.initialLeadId ? <div data-testid="nova-agenda" data-lead={p.initialLeadId} data-nome={p.initialLeadName} /> : null,
  EditMeetingDialog: () => null,
  useUpdateMeeting: () => ({ mutate: vi.fn(), isPending: false, variables: undefined }),
}));
vi.mock("@/modules/communication/components/chat/AbrirConversaButton", () => ({
  AbrirConversaButton: ({ children }: { children: React.ReactNode }) => <button type="button">{children}</button>,
}));

// A lista real lê o banco e a identidade; aqui interessa QUANDO o card a mostra.
vi.mock("./ListaSemAgenda", () => ({
  ListaSemAgenda: (p: { busca: string; onNovaAgenda: (c: { id: string; nome: string }) => void }) => (
    <div data-testid="lista-sem-agenda" data-busca={p.busca}>
      <button type="button" onClick={() => p.onNovaAgenda({ id: "lead-z", nome: "Zeta Mercado" })}>marcar Zeta</button>
    </div>
  ),
}));

import { CardAgendaUnificada } from "./CardAgendaUnificada";

const contato = (over: Partial<AgendaContato>): AgendaContato => ({
  id: "a1",
  lead_id: "lead-a",
  lead_name: "Alfa Bar",
  lead_company: null,
  lead_phone: "5548999990001",
  lead_phones: ["5548999990001"],
  lead_erp_code: "7001",
  lead_uf: "SC",
  lead_cidade: "Florianópolis",
  erp_representante: "Rafaela",
  owner_id: "tm-1",
  owner_name: "Vend",
  data_agenda: "2026-11-27",
  observacao: null,
  situacao: "hoje",
  created_at: "2026-11-20T00:00:00Z",
  ...over,
});

function montar(periodo: "hoje" | "personalizado" = "hoje") {
  return render(
    <MemoryRouter>
      <TooltipProvider>
        <CardAgendaUnificada periodo={periodo} onPeriodo={vi.fn()} tipo="todos" onTipo={vi.fn()} />
      </TooltipProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  h.periodoRecebido = [];
  h.itens = [
    itemDoContato(contato({})),
    itemDoContato(contato({ id: "a2", lead_id: "lead-b", lead_name: "Beta Loja", lead_erp_code: "7002", lead_cidade: "São Paulo", lead_uf: "SP", erp_representante: "Carol" })),
  ];
});

describe("CardAgendaUnificada — Nova agenda a partir da linha", () => {
  it("o + da linha abre a Nova agenda já com aquele cliente", () => {
    montar();
    expect(screen.queryByTestId("nova-agenda")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Nova agenda com Beta Loja" }));
    const dialogo = screen.getByTestId("nova-agenda");
    expect(dialogo).toHaveAttribute("data-lead", "lead-b");
    expect(dialogo).toHaveAttribute("data-nome", "Beta Loja");
  });

  it("linha sem cliente vinculado não oferece o +", () => {
    h.itens = [{ ...itemDoContato(contato({})), leadId: null, leadName: null }];
    montar();
    expect(screen.queryByRole("button", { name: /Nova agenda com/ })).toBeNull();
  });
});

describe("CardAgendaUnificada — busca", () => {
  it("filtra por cidade, sem acento e sem diferença de caixa", () => {
    montar();
    fireEvent.change(screen.getByRole("searchbox", { name: "Buscar na agenda" }), { target: { value: "florianopolis" } });
    expect(screen.getByRole("button", { name: "Alfa Bar" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Beta Loja" })).toBeNull();
  });

  it("acha pelo código e pelo representante", () => {
    montar();
    const busca = screen.getByRole("searchbox", { name: "Buscar na agenda" });
    fireEvent.change(busca, { target: { value: "7002" } });
    expect(screen.queryByRole("button", { name: "Alfa Bar" })).toBeNull();
    fireEvent.change(busca, { target: { value: "rafaela" } });
    expect(screen.queryByRole("button", { name: "Beta Loja" })).toBeNull();
    expect(screen.getByRole("button", { name: "Alfa Bar" })).toBeInTheDocument();
  });

  it("sem resultado diz que a busca não achou, e não que a agenda está vazia", () => {
    montar();
    fireEvent.change(screen.getByRole("searchbox", { name: "Buscar na agenda" }), { target: { value: "zzz" } });
    expect(screen.getByText("Nada encontrado para essa busca")).toBeInTheDocument();
    expect(screen.queryByText("Nada agendado para hoje")).toBeNull();
  });
});

describe("CardAgendaUnificada — datas", () => {
  it("no período Datas mostra o seletor, aberto no intervalo inicial", () => {
    montar("personalizado");
    const botao = screen.getByRole("button", { name: "Escolher as datas da agenda" });
    expect(within(botao).getByText("27/11 – 03/12/2026")).toBeInTheDocument();
  });

  it("fora do período Datas o seletor não aparece", () => {
    montar("hoje");
    expect(screen.queryByRole("button", { name: "Escolher as datas da agenda" })).toBeNull();
  });
});

describe("CardAgendaUnificada — visão Sem agenda", () => {
  it("começa na Agenda: sem a lista de clientes", () => {
    montar();
    expect(screen.queryByTestId("lista-sem-agenda")).toBeNull();
    expect(screen.getByRole("radiogroup", { name: "Período da agenda" })).toBeInTheDocument();
  });

  it("'Sem agenda' troca o título, esconde período e tipo, e mostra a lista de clientes", () => {
    montar();
    fireEvent.click(screen.getByRole("radio", { name: "Sem agenda" }));
    expect(screen.getByTestId("lista-sem-agenda")).toBeInTheDocument();
    expect(screen.getByText("Clientes sem agenda")).toBeInTheDocument();
    expect(screen.queryByRole("radiogroup", { name: "Período da agenda" })).toBeNull();
    expect(screen.queryByRole("radiogroup", { name: "Filtrar por tipo" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Alfa Bar" })).toBeNull();
  });

  it("a caixa de busca é a mesma nas duas visões", () => {
    montar();
    fireEvent.click(screen.getByRole("radio", { name: "Sem agenda" }));
    fireEvent.change(screen.getByRole("searchbox", { name: "Buscar na agenda" }), { target: { value: "zeta" } });
    expect(screen.getByTestId("lista-sem-agenda")).toHaveAttribute("data-busca", "zeta");
  });

  it("marcar o próximo passo de um cliente sem agenda abre a Nova agenda com ele", () => {
    montar();
    fireEvent.click(screen.getByRole("radio", { name: "Sem agenda" }));
    fireEvent.click(screen.getByRole("button", { name: "marcar Zeta" }));
    const dialogo = screen.getByTestId("nova-agenda");
    expect(dialogo).toHaveAttribute("data-lead", "lead-z");
    expect(dialogo).toHaveAttribute("data-nome", "Zeta Mercado");
  });

  it("voltar para 'Agenda' restaura a agenda", () => {
    montar();
    fireEvent.click(screen.getByRole("radio", { name: "Sem agenda" }));
    fireEvent.click(screen.getByRole("radio", { name: "Agenda" }));
    expect(screen.queryByTestId("lista-sem-agenda")).toBeNull();
    expect(screen.getByRole("button", { name: "Alfa Bar" })).toBeInTheDocument();
  });
});
