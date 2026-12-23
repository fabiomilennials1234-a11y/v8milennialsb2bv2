import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

let isAdmin = true;
vi.mock("@/modules/identity", () => ({ useIdentity: () => ({ isAdmin }) }));

const mutateAsync = vi.fn();
vi.mock("@/modules/platform/hooks/useApiKeys", () => ({
  useApiKeys: () => ({ data: [], isLoading: false }),
  useCreateApiKey: () => ({ mutateAsync, isPending: false }),
  useRevokeApiKey: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

// O cabeçalho é um portal para a barra da seção; aqui basta renderizar no lugar.
vi.mock("./settings-ui", () => ({ AcaoDoCabecalho: ({ children }: { children: React.ReactNode }) => <>{children}</> }));

import { ApiKeysPanel } from "./ApiKeysPanel";

beforeEach(() => {
  isAdmin = true;
  mutateAsync.mockReset().mockResolvedValue({ id: "k-1", key: "tq_live_x", scopes: ["lead:read"] });
});

describe("ApiKeysPanel", () => {
  it("membro sem admin não vê o formulário que a função vai recusar", () => {
    isAdmin = false;
    render(<ApiKeysPanel />);
    expect(screen.queryByRole("button", { name: /nova chave/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /gerar chave/i })).toBeNull();
    expect(screen.getByText(/só administradores criam chaves/i)).toBeInTheDocument();
  });

  it("reabrir o formulário volta para um escopo válido, não 'read'", async () => {
    const user = userEvent.setup();
    render(<ApiKeysPanel />);

    await user.click(screen.getByRole("button", { name: /nova chave/i }));
    await user.click(screen.getByRole("button", { name: /cancelar/i }));
    await user.click(screen.getByRole("button", { name: /nova chave/i }));
    await user.type(screen.getByLabelText(/nome/i), "Torque Make");
    await user.click(screen.getByRole("button", { name: /criar chave/i }));

    expect(mutateAsync).toHaveBeenCalledTimes(1);
    expect(mutateAsync.mock.calls[0][0].scopes).toEqual(["lead:read"]);
  });
});
