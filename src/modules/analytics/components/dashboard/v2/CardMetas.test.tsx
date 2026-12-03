import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { ComandoVisaoProvider } from "@/modules/analytics/hooks/useComandoScope";
import { CardMetas } from "./CardMetas";

const state = vi.hoisted(() => ({ isAdmin: true, allowed: true }));

vi.mock("@/modules/identity", () => ({
  useIdentity: () => ({ isAdmin: state.isAdmin, teamMemberId: "ana", userId: "user-ana", isReady: true }),
  isVirtualTeamMember: () => false,
  useFeaturePermission: () => ({ allowed: state.allowed, isLoading: false }),
  useOrganization: () => ({ timezone: "America/Sao_Paulo" }),
}));

vi.mock("@/modules/engagement", () => ({
  useIndividualGoals: () => ({
    data: {
      salesGoals: [
        { id: "ana", name: "Ana", current: 900, goal: 1000, percentage: 90 },
        { id: "bia", name: "Bia", current: 1300, goal: 1000, percentage: 130 },
        { id: "rui", name: "Rui", current: 0, goal: 0, percentage: 0 },
      ],
      meetingsGoals: [{ id: "caio", name: "Caio", current: 4, goal: 8, percentage: 50 }],
    },
  }),
}));

describe("metas individuais do Comando", () => {
  it("mostra vendas e reuniões de toda a equipe e permite alternar para a própria meta", () => {
    const view = render(
      <MemoryRouter><ComandoVisaoProvider value="equipe"><CardMetas /></ComandoVisaoProvider></MemoryRouter>,
    );

    expect(screen.getByRole("heading", { name: "Metas individuais" })).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "Reuniões de Caio" })).toHaveAttribute("aria-valuenow", "50");
    expect(screen.getByRole("progressbar", { name: "Vendas de Bia" })).toHaveAttribute("aria-valuetext", "130% da meta");
    expect(screen.queryByText("Rui")).not.toBeInTheDocument();

    view.rerender(
      <MemoryRouter><ComandoVisaoProvider value="minha"><CardMetas /></ComandoVisaoProvider></MemoryRouter>,
    );
    expect(screen.getByRole("heading", { name: "Minhas metas" })).toBeInTheDocument();
    expect(within(screen.getByRole("list")).getByText("Ana")).toBeInTheDocument();
    expect(screen.queryByText("Bia")).not.toBeInTheDocument();
    expect(screen.queryByText("Caio")).not.toBeInTheDocument();
  });

  it("mostra apenas a meta própria sem permissão para ver a equipe", () => {
    state.isAdmin = false;
    state.allowed = false;
    render(<MemoryRouter><CardMetas /></MemoryRouter>);

    expect(screen.getByRole("progressbar", { name: "Vendas de Ana" })).toBeInTheDocument();
    expect(screen.queryByText("Bia")).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Gerir metas" })).not.toBeInTheDocument();
  });
});
