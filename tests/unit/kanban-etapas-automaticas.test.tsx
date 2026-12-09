/**
 * Etapas automáticas no board (flag `etapas_automaticas_recolhiveis`, Emdisa).
 *
 *   (AU) coluna `automatica` ganha borda azulada e o botão "Minimizar";
 *   (MN) minimizada vira um trilho estreito, sem cards, com o botão "Expandir";
 *   (HU) coluna humana não muda: sem borda azul e sem botão;
 *   (FC) sem `onAlternarMinimizada` (flag desligada) nada muda, nem na automática.
 */
import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@dnd-kit/sortable", () => ({
  SortableContext: ({ children }: { children: React.ReactNode }) => children,
  verticalListSortingStrategy: vi.fn(),
  useSortable: () => ({
    attributes: { role: "button", tabIndex: 0 },
    listeners: {},
    setNodeRef: vi.fn(),
    transform: null,
    transition: undefined,
    isDragging: false,
  }),
}));

import { DraggableKanbanBoard } from "@/modules/pipelines/components/kanban/DraggableKanbanBoard";

const alternar = vi.fn();

function montar(props: { minimizadas?: Set<string>; comAcao?: boolean } = {}) {
  const { minimizadas, comAcao = true } = props;
  return render(
    <DraggableKanbanBoard
      columns={[
        { id: "saudacao", title: "Saudação enviada", color: "blue", automatica: true, items: [{ id: "e1" }] },
        { id: "cadastrado", title: "Cadastrado", color: "amber", items: [{ id: "e2" }] },
      ]}
      onStatusChange={vi.fn()}
      renderCard={(item) => <div>card {item.id}</div>}
      minimizadas={minimizadas}
      onAlternarMinimizada={comAcao ? alternar : undefined}
    />,
  );
}

const coluna = (c: HTMLElement, id: string) => c.querySelector<HTMLElement>(`[data-stage="${id}"]`)!;

beforeEach(() => alternar.mockReset());

describe("etapas automáticas no board", () => {
  it("(AU) automática tem borda azulada e botão Minimizar; o clique pede para alternar", () => {
    const { container } = montar();
    expect(coluna(container, "saudacao").className).toContain("border-sky-500/70");
    fireEvent.click(screen.getByRole("button", { name: "Minimizar etapa Saudação enviada" }));
    expect(alternar).toHaveBeenCalledWith("saudacao");
  });

  it("(HU) coluna humana segue como está: sem borda azul e sem botão", () => {
    const { container } = montar();
    expect(coluna(container, "cadastrado").className).not.toContain("sky-");
    expect(screen.queryByRole("button", { name: /Minimizar etapa Cadastrado/ })).toBeNull();
  });

  it("(MN) minimizada vira trilho: sem card, com contagem e botão Expandir", () => {
    const { container } = montar({ minimizadas: new Set(["saudacao"]) });
    expect(coluna(container, "saudacao").dataset.minimizada).toBe("true");
    expect(screen.queryByText("card e1")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Expandir etapa Saudação enviada" }));
    expect(alternar).toHaveBeenCalledWith("saudacao");
    // a humana continua aberta, com o card
    expect(screen.getByText("card e2")).toBeTruthy();
  });

  it("(FC) sem a ação (flag desligada) a automática é igual à humana", () => {
    const { container } = montar({ comAcao: false, minimizadas: new Set(["saudacao"]) });
    expect(coluna(container, "saudacao").className).not.toContain("sky-");
    expect(screen.queryByRole("button", { name: /Minimizar etapa/ })).toBeNull();
    expect(screen.getByText("card e1")).toBeTruthy(); // sem ação nunca recolhe
  });
});
