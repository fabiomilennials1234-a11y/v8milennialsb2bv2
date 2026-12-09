import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import { LeadsSelecaoFaixa, type LeadsSelecaoFaixaProps } from "./LeadsSelecaoFaixa";

const base: LeadsSelecaoFaixaProps = {
  naPagina: 50,
  paginaInteiraMarcada: false,
  podeHaverMais: true,
  totalSelecionado: 0,
  filtroInteiro: null,
  leitura: { fase: "ocioso" },
  onSelecionarTodos: vi.fn(),
  onCancelar: vi.fn(),
  onLimpar: vi.fn(),
};
const faixa = (p: Partial<LeadsSelecaoFaixaProps> = {}) => render(<LeadsSelecaoFaixa {...base} {...p} />);

describe("LeadsSelecaoFaixa", () => {
  it("nada marcado: não aparece", () => {
    faixa();
    expect(screen.queryByTestId("leads-selecao-faixa")).toBeNull();
  });

  it("página marcada mas sem mais clientes no filtro: não oferece 'todos'", () => {
    faixa({ paginaInteiraMarcada: true, podeHaverMais: false, totalSelecionado: 50 });
    expect(screen.queryByTestId("leads-selecao-faixa")).toBeNull();
  });

  it("página marcada com mais no filtro: oferece selecionar todos", () => {
    const onSelecionarTodos = vi.fn();
    faixa({ paginaInteiraMarcada: true, totalSelecionado: 50, onSelecionarTodos });
    expect(screen.getByText(/clientes desta página estão selecionados/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /selecionar todos os que batem com os filtros/i }));
    expect(onSelecionarTodos).toHaveBeenCalledTimes(1);
  });

  it("seleção que já vem de outras páginas diz o total, não 'esta página'", () => {
    faixa({ paginaInteiraMarcada: true, totalSelecionado: 130 });
    expect(screen.getByText(/clientes selecionados\./i).textContent).toContain("130");
    expect(screen.queryByText(/desta página/i)).toBeNull();
  });

  it("lendo: mostra o progresso com milhar e deixa cancelar", () => {
    const onCancelar = vi.fn();
    faixa({ leitura: { fase: "lendo", lidos: 12289 }, onCancelar });
    expect(screen.getByText(/12\.289 encontrados/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /cancelar/i }));
    expect(onCancelar).toHaveBeenCalled();
  });

  it("filtro inteiro selecionado: afirma o total e deixa limpar", () => {
    const onLimpar = vi.fn();
    faixa({ filtroInteiro: { truncado: false, max: 20000 }, totalSelecionado: 12289, onLimpar });
    expect(screen.getByText(/12\.289/)).toBeInTheDocument();
    expect(screen.getByText(/que batem com os filtros estão selecionados/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /limpar seleção/i }));
    expect(onLimpar).toHaveBeenCalled();
  });

  it("filtro maior que o teto: diz que pegou só os primeiros e manda refinar", () => {
    faixa({ filtroInteiro: { truncado: true, max: 20000 }, totalSelecionado: 20000 });
    const texto = screen.getByTestId("leads-selecao-faixa").textContent ?? "";
    expect(texto).toMatch(/primeiros/i);
    expect(texto).toContain("20.000");
    expect(texto).toMatch(/refine os filtros/i);
  });

  it("erro: mostra a causa e oferece tentar de novo (nunca marca parcial)", () => {
    const onSelecionarTodos = vi.fn();
    faixa({ leitura: { fase: "erro", mensagem: "statement timeout" }, onSelecionarTodos });
    expect(screen.getByText(/statement timeout/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /tentar de novo/i }));
    expect(onSelecionarTodos).toHaveBeenCalled();
  });
});
