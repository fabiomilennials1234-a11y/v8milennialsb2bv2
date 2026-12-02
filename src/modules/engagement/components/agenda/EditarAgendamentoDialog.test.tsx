import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  editar: vi.fn(),
  reuniao: { data: null as Record<string, unknown> | null, isError: false },
  participantes: { data: [] as Array<Record<string, unknown>> | undefined, isError: false },
  cliente: { data: null as Record<string, unknown> | null, isLoading: false, isError: false },
}));

vi.mock("@/modules/engagement/hooks/useMeetings", () => ({
  useMeeting: (id: string | null) => (id ? m.reuniao : { data: undefined, isError: false }),
  useMeetingParticipants: (id: string | null) => (id ? m.participantes : { data: undefined, isError: false }),
  useEditarReuniao: () => ({ mutateAsync: m.editar, isPending: false }),
}));
vi.mock("@/modules/engagement/hooks/useBuscaClientes", () => ({
  useClienteParaAgenda: (id: string | null) => (id ? m.cliente : { data: undefined, isLoading: false, isError: false }),
}));
vi.mock("@/modules/identity", () => ({
  useTeamMembers: () => ({ data: [{ id: "tm1", name: "Ana" }, { id: "tm2", name: "Bia" }] }),
}));
vi.mock("@/modules/pipelines/funis-da-agenda", () => ({
  usePipelines: () => ({ data: [{ id: "p1", name: "Vendas", is_active: true }, { id: "p2", name: "Envase", is_active: true }] }),
  isPipelineVisible: () => true,
  sortPipelinesForNavigation: <T,>(rows: T[]) => rows,
}));

import { EditarAgendamentoDialog } from "./EditarAgendamentoDialog";

const CARLOS = { id: "ph1", nome: "Carlos - Compras", telefone: "5548999990000", principal: true };
const ANA = { id: "ph2", nome: "Ana - Financeiro", telefone: "5548988880000", principal: false };
const CLIENTE = { id: "l1", name: "Padaria Sol", company: "Sol Ltda", erp_code: "123", uf: "SC", cidade: "Itajaí", representante: null, telefones: [], contatos: [] as unknown[] };

// 10:00–10:05 local: a reunião de 5 min que a Café tem aos montes.
const inicio = new Date(2026, 11, 3, 10, 0);
const REUNIAO = {
  id: "m1",
  title: "Visita técnica",
  description: "Levar amostra",
  start_at: inicio.toISOString(),
  end_at: new Date(inicio.getTime() + 5 * 60_000).toISOString(),
  lead_id: "l1",
  pipeline_id: "p1",
  deal_id: null,
  pipeline_entry_id: null,
  lead_phone_id: null,
  lead: { id: "l1", name: "Padaria Sol" },
};

function abrirReuniao() {
  const onOpenChange = vi.fn();
  render(<EditarAgendamentoDialog open onOpenChange={onOpenChange} edicao={{ tipo: "reuniao", meetingId: "m1" }} />);
  return { onOpenChange };
}

const salvar = () => screen.getByRole("button", { name: "Salvar alterações" });

beforeEach(() => {
  m.editar.mockReset().mockResolvedValue(undefined);
  m.reuniao = { data: { ...REUNIAO }, isError: false };
  m.participantes = { data: [{ team_member_id: "tm1", team_member: { id: "tm1", name: "Ana" } }], isError: false };
  m.cliente = { data: { ...CLIENTE }, isLoading: false, isError: false };
});

