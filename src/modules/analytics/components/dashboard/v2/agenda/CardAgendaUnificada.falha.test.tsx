import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { TooltipProvider } from "@/components/ui/tooltip";
import { itemDaFalha, itemDoEvento, type EventoDaAgenda, type ItemAgenda } from "@/modules/analytics/lib/agenda-unificada";

const h = vi.hoisted(() => ({
  itens: [] as ItemAgenda[],
  reenviar: vi.fn(),
  descartar: vi.fn(),
  meuId: "tm-1" as string | null,
  isMaster: false,
}));

vi.mock("@/modules/analytics/hooks/useAgendaUnificada", () => ({
  useAgendaUnificada: () => ({
    hoje: "2026-11-17",
    itens: h.itens,
    clientes: new Map(),
    contatosDasReunioes: new Map(),
    isLoading: false,
    isError: false,
    indisponiveis: { eventos: false, contatos: false, atrasados: false, falhas: false },
    refetch: vi.fn(),
  }),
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
  CreateMeetingDialog: () => null,
  EditMeetingDialog: () => null,
  useUpdateMeeting: () => ({ mutate: vi.fn(), isPending: false, variables: undefined }),
}));
vi.mock("@/modules/communication/components/chat/AbrirConversaButton", () => ({
  AbrirConversaButton: ({ children }: { children: React.ReactNode }) => <button type="button">{children}</button>,
}));
vi.mock("@/modules/communication/hooks/useScheduledMessages", () => ({
  useRetryFailedScheduledMessage: () => ({ mutate: h.reenviar, isPending: false }),
  useDiscardFailedScheduledMessage: () => ({ mutate: h.descartar, isPending: false }),
}));
vi.mock("@/modules/identity", async (orig) => ({
  ...(await orig<typeof import("@/modules/identity")>()),
  useCurrentTeamMember: () => ({ data: h.meuId ? { id: h.meuId } : null }),
  useIdentity: () => ({ isMaster: h.isMaster }),
}));

import { CardAgendaUnificada } from "./CardAgendaUnificada";

const evento = (over: Partial<EventoDaAgenda>): EventoDaAgenda => ({
  id: "s1",
  source: "scheduled_message",
  title: "Oi, tudo bem?",
  description: "Oi, tudo bem?",
  start_at: "2026-11-16T15:00:00Z",
  event_type: "task",
  status: "failed",
  lead_id: "lead-g",
  lead_name: "Gama Café",
  lead_company: null,
  created_by: "tm-1",
  creator_name: "Vend",
  error_message: "Uazapi server error 500 on POST /send/text: the number 5548@s.whatsapp.net is not on WhatsApp",
  ...over,
});

const falha = (over: Partial<EventoDaAgenda> = {}) => itemDaFalha(evento(over), "America/Sao_Paulo") as ItemAgenda;

function montar() {
  return render(
    <MemoryRouter>
      <TooltipProvider>
        <CardAgendaUnificada periodo="hoje" onPeriodo={vi.fn()} tipo="todos" onTipo={vi.fn()} />
      </TooltipProvider>
    </MemoryRouter>,
  );
}

const linha = () => screen.getByRole("button", { name: "Gama Café" }).closest("tr") as HTMLElement;

beforeEach(() => {
  h.meuId = "tm-1";
  h.isMaster = false;
  h.reenviar.mockClear();
  h.descartar.mockClear();
});

describe("CardAgendaUnificada — mensagem que falhou ao enviar", () => {
  it("fica na lista, marcada como não enviada, com o motivo em português", () => {
    h.itens = [falha()];
    montar();
    expect(within(linha()).getByText(/não enviada/)).toBeInTheDocument();
    expect(within(linha()).getByText("Número sem WhatsApp")).toBeInTheDocument();
    // não aparece como "atrasada": a falha tem aviso próprio
    expect(within(linha()).queryByText(/· atrasada/)).toBeNull();
  });

  it("o autor reenvia e descarta pela própria linha", () => {
    h.itens = [falha()];
    montar();
    fireEvent.click(within(linha()).getByRole("button", { name: "Tentar enviar de novo a mensagem para Gama Café" }));
    expect(h.reenviar).toHaveBeenCalledWith("s1");
    fireEvent.click(within(linha()).getByRole("button", { name: "Descartar a mensagem não enviada para Gama Café" }));
    expect(h.descartar).toHaveBeenCalledWith("s1");
  });

  it("quem não é o autor vê o erro, mas não os botões (a RLS recusaria)", () => {
    h.itens = [falha({ created_by: "tm-outro" })];
    montar();
    expect(within(linha()).getByText("Número sem WhatsApp")).toBeInTheDocument();
    expect(within(linha()).queryByRole("button", { name: /Tentar enviar de novo/ })).toBeNull();
    expect(within(linha()).queryByRole("button", { name: /Descartar/ })).toBeNull();
  });

  it("master reenvia mensagem de outro", () => {
    h.meuId = null;
    h.isMaster = true;
    h.itens = [falha({ created_by: "tm-outro" })];
    montar();
    expect(within(linha()).getByRole("button", { name: /Tentar enviar de novo/ })).toBeInTheDocument();
  });

  it("mensagem agendada normal não ganha aviso nem botões de falha", () => {
    h.itens = [
      itemDoEvento(evento({ status: "scheduled", error_message: null }), "America/Sao_Paulo", "2026-11-17") as ItemAgenda,
    ];
    montar();
    expect(screen.queryByText(/não enviada/)).toBeNull();
    expect(screen.queryByRole("button", { name: /Tentar enviar de novo/ })).toBeNull();
  });
});
