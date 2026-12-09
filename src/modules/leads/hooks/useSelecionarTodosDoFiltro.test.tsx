import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

const { buscar } = vi.hoisted(() => ({ buscar: vi.fn() }));
vi.mock("@/modules/identity", () => ({ useOrganization: () => ({ organizationId: "org-1" }) }));
vi.mock("./useLeads", () => ({ buscarTodosOsIdsDoFiltro: buscar }));

import { useSelecionarTodosDoFiltro } from "./useSelecionarTodosDoFiltro";

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
);

/** Leitura que só termina quando o teste manda — para provar o que acontece no meio. */
function leituraManual() {
  let resolver!: (v: { ids: string[]; truncado: boolean }) => void;
  let rejeitar!: (e: unknown) => void;
  const promessa = new Promise<{ ids: string[]; truncado: boolean }>((res, rej) => { resolver = res; rejeitar = rej; });
  return { promessa, resolver, rejeitar };
}

beforeEach(() => { buscar.mockReset(); });

describe("useSelecionarTodosDoFiltro", () => {
  it("devolve os ids e volta a ocioso", async () => {
    buscar.mockResolvedValue({ ids: ["a", "b"], truncado: false });
    const { result } = renderHook(() => useSelecionarTodosDoFiltro(), { wrapper });
    let r: unknown;
    await act(async () => { r = await result.current.selecionar({}); });
    expect(r).toEqual({ ids: ["a", "b"], truncado: false });
    expect(result.current.estado).toEqual({ fase: "ocioso" });
  });

  it("mostra o progresso enquanto lê", async () => {
    const l = leituraManual();
    buscar.mockImplementation((_q, _o, _f, opcoes: { onProgresso: (n: number) => void }) => {
      opcoes.onProgresso(3000);
      return l.promessa;
    });
    const { result } = renderHook(() => useSelecionarTodosDoFiltro(), { wrapper });
    act(() => { void result.current.selecionar({}); });
    await waitFor(() => expect(result.current.estado).toEqual({ fase: "lendo", lidos: 3000 }));
    await act(async () => { l.resolver({ ids: [], truncado: false }); });
  });

  it("cancelar no meio devolve null — nada deve ser marcado", async () => {
    const l = leituraManual();
    buscar.mockReturnValue(l.promessa);
    const { result } = renderHook(() => useSelecionarTodosDoFiltro(), { wrapper });
    let r: unknown = "pendente";
    act(() => { void result.current.selecionar({}).then((v) => { r = v; }); });
    act(() => result.current.cancelar());
    await act(async () => { l.resolver({ ids: ["a"], truncado: false }); });
    expect(r).toBeNull();
    expect(result.current.estado).toEqual({ fase: "ocioso" });
  });

  it("uma leitura nova invalida a anterior: o recorte velho não é marcado", async () => {
    const velha = leituraManual();
    const nova = leituraManual();
    buscar.mockReturnValueOnce(velha.promessa).mockReturnValueOnce(nova.promessa);
    const { result } = renderHook(() => useSelecionarTodosDoFiltro(), { wrapper });
    const resultados: unknown[] = [];
    act(() => { void result.current.selecionar({ filterOrigin: "a" }).then((v) => resultados.push(["velha", v])); });
    act(() => { void result.current.selecionar({ filterOrigin: "b" }).then((v) => resultados.push(["nova", v])); });
    await act(async () => { velha.resolver({ ids: ["x"], truncado: false }); });
    await act(async () => { nova.resolver({ ids: ["y"], truncado: false }); });
    expect(resultados).toEqual([["velha", null], ["nova", { ids: ["y"], truncado: false }]]);
  });

  it("erro do banco vira estado de erro com a mensagem, e devolve null", async () => {
    buscar.mockRejectedValue(new Error("statement timeout"));
    const { result } = renderHook(() => useSelecionarTodosDoFiltro(), { wrapper });
    let r: unknown = "pendente";
    await act(async () => { r = await result.current.selecionar({}); });
    expect(r).toBeNull();
    expect(result.current.estado).toEqual({ fase: "erro", mensagem: "statement timeout" });
  });

  it("AbortError não é erro de tela", async () => {
    buscar.mockRejectedValue(new DOMException("x", "AbortError"));
    const { result } = renderHook(() => useSelecionarTodosDoFiltro(), { wrapper });
    await act(async () => { await result.current.selecionar({}); });
    expect(result.current.estado).toEqual({ fase: "ocioso" });
  });
});
