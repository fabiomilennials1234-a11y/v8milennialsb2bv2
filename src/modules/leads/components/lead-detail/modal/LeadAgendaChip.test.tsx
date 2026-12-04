import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";

const h = vi.hoisted(() => ({
  reunioes: [] as unknown[],
  mensagens: [] as unknown[],
}));

vi.mock("@/modules/engagement/hooks/useMeetings", () => ({ useMeetings: () => ({ data: h.reunioes }) }));
vi.mock("@/modules/communication/hooks/useScheduledMessages", () => ({
  useScheduledMessagesForLead: () => ({ data: h.mensagens }),
}));

import { LeadAgendaChip } from "./LeadAgendaChip";

const hora = (dias: number) => new Date(Date.now() + dias * 86_400_000).toISOString();
const reuniao = (over: Record<string, unknown>) => ({
  id: "r1",
  title: "Reunião",
  start_at: hora(3),
  end_at: hora(3),
  status: "scheduled",
  event_type: "meeting",
  ...over,
});

beforeEach(() => {
  h.reunioes = [];
  h.mensagens = [];
});

describe("LeadAgendaChip", () => {
  it("sem reunião nem mensagem: Sem agenda", () => {
    render(<LeadAgendaChip leadId="l1" />);
    expect(screen.getByTestId("lead-agenda-chip")).toHaveTextContent("Sem agenda");
  });

  it("reunião por vir: Cliente tem agenda com a próxima", () => {
    h.reunioes = [reuniao({})];
    render(<LeadAgendaChip leadId="l1" />);
    const chip = screen.getByTestId("lead-agenda-chip");
    expect(chip).toHaveTextContent("Cliente tem agenda");
    expect(chip).toHaveTextContent("Próxima:");
  });

  it("reunião que passou sem desfecho conta como em atraso", () => {
    h.reunioes = [reuniao({ start_at: hora(-3), end_at: hora(-3) })];
    render(<LeadAgendaChip leadId="l1" />);
    expect(screen.getByTestId("lead-agenda-chip")).toHaveTextContent("1 em atraso");
  });

  it("reunião realizada ou cancelada não conta", () => {
    h.reunioes = [reuniao({ status: "completed" }), reuniao({ id: "r2", status: "cancelled" })];
    render(<LeadAgendaChip leadId="l1" />);
    expect(screen.getByTestId("lead-agenda-chip")).toHaveTextContent("Sem agenda");
  });

  it("só mensagem agendada também é agenda; a que falhou ou já saiu não", () => {
    h.mensagens = [{ status: "scheduled" }, { status: "sending" }, { status: "failed" }, { status: "sent" }];
    render(<LeadAgendaChip leadId="l1" />);
    expect(screen.getByTestId("lead-agenda-chip")).toHaveTextContent("2 mensagens agendadas");
  });
});
