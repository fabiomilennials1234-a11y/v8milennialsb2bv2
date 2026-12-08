import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const notifyError = vi.fn();
vi.mock("@/shared/errors/notify", () => ({ notifyError: (...a: unknown[]) => notifyError(...a) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn() } }));

vi.mock("@/modules/identity", () => ({
  useOrganization: () => ({ organizationId: "org-1" }),
  useAuth: () => ({ user: { id: "user-1" } }),
}));

const rpc = vi.fn();
let updateResult: { data: unknown; error: unknown } = { data: [{ id: "k-1" }], error: null };
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (...a: unknown[]) => rpc(...a),
    from: () => ({
      update: () => ({ eq: () => ({ select: () => Promise.resolve(updateResult) }) }),
    }),
  },
}));

import { mensagemDeErroDaChave, useCreateApiKey, useRevokeApiKey } from "./useApiKeys";

function wrapper({ children }: { children: ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}

beforeEach(() => {
  notifyError.mockClear();
  rpc.mockReset();
  updateResult = { data: [{ id: "k-1" }], error: null };
});

describe("mensagemDeErroDaChave", () => {
  it("traduz o Forbidden da função para quem não é admin", () => {
    // Formato real do PostgrestError: objeto com message, não instanceof Error.
    expect(mensagemDeErroDaChave({ message: "Forbidden: must be org admin", code: "P0001" })).toBe(
      "Só administradores da organização podem criar chaves de API.",
    );
  });

  it("repassa as mensagens que já foram escritas para o usuário", () => {
    expect(mensagemDeErroDaChave({ message: "Escopo inválido: read" })).toBe("Escopo inválido: read");
    expect(mensagemDeErroDaChave(new Error("A chave foi criada, mas sem os escopos: team:read."))).toContain(
      "team:read",
    );
  });

  it("deixa o resto para o catálogo de erros", () => {
    expect(mensagemDeErroDaChave({ message: "fetch failed" })).toBeUndefined();
    expect(mensagemDeErroDaChave(null)).toBeUndefined();
  });
});

describe("useCreateApiKey", () => {
  it("mostra o erro em vez de engolir — o 'clico e não acontece nada'", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "Forbidden: must be org admin", code: "P0001" } });
    const { result } = renderHook(() => useCreateApiKey(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ name: "Torque Make", scopes: ["lead:read"] }).catch(() => {});
    });

    await waitFor(() => expect(notifyError).toHaveBeenCalledTimes(1));
    expect(notifyError.mock.calls[0][1]).toMatchObject({
      fallback: "Não foi possível criar a chave de API.",
      message: "Só administradores da organização podem criar chaves de API.",
    });
  });

  it("acusa escopo pedido que não ficou gravado", async () => {
    rpc.mockResolvedValue({
      data: { key_id: "k-1", raw_key: "tq_live_x", prefix: "tq_live_x", scopes: ["lead:read"] },
      error: null,
    });
    const { result } = renderHook(() => useCreateApiKey(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ name: "Make", scopes: ["lead:read", "team:read"] }).catch(() => {});
    });

    await waitFor(() => expect(notifyError).toHaveBeenCalledTimes(1));
    expect(notifyError.mock.calls[0][1].message).toContain("team:read");
  });
});

describe("useRevokeApiKey", () => {
  it("zero linhas afetadas pela RLS é falha, não 'revogada'", async () => {
    updateResult = { data: [], error: null };
    const { result } = renderHook(() => useRevokeApiKey(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync("k-1").catch(() => {});
    });

    await waitFor(() => expect(notifyError).toHaveBeenCalledTimes(1));
    expect(notifyError.mock.calls[0][1].message).toMatch(/não foi revogada/);
  });

  it("revoga quando a linha volta", async () => {
    const { result } = renderHook(() => useRevokeApiKey(), { wrapper });
    await act(async () => {
      await result.current.mutateAsync("k-1");
    });
    expect(notifyError).not.toHaveBeenCalled();
  });
});
