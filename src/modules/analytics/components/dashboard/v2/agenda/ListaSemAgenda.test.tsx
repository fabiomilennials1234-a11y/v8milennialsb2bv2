import { describe, expect, it, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { ClienteSemAgenda } from "@/modules/analytics/hooks/useClientesSemAgenda";

const h = vi.hoisted(() => ({
  lista: { data: undefined as undefined | unknown[], isLoading: false, isError: false, isFetching: false, refetch: vi.fn() },
  total: null as number | null,
  chamadas: [] as unknown[],
  escopo: { somenteMeus: true },
  identidade: { meuTeamMemberId: "tm-1" as string | null },
  detalhes: new Map<string, unknown>(),
}));

vi.mock("@/modules/analytics/hooks/useClientesSemAgenda", () => ({
  useClientesSemAgenda: (p: unknown) => {
    h.chamadas.push(p);
    return { lista: h.lista, total: h.total };
  },
}));
vi.mock("@/modules/analytics/hooks/useAgendaUnificada", () => ({
  useClientesDaAgenda: () => ({ data: h.detalhes }),
}));
vi.mock("@/modules/analytics/hooks/useEscopoAgenda", () => ({ useEscopoAgenda: () => h.escopo }));
vi.mock("@/modules/analytics/hooks/useComandoScope", () => ({ useComandoScope: () => h.identidade }));
vi.mock("@/modules/communication/components/chat/AbrirConversaButton", () => ({
  AbrirConversaButton: ({ children, ...r }: { children: React.ReactNode; "aria-label"?: string }) => (
    <button type="button" aria-label={r["aria-label"]}>{children}</button>
  ),
}));

import { ListaSemAgenda } from "./ListaSemAgenda";

const cliente = (o: Partial<ClienteSemAgenda> = {}): ClienteSemAgenda => ({
  id: "l1", name: "Padaria Estrela", company: "Estrela Paes SA", phone: "5548999990001", erpCode: "7001", uf: "SC", ...o,
});

const montar = (busca = "", onNovaAgenda = vi.fn()) =>
  render(
    <MemoryRouter>
      <TooltipProvider>
        <ListaSemAgenda busca={busca} onNovaAgenda={onNovaAgenda} />
      </TooltipProvider>
    </MemoryRouter>,
  );

beforeEach(() => {
  h.chamadas = [];
  h.escopo = { somenteMeus: true };
  h.identidade = { meuTeamMemberId: "tm-1" };
  h.detalhes = new Map([["l1", { erpCode: "7001", phone: "5548999990001", uf: "SC", cidade: "FLORIANÓPOLIS", representante: "RAFAELA" }]]);
  h.total = 1;
  h.lista = { data: [cliente()], isLoading: false, isError: false, isFetching: false, refetch: vi.fn() };
});

describe("ListaSemAgenda", () => {
  it("mostra o cliente com código, cidade e representante, e o total", () => {
    montar();
    const linha = screen.getByRole("button", { name: "Padaria Estrela" }).closest("tr") as HTMLElement;
    expect(within(linha).getByText("7001")).toBeInTheDocument();
    expect(within(linha).getByText("florianópolis")).toBeInTheDocument();
    expect(within(linha).getByText("rafaela")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("1–1 de 1");
  });

  it("a lista aparece sem esperar o total: faixa da página com 'de …' até ele chegar", () => {
    h.total = null;
    montar();
    expect(screen.getByRole("button", { name: "Padaria Estrela" })).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("1–1 de …");
  });

  it("o + marca o próximo passo com aquele cliente", () => {
    const onNovaAgenda = vi.fn();
    montar("", onNovaAgenda);
    fireEvent.click(screen.getByRole("button", { name: "Nova agenda com Padaria Estrela" }));
    expect(onNovaAgenda).toHaveBeenCalledWith({ id: "l1", nome: "Padaria Estrela" });
  });

  it("em 'Meus' consulta só os clientes de quem olha; em 'Todos', a org inteira", () => {
    montar();
    expect(h.chamadas.at(-1)).toMatchObject({ donoId: "tm-1", ativo: true });
    h.chamadas = [];
    h.escopo = { somenteMeus: false };
    montar();
    expect(h.chamadas.at(-1)).toMatchObject({ donoId: null, ativo: true });
  });

  it("sem saber quem é o usuário em 'Meus', avisa e não consulta (nem mostra a org inteira)", () => {
    h.identidade = { meuTeamMemberId: null };
    montar();
    expect(screen.getByRole("alert")).toHaveTextContent("identificar o seu usuário");
    expect(h.chamadas.at(-1)).toMatchObject({ ativo: false });
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("erro tem 'Tentar de novo', e não some em silêncio", () => {
    h.lista = { ...h.lista, data: undefined, isError: true };
    montar();
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(h.lista.refetch).toHaveBeenCalled();
  });

  it("lista vazia diz que todos têm próximo passo", () => {
    h.total = 0;
    h.lista = { ...h.lista, data: [] };
    montar();
    expect(screen.getByText("Todos os clientes têm um próximo passo marcado")).toBeInTheDocument();
  });

  it("digitar não é uma consulta por tecla: a busca só vale 300 ms depois, e então diz que nada casou", () => {
    vi.useFakeTimers();
    try {
      h.total = 0;
    h.lista = { ...h.lista, data: [] };
      const ui = (busca: string) => (
        <MemoryRouter>
          <TooltipProvider>
            <ListaSemAgenda busca={busca} onNovaAgenda={vi.fn()} />
          </TooltipProvider>
        </MemoryRouter>
      );
      const { rerender } = render(ui(""));
      rerender(ui("zzz")); // a pessoa digita
      expect(h.chamadas.at(-1)).toMatchObject({ busca: "" }); // ainda não consultou
      expect(screen.getByText("Todos os clientes têm um próximo passo marcado")).toBeInTheDocument();
      act(() => { vi.advanceTimersByTime(350); });
      expect(h.chamadas.at(-1)).toMatchObject({ busca: "zzz" });
      expect(screen.getByText("Nenhum cliente sem agenda para essa busca")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("cliente sem telefone não oferece 'Entrar em contato', mas ainda dá para marcar o próximo passo", () => {
    h.lista = { ...h.lista, data: [cliente({ phone: null })] };
    h.detalhes = new Map();
    montar();
    expect(screen.getByText("Sem telefone")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Entrar em contato/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Nova agenda com Padaria Estrela" })).toBeInTheDocument();
  });
});
