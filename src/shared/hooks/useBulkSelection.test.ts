import { describe, it, expect } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useBulkSelection } from "./useBulkSelection";

const pagina1 = ["a", "b", "c"];
const pagina2 = ["d", "e", "f"];

describe("useBulkSelection.togglePage", () => {
  it("marca a página inteira", () => {
    const { result } = renderHook(() => useBulkSelection());
    act(() => result.current.togglePage(pagina1));
    expect([...result.current.selectedIds].sort()).toEqual(pagina1);
  });

  it("a seleção da página 1 sobrevive a marcar a página 2 — o bug do selectAll", () => {
    const { result } = renderHook(() => useBulkSelection());
    act(() => result.current.togglePage(pagina1));
    act(() => result.current.togglePage(pagina2));
    expect(result.current.count).toBe(6);
  });

  it("selectAll antigo SUBSTITUÍA a seleção (o comportamento que não serve a lista paginada)", () => {
    const { result } = renderHook(() => useBulkSelection());
    act(() => result.current.togglePage(pagina1));
    act(() => result.current.selectAll(pagina2));
    expect([...result.current.selectedIds].sort()).toEqual(pagina2);
  });

  it("desmarcar a página 2 tira só a página 2", () => {
    const { result } = renderHook(() => useBulkSelection());
    act(() => result.current.togglePage([...pagina1, ...pagina2]));
    act(() => result.current.togglePage(pagina2));
    expect([...result.current.selectedIds].sort()).toEqual(pagina1);
  });

  it("página parcialmente marcada: completa em vez de desmarcar", () => {
    const { result } = renderHook(() => useBulkSelection());
    act(() => result.current.toggle("a"));
    act(() => result.current.togglePage(pagina1));
    expect(result.current.count).toBe(3);
  });

  it("página vazia não faz nada", () => {
    const { result } = renderHook(() => useBulkSelection());
    act(() => result.current.togglePage([]));
    expect(result.current.hasSelection).toBe(false);
  });
});
