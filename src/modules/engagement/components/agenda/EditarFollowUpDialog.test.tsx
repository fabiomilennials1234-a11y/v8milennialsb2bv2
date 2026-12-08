import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  atualizar: vi.fn(),
  followUp: { data: null as Record<string, unknown> | null | undefined, isError: false },
}));

vi.mock("@/modules/engagement/hooks/useFollowUps", () => ({
  useFollowUp: (id: string | null) => (id ? m.followUp : { data: undefined, isError: false }),
  useUpdateFollowUp: () => ({ mutateAsync: m.atualizar, isPending: false }),
}));
vi.mock("@/modules/identity", () => ({
  useTeamMembers: () => ({ data: [{ id: "tm1", name: "Ana", is_active: true }, { id: "tm2", name: "Bia", is_active: true }] }),
}));

import { EditarFollowUpDialog } from "./EditarFollowUpDialog";

// 09:00 local do dia 08/12/2026 — o horário que o trigger antigo gravava.
const prazo = new Date(2026, 11, 8, 9, 0);
const FOLLOW_UP = {
  id: "f1",
  title: "Retornar sobre a proposta",
  description: "Confira a proposta",
  due_date: prazo.toISOString(),
  priority: "normal",
  assigned_to: "tm1",
  completed_at: null,
  archived_at: null,
};

function abrir() {
  const onOpenChange = vi.fn();
  render(<EditarFollowUpDialog open onOpenChange={onOpenChange} followUpId="f1" leadName="Padaria Sol" />);
  return { onOpenChange };
}

const salvar = () => screen.getByRole("button", { name: "Salvar alterações" });

beforeEach(() => {
  m.atualizar.mockReset().mockResolvedValue(undefined);
  m.followUp = { data: { ...FOLLOW_UP }, isError: false };
});

describe("EditarFollowUpDialog", () => {
  it("abre semeado com o follow-up e nada para salvar", () => {
    abrir();
    expect(screen.getByLabelText("Título")).toHaveValue("Retornar sobre a proposta");
    expect(screen.getByLabelText("Hora")).toHaveValue("09:00");
    expect(screen.getByLabelText(/Descrição/)).toHaveValue("Confira a proposta");
    expect(salvar()).toBeDisabled();
  });

  it("grava só a hora quando só a hora mudou", async () => {
    const { onOpenChange } = abrir();
    fireEvent.change(screen.getByLabelText("Hora"), { target: { value: "14:30" } });
    fireEvent.click(salvar());
    await waitFor(() => expect(m.atualizar).toHaveBeenCalledTimes(1));
    const arg = m.atualizar.mock.calls[0][0];
    expect(Object.keys(arg).sort()).toEqual(["due_date", "id"]);
    expect(new Date(arg.due_date).getHours()).toBe(14);
    expect(new Date(arg.due_date).getMinutes()).toBe(30);
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it("grava título novo e descrição vazia como null", async () => {
    abrir();
    fireEvent.change(screen.getByLabelText("Título"), { target: { value: "Ligar amanhã" } });
    fireEvent.change(screen.getByLabelText(/Descrição/), { target: { value: "  " } });
    fireEvent.click(salvar());
    await waitFor(() => expect(m.atualizar).toHaveBeenCalledWith({ id: "f1", title: "Ligar amanhã", description: null }));
  });

  it("não deixa salvar sem título", () => {
    abrir();
    fireEvent.change(screen.getByLabelText("Título"), { target: { value: "   " } });
    expect(salvar()).toBeDisabled();
  });

  it("follow-up concluído não edita", () => {
    m.followUp = { data: { ...FOLLOW_UP, completed_at: "2026-12-07T12:00:00Z" }, isError: false };
    abrir();
    expect(screen.getByText(/já foi concluído ou arquivado/)).toBeInTheDocument();
    expect(salvar()).toBeDisabled();
  });

  it("avisa quando não carrega", () => {
    m.followUp = { data: undefined, isError: true };
    abrir();
    expect(screen.getByRole("alert")).toHaveTextContent("Não deu para carregar");
  });
});
