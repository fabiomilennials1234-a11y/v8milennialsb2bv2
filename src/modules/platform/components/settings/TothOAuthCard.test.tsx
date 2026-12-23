import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TothOAuthCard } from "./TothOAuthCard";

const { invoke, maybeSingle, session, toastSuccess, toastError } = vi.hoisted(() => ({
  invoke: vi.fn(),
  maybeSingle: vi.fn(),
  session: { organizationId: "org-1", isReady: true, isAdmin: true },
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    functions: { invoke },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle }) }) }),
  },
}));
vi.mock("@/modules/identity", () => ({
  useOrganization: () => session,
  useIdentity: () => session,
}));
vi.mock("sonner", () => ({ toast: { success: toastSuccess, error: toastError, warning: vi.fn() } }));
vi.mock("@/shared/errors", () => ({ notifyError: vi.fn() }));

const row = (over: Record<string, unknown> = {}) => ({
  auth_mode: "oauth_fx",
  fx_base_url: "https://erp.exemplo.com.br:8443",
  fx_ca_pem: null,
  fx_link_status: "unlinked",
  fx_linked_at: null,
  fx_last_refresh_at: null,
  fx_breaker_until: null,
  fx_breaker_reason: null,
  last_error: null,
  status: "connected",
  ...over,
});

let queryClient: QueryClient;

function Probe() {
  const loc = useLocation();
  return <output data-testid="url">{`${loc.pathname}${loc.search}`}</output>;
}

function show(url = "/configuracoes?tab=integracoes") {
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[url]}>
        <TothOAuthCard />
        <Probe />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  session.isAdmin = true;
  invoke.mockReset();
  maybeSingle.mockReset();
  toastSuccess.mockReset();
  toastError.mockReset();
  maybeSingle.mockResolvedValue({ data: row(), error: null });
});

afterEach(cleanup);

describe("TothOAuthCard", () => {
  it("mostra o estado vinculado com a data", async () => {
    maybeSingle.mockResolvedValue({
      data: row({ fx_link_status: "linked", fx_linked_at: "2026-12-10T15:30:00.000Z" }),
      error: null,
    });
    show();
    expect(await screen.findByText(/Vinculado em 10\/12\/2026/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Desfazer vínculo/ })).toBeTruthy();
    expect(screen.getByText("Este usuário pode gravar no ERP. O CRM só lê.")).toBeTruthy();
  });

  it("pausado mostra o motivo traduzido e Reativar chama reset_breaker", async () => {
    maybeSingle.mockResolvedValue({
      data: row({
        fx_link_status: "linked",
        fx_breaker_until: new Date(Date.now() + 3_600_000).toISOString(),
        fx_breaker_reason: "invalid_client",
      }),
      error: null,
    });
    invoke.mockResolvedValue({ data: { success: true }, error: null });
    show();
    expect(await screen.findByText(/Pausado: credencial do aplicativo recusada/)).toBeTruthy();
    expect(screen.getByText(/confira client_id e client_secret/i)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Reativar" }));
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("toth-fx-configure", { body: { action: "reset_breaker" } }),
    );
  });

  it("lê toth=error&reason da URL, avisa no card e limpa os parâmetros", async () => {
    show("/configuracoes?tab=integracoes&toth=error&reason=autorizacao_recusada&detail=access_denied");
    expect(await screen.findByText(/não tem permissão no Toth/)).toBeTruthy();
    expect(toastError).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByTestId("url").textContent).toBe("/configuracoes?tab=integracoes"));
  });

  it("lê toth=linked e limpa a URL", async () => {
    show("/configuracoes?toth=linked");
    expect(await screen.findByText(/Vínculo concluído/)).toBeTruthy();
    expect(toastSuccess).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByTestId("url").textContent).toBe("/configuracoes"));
  });

  it("esvazia o client_secret depois de salvar e nunca o renderiza", async () => {
    invoke.mockResolvedValue({
      data: { success: true, origin: "https://erp.exemplo.com.br:8443", has_ca: false, has_credentials: true, link_status: "unlinked", auth_mode: "oauth_fx" },
      error: null,
    });
    const { container } = show();
    const secret = (await screen.findByLabelText("client_secret")) as HTMLInputElement;
    expect(secret.type).toBe("password");
    expect(secret.value).toBe("");
    fireEvent.change(screen.getByLabelText("client_id"), { target: { value: "app-1" } });
    fireEvent.change(secret, { target: { value: "s3gredo-super" } });
    await waitFor(() => expect((screen.getByRole("button", { name: "Salvar" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(invoke).toHaveBeenCalled());
    expect(invoke.mock.calls[0][1].body).toMatchObject({
      action: "save",
      origin: "https://erp.exemplo.com.br:8443",
      client_id: "app-1",
      client_secret: "s3gredo-super",
    });
    await waitFor(() => expect((screen.getByLabelText("client_secret") as HTMLInputElement).value).toBe(""));
    expect((screen.getByLabelText("client_id") as HTMLInputElement).value).toBe("");
    expect(container.innerHTML).not.toContain("s3gredo-super");
  });

  it("Vincular fica desabilitado sem endereço salvo", async () => {
    maybeSingle.mockResolvedValue({ data: row({ fx_base_url: null }), error: null });
    show();
    const btn = (await screen.findByRole("button", { name: /Vincular usuário do ERP/ })) as HTMLButtonElement;
    await waitFor(() => expect(screen.getByText("Não vinculado")).toBeTruthy());
    expect(btn.disabled).toBe(true);
  });

  it("não renderiza para quem não é admin", async () => {
    session.isAdmin = false;
    const { container } = show();
    expect(container.querySelector("section")).toBeNull();
  });
});
