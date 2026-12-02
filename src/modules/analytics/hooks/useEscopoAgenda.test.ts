import { describe, expect, it, vi, beforeEach } from "vitest";
import { act, renderHook } from "@testing-library/react";

const id = vi.hoisted(() => ({ isAdmin: true, teamMemberId: "tm-1" as string | null, isLoading: false }));
vi.mock("@/modules/identity", () => ({
  useIdentity: () => id,
  isVirtualTeamMember: (v: string | null) => !!v && v.startsWith("master-virtual-"),
}));

import { resolverEscopoAgenda, useEstadoEscopoAgenda } from "./useEscopoAgenda";

describe("escopo da agenda", () => {
  it("membro vê só a dele, sem toggle — mesmo pedindo Todos", () => {
    expect(resolverEscopoAgenda({ isAdmin: false, temMembroReal: true, escolhida: "todos" })).toEqual({
      podeAlternar: false, visao: "meu", somenteMeus: true, vendoEquipe: false,
    });
  });

  it("admin começa em Meu", () => {
    expect(resolverEscopoAgenda({ isAdmin: true, temMembroReal: true, escolhida: undefined })).toEqual({
      podeAlternar: true, visao: "meu", somenteMeus: true, vendoEquipe: false,
    });
  });

  it("admin em Todos vê a equipe", () => {
    expect(resolverEscopoAgenda({ isAdmin: true, temMembroReal: true, escolhida: "todos" })).toMatchObject({
      visao: "todos", somenteMeus: false, vendoEquipe: true,
    });
  });

  it("escolha inválida cai em Meu", () => {
    expect(resolverEscopoAgenda({ isAdmin: true, temMembroReal: true, escolhida: "x" }).visao).toBe("meu");
  });

  it("master sem membro real: Todos, sem toggle", () => {
    expect(resolverEscopoAgenda({ isAdmin: true, temMembroReal: false, escolhida: "meu" })).toEqual({
      podeAlternar: false, visao: "todos", somenteMeus: false, vendoEquipe: true,
    });
  });
});

describe("useEstadoEscopoAgenda", () => {
  beforeEach(() => {
    id.isAdmin = true;
    id.teamMemberId = "tm-1";
    id.isLoading = false;
    localStorage.clear();
  });

  it("admin abre o Comando em Meu e vai para Todos pelo toggle", () => {
    const { result } = renderHook(() => useEstadoEscopoAgenda());
    expect(result.current).toMatchObject({ podeAlternar: true, visao: "meu", somenteMeus: true });
    act(() => result.current.setVisao("todos"));
    expect(result.current).toMatchObject({ visao: "todos", somenteMeus: false, vendoEquipe: true });
  });

  it("Todos não fica salvo: abrir o Comando de novo volta para Meu", () => {
    const primeira = renderHook(() => useEstadoEscopoAgenda());
    act(() => primeira.result.current.setVisao("todos"));
    primeira.unmount();
    const segunda = renderHook(() => useEstadoEscopoAgenda());
    expect(segunda.result.current.visao).toBe("meu");
  });

  it("enquanto a identidade carrega, Meu e sem toggle", () => {
    id.isLoading = true;
    const { result } = renderHook(() => useEstadoEscopoAgenda());
    expect(result.current).toMatchObject({ podeAlternar: false, visao: "meu", somenteMeus: true });
  });
});
