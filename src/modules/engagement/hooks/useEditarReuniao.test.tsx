import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const h = vi.hoisted(() => ({
  linhasAtualizadas: [{ id: "m1" }] as Array<{ id: string }>,
  update: vi.fn(),
  rpc: vi.fn(),
  rpcErro: null as { message: string } | null,
}));

// Cadeia do PostgREST para `.update().eq().eq().select("id")` e o `.rpc()`.
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => ({
      update: (campos: unknown) => {
        h.update(campos);
        return { eq: () => ({ eq: () => ({ select: async () => ({ data: h.linhasAtualizadas, error: null }) }) }) };
      },
    }),
    rpc: async (nome: string, args: unknown) => {
      h.rpc(nome, args);
      return { error: h.rpcErro };
    },
  },
}));
vi.mock("@/modules/identity", () => ({
  useOrganization: () => ({ organizationId: "org-cj" }),
  useAuth: () => ({ user: { id: "u1" } }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/shared/errors", () => ({ notifyError: vi.fn() }));

import { useEditarReuniao } from "./useMeetings";
import {
  mesmosIds,
  minutosEntre,
  opcoesDeDuracao,
  rotuloDeDuracao,
} from "@/modules/engagement/lib/agendamento-form";

function montar() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const invalidar = vi.spyOn(qc, "invalidateQueries");
  const { result } = renderHook(() => useEditarReuniao(), {
    wrapper: ({ children }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>,
  });
  const chaves = () => invalidar.mock.calls.map(([f]) => JSON.stringify(f?.queryKey));
  return { result, chaves };
}

beforeEach(() => {
  h.linhasAtualizadas = [{ id: "m1" }];
  h.rpcErro = null;
  h.update.mockReset();
  h.rpc.mockReset();
});

describe("useEditarReuniao", () => {
  it("grava os campos e a lista de participantes pela RPC", async () => {
    const { result } = montar();
    result.current.mutate({ id: "m1", campos: { description: null }, participantes: ["tm1"] });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(h.update).toHaveBeenCalledWith({ description: null });
    expect(h.rpc).toHaveBeenCalledWith("reuniao_definir_participantes", { p_meeting: "m1", p_participantes: ["tm1"] });
  });

  it("sem campos não faz UPDATE; sem lista não chama a RPC", async () => {
    const { result } = montar();
    result.current.mutate({ id: "m1", campos: {}, participantes: ["tm2"] });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(h.update).not.toHaveBeenCalled();

    const outro = montar();
    outro.result.current.mutate({ id: "m1", campos: { description: "x" } });
    await waitFor(() => expect(outro.result.current.isSuccess).toBe(true));
    expect(h.rpc).toHaveBeenCalledTimes(1);
  });

  it("UPDATE que a RLS barrou (zero linhas, HTTP 200) é ERRO — nunca 'salvo'", async () => {
    h.linhasAtualizadas = [];
    const { result } = montar();
    result.current.mutate({ id: "m1", campos: { description: "x" }, participantes: ["tm1"] });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error?.message).toMatch(/sem permissão/);
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it("recarrega a Agenda do Comando, inclusive o contato das reuniões", async () => {
    const { result, chaves } = montar();
    result.current.mutate({ id: "m1", campos: { lead_phone_id: "ph2" } });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(chaves()).toEqual(
      expect.arrayContaining([
        JSON.stringify(["agenda-events"]),
        JSON.stringify(["meeting-participants", "m1"]),
        JSON.stringify(["comando", "agenda-unificada", "contatos-reunioes"]),
      ]),
    );
  });
});

describe("regras do formulário", () => {
  it("duração fora da lista vira opção, ordenada", () => {
    expect(opcoesDeDuracao(5).map((o) => o.label)).toEqual(["5 min", "30 min", "1 hora", "1h30", "2 horas"]);
    expect(opcoesDeDuracao(60)).toHaveLength(4);
    expect(opcoesDeDuracao(null)).toHaveLength(4);
  });

  it("rótulo de duração lê como gente fala", () => {
    expect(rotuloDeDuracao(5)).toBe("5 min");
    expect(rotuloDeDuracao(65)).toBe("1h05");
    expect(rotuloDeDuracao(180)).toBe("3 horas");
  });

  it("minutos entre início e fim; fim antes do início é inválido", () => {
    expect(minutosEntre("2026-12-03T13:00:00Z", "2026-12-03T13:05:00Z")).toBe(5);
    expect(minutosEntre("2026-12-03T13:05:00Z", "2026-12-03T13:00:00Z")).toBeNull();
    expect(minutosEntre("x", "2026-12-03T13:00:00Z")).toBeNull();
  });

  it("mesmos participantes em outra ordem não é mudança", () => {
    expect(mesmosIds(["a", "b"], ["b", "a"])).toBe(true);
    expect(mesmosIds(["a"], ["a", "b"])).toBe(false);
  });
});