describe("EditarAgendamentoDialog — reunião", () => {
  it("abre semeado com a reunião e nada para salvar", () => {
    abrirReuniao();
    expect(screen.getByRole("heading", { name: "Editar reunião" })).toBeInTheDocument();
    expect(screen.getByLabelText("Hora")).toHaveValue("10:00");
    expect(screen.getByLabelText(/Observação/)).toHaveValue("Levar amostra");
    expect(screen.getByRole("button", { name: "Ana" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("Nada mudou ainda.")).toBeInTheDocument();
    expect(salvar()).toBeDisabled();
    // Tipo e cliente não mudam: nem seletor de tipo, nem busca.
    expect(screen.queryByRole("radiogroup", { name: "Tipo de agendamento" })).toBeNull();
    expect(screen.queryByPlaceholderText(/Nome, empresa/)).toBeNull();
  });

  it("trocar a hora grava só o horário e PRESERVA a duração de 5 min", async () => {
    const { onOpenChange } = abrirReuniao();
    fireEvent.change(screen.getByLabelText("Hora"), { target: { value: "14:30" } });
    fireEvent.click(salvar());
    await waitFor(() => expect(m.editar).toHaveBeenCalledTimes(1));
    const { id, campos, participantes } = m.editar.mock.calls[0][0];
    expect(id).toBe("m1");
    expect(Object.keys(campos).sort()).toEqual(["end_at", "start_at"]);
    expect(new Date(campos.start_at).getHours()).toBe(14);
    expect(new Date(campos.end_at).getTime() - new Date(campos.start_at).getTime()).toBe(5 * 60_000);
    expect(participantes).toBeUndefined();
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it("participantes vão como lista exata, sem tocar nos campos", async () => {
    abrirReuniao();
    fireEvent.click(screen.getByRole("button", { name: "Bia" }));
    fireEvent.click(salvar());
    await waitFor(() => expect(m.editar).toHaveBeenCalledTimes(1));
    const { campos, participantes } = m.editar.mock.calls[0][0];
    expect(campos).toEqual({});
    expect([...participantes].sort()).toEqual(["tm1", "tm2"]);
  });

  it("apagar a observação grava description nula", async () => {
    abrirReuniao();
    fireEvent.change(screen.getByLabelText(/Observação/), { target: { value: "  " } });
    fireEvent.click(salvar());
    await waitFor(() => expect(m.editar).toHaveBeenCalledTimes(1));
    expect(m.editar.mock.calls[0][0].campos).toEqual({ description: null });
  });

  it("reunião ligada a negócio: funil travado, com o motivo", () => {
    m.reuniao = { data: { ...REUNIAO, deal_id: "d1" }, isError: false };
    abrirReuniao();
    expect(screen.getByRole("combobox", { name: "Funil" })).toBeDisabled();
    expect(screen.getByText(/Ligada a um negócio no funil/)).toBeInTheDocument();
  });

  it("quem saiu da equipe aparece para poder sair da reunião", async () => {
    m.participantes = { data: [{ team_member_id: "tm9", team_member: { id: "tm9", name: "Zé (saiu)" } }], isError: false };
    abrirReuniao();
    const ze = screen.getByRole("button", { name: "Zé (saiu)" });
    expect(ze).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(ze);
    fireEvent.click(salvar());
    await waitFor(() => expect(m.editar).toHaveBeenCalledTimes(1));
    expect(m.editar.mock.calls[0][0].participantes).toEqual([]);
  });

  it("cliente com 2+ contatos e contato já escolhido: vem marcado e dá para trocar", async () => {
    m.reuniao = { data: { ...REUNIAO, lead_phone_id: "ph1" }, isError: false };
    m.cliente = { data: { ...CLIENTE, contatos: [CARLOS, ANA] }, isLoading: false, isError: false };
    abrirReuniao();
    expect(screen.getByRole("radio", { name: /Carlos - Compras/ })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(screen.getByRole("radio", { name: /Ana - Financeiro/ }));
    fireEvent.click(salvar());
    await waitFor(() => expect(m.editar).toHaveBeenCalledTimes(1));
    expect(m.editar.mock.calls[0][0].campos).toEqual({ lead_phone_id: "ph2" });
  });

  it("cliente com 2+ contatos e reunião antiga sem contato: pede o contato antes de salvar", () => {
    m.cliente = { data: { ...CLIENTE, contatos: [CARLOS, ANA] }, isLoading: false, isError: false };
    abrirReuniao();
    fireEvent.change(screen.getByLabelText("Hora"), { target: { value: "11:00" } });
    expect(salvar()).toBeDisabled();
    expect(screen.getByText("Escolha com quem é: este cliente tem 2 contatos.")).toBeInTheDocument();
  });

  it("com um contato só, a edição não mexe no contato", async () => {
    m.cliente = { data: { ...CLIENTE, contatos: [CARLOS] }, isLoading: false, isError: false };
    abrirReuniao();
    expect(screen.queryByRole("radiogroup", { name: "Contato" })).toBeNull();
    fireEvent.change(screen.getByLabelText("Hora"), { target: { value: "11:00" } });
    fireEvent.click(salvar());
    await waitFor(() => expect(m.editar).toHaveBeenCalledTimes(1));
    expect(m.editar.mock.calls[0][0].campos).not.toHaveProperty("lead_phone_id");
  });

  it("contatos não carregaram: avisa e não apaga o contato gravado", async () => {
    m.reuniao = { data: { ...REUNIAO, lead_phone_id: "ph1" }, isError: false };
    m.cliente = { data: null, isLoading: false, isError: true };
    abrirReuniao();
    expect(screen.getByRole("status")).toHaveTextContent("O contato fica como estava");
    fireEvent.change(screen.getByLabelText("Hora"), { target: { value: "11:00" } });
    fireEvent.click(salvar());
    await waitFor(() => expect(m.editar).toHaveBeenCalledTimes(1));
    expect(m.editar.mock.calls[0][0].campos).not.toHaveProperty("lead_phone_id");
  });

  it("reunião não carregou: diz e não mostra formulário", () => {
    m.reuniao = { data: null, isError: true };
    abrirReuniao();
    expect(screen.getByRole("alert")).toHaveTextContent("Não deu para carregar esta reunião");
    expect(salvar()).toBeDisabled();
  });
});

describe("EditarAgendamentoDialog — próximo contato", () => {
  const agenda = { id: "a1", leadId: "l1", leadName: "Padaria Sol", dia: "2026-12-05", observacao: "Ligar cedo", leadPhoneId: "ph1" };

  it("semeia da linha, sem campos de reunião, e grava exato (observação vazia apaga)", async () => {
    m.cliente = { data: { ...CLIENTE, contatos: [CARLOS, ANA] }, isLoading: false, isError: false };
    const onEditarContato = vi.fn().mockResolvedValue(undefined);
    const onOpenChange = vi.fn();
    render(<EditarAgendamentoDialog open onOpenChange={onOpenChange} edicao={{ tipo: "contato", agenda }} onEditarContato={onEditarContato} />);
    expect(screen.getByRole("heading", { name: "Editar próximo contato" })).toBeInTheDocument();
    expect(screen.queryByLabelText("Hora")).toBeNull();
    expect(screen.getByRole("radio", { name: /Carlos - Compras/ })).toHaveAttribute("aria-checked", "true");
    fireEvent.change(screen.getByLabelText(/Observação/), { target: { value: "" } });
    fireEvent.click(salvar());
    await waitFor(() => expect(onEditarContato).toHaveBeenCalledTimes(1));
    expect(onEditarContato.mock.calls[0][0]).toEqual({ id: "a1", dia: "2026-12-05", observacao: null, leadPhoneId: "ph1" });
    expect(m.editar).not.toHaveBeenCalled();
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });
});
