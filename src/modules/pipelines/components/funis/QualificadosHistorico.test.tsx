import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import type {
  ContagemQualificados,
  ListaQualificados,
  PeriodoQualificados,
} from "@/modules/pipelines/hooks/model/useQualificadosHistorico";

const h = vi.hoisted(() => ({
  navigate: vi.fn(),
  contagem: { data: undefined, isLoading: false, isError: false } as {
    data: ContagemQualificados | undefined;
    isLoading: boolean;
    isError: boolean;
  },
  lista: { data: undefined, isLoading: false, isError: false } as {
    data: ListaQualificados | undefined;
    isLoading: boolean;
    isError: boolean;
  },
  chamadasLista: [] as Array<{ periodo: PeriodoQualificados; limite: number; ativo: boolean }>,
}));

vi.mock("react-router-dom", () => ({ useNavigate: () => h.navigate }));
vi.mock("@/modules/identity", () => ({ useOrganization: () => ({ timezone: "America/Sao_Paulo" }) }));
vi.mock("@/modules/pipelines/hooks/model/useQualificadosHistorico", () => ({
  useQualificadosContagem: () => h.contagem,
  useQualificadosLista: (_p: string, _s: string, periodo: PeriodoQualificados, limite: number, ativo: boolean) => {
    h.chamadasLista.push({ periodo, limite, ativo });
    return h.lista;
  },
}));

import { QualificadosHistorico } from "./QualificadosHistorico";

const item = (over: Partial<ListaQualificados["itens"][number]> = {}) => ({
  leadId: "l1",
  nome: "Hotel Sibara",
  empresa: "Sibara Spa",
  telefone: "5548999990001",
  responsavel: "Rafaeli",
  qualificadoEm: new Date().toISOString(),
  vezes: 1,
  atualFunil: "VAREJO - NEGOCIAÇÃO EM ANDAMENTO",
  atualEtapa: "Leads para Atendimento",
  ...over,
});

const montar = () => render(<QualificadosHistorico pipelineId="pipe-1" stageId="stage-1" />);
const abrir = () => fireEvent.click(screen.getByRole("button", { name: /qualificados/i }));

beforeEach(() => {
  h.navigate.mockReset();
  h.chamadasLista.length = 0;
  h.contagem = { data: { hoje: 1, semana: 7, mes: 23, total: 87 }, isLoading: false, isError: false };
  h.lista = { data: { itens: [item()], total: 1 }, isLoading: false, isError: false };
});

describe("QualificadosHistorico", () => {
  it("fechado, mostra os três números e NÃO busca a lista", () => {
    montar();
    const cabecalho = screen.getByRole("button", { name: /qualificados/i });
    expect(within(cabecalho).getByText("Hoje").nextSibling).toHaveTextContent("1");
    expect(within(cabecalho).getByText("Semana").nextSibling).toHaveTextContent("7");
    expect(within(cabecalho).getByText("Mês").nextSibling).toHaveTextContent("23");
    expect(cabecalho).toHaveAttribute("aria-expanded", "false");
    expect(h.chamadasLista.every((c) => c.ativo === false)).toBe(true);
    expect(screen.queryByText("Hotel Sibara")).toBeNull();
  });

  it("carregando a contagem, mostra traço em vez de zero", () => {
    h.contagem = { data: undefined, isLoading: true, isError: false };
    montar();
    const cabecalho = screen.getByRole("button", { name: /qualificados/i });
    expect(within(cabecalho).getByText("Hoje").nextSibling).toHaveTextContent("–");
  });

  it("aberto, busca a lista (hoje, 20) e mostra dado do lead, quando e onde está agora", () => {
    montar();
    abrir();
    expect(h.chamadasLista.at(-1)).toEqual({ periodo: "hoje", limite: 20, ativo: true });
    expect(screen.getByText("Hotel Sibara")).toBeInTheDocument();
    expect(screen.getByText(/Sibara Spa/)).toBeInTheDocument();
    expect(screen.getByText(/\(48\) 9999-90001|\(48\) 99999-0001/)).toBeInTheDocument();
    expect(screen.getByText(/hoje \d{2}:\d{2}/)).toBeInTheDocument();
    expect(screen.getByText(/Agora: VAREJO - NEGOCIAÇÃO EM ANDAMENTO › Leads para Atendimento/)).toBeInTheDocument();
    expect(screen.getByText(/Rafaeli/)).toBeInTheDocument();
  });

  it("trocar o período refaz a busca no servidor e volta a 20 por vez", () => {
    montar();
    abrir();
    fireEvent.click(screen.getByRole("radio", { name: "Mês" }));
    expect(h.chamadasLista.at(-1)).toMatchObject({ periodo: "mes", limite: 20, ativo: true });
    fireEvent.click(screen.getByRole("radio", { name: "Tudo" }));
    expect(h.chamadasLista.at(-1)).toMatchObject({ periodo: "tudo", ativo: true });
  });

  it("clicar no lead abre a ficha dele", () => {
    montar();
    abrir();
    fireEvent.click(screen.getByText("Hotel Sibara"));
    expect(h.navigate).toHaveBeenCalledWith("/leads?lead=l1");
  });

  it("'Ver mais' pede mais 20 e some quando tudo já veio", () => {
    h.lista = { data: { itens: [item()], total: 45 }, isLoading: false, isError: false };
    montar();
    abrir();
    fireEvent.click(screen.getByRole("button", { name: /Ver mais \(44\)/ }));
    expect(h.chamadasLista.at(-1)).toMatchObject({ limite: 40 });
    h.lista = { data: { itens: [item()], total: 1 }, isLoading: false, isError: false };
    montar();
    expect(screen.queryAllByRole("button", { name: /Ver mais/ })).toHaveLength(1);
  });

  it("qualificado mais de uma vez aparece com a contagem de vezes", () => {
    h.lista = { data: { itens: [item({ vezes: 3 })], total: 1 }, isLoading: false, isError: false };
    montar();
    abrir();
    expect(screen.getByText(/qualificado 3×/)).toBeInTheDocument();
  });

  it("lead sem card em funil algum não inventa 'Agora:'", () => {
    h.lista = { data: { itens: [item({ atualFunil: null, atualEtapa: null, responsavel: null })], total: 1 }, isLoading: false, isError: false };
    montar();
    abrir();
    expect(screen.queryByText(/Agora:/)).toBeNull();
  });

  it("período vazio diz que ninguém foi qualificado", () => {
    h.lista = { data: { itens: [], total: 0 }, isLoading: false, isError: false };
    montar();
    abrir();
    expect(screen.getByText("Ninguém foi qualificado neste período.")).toBeInTheDocument();
  });

  it("erro na lista avisa em vez de mostrar vazio", () => {
    h.lista = { data: undefined, isLoading: false, isError: true };
    montar();
    abrir();
    expect(screen.getByText(/Não foi possível carregar a lista/)).toBeInTheDocument();
    expect(screen.queryByText("Ninguém foi qualificado neste período.")).toBeNull();
  });

  it("erro na contagem avisa, sem esconder o bloco", () => {
    h.contagem = { data: undefined, isLoading: false, isError: true };
    montar();
    expect(screen.getByText(/Não foi possível carregar a contagem/)).toBeInTheDocument();
  });
});
