import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { VendaAvulsaButton } from "./VendaAvulsaButton";

const FUNIL = "funil-1";

const { rpc, notifyError, state } = vi.hoisted(() => ({
  rpc: vi.fn(),
  notifyError: vi.fn(),
  state: { flag: true, viewAll: true },
}));

vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc } }));
vi.mock("@/shared/errors", () => ({ notifyError }));
vi.mock("@/modules/platform/feature-flags", () => ({
  useFeatureFlag: (key: string) => ({ enabled: key === "venda_avulsa" && state.flag, isLoading: false }),
}));
vi.mock("@/modules/identity", () => ({
  useAuth: () => ({ user: { id: "user-1" } }),
  useOrganization: () => ({ organizationId: "org-1", teamMemberId: "seller-1", timezone: "America/Sao_Paulo" }),
  useFeaturePermission: (key: string) => ({ allowed: key !== "pipeline.view_all" || state.viewAll, isLoading: false }),
  useTeamMembers: () => ({ data: [{ id: "seller-1", name: "Ana", is_active: true }] }),
}));

const VAZIO = { total: 0, quantidade: 0, vendas: [] };

function rpcCalls(name: string) {
  return rpc.mock.calls.filter(([fn]) => fn === name).map(([, args]) => args);
}

function openButton(ligadaNoFunil = true) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <VendaAvulsaButton pipelineId={FUNIL} pipelineName="Funil Balcão" ligadaNoFunil={ligadaNoFunil} />
    </QueryClientProvider>,
  );
}

function fillForm() {
  fireEvent.change(screen.getByLabelText("Nome da venda"), { target: { value: "Venda de balcão" } });
  fireEvent.change(screen.getByLabelText("Valor (R$)"), { target: { value: "123456" } });
  fireEvent.change(screen.getByLabelText("Data da venda"), { target: { value: "2026-01-10" } });
}

beforeEach(() => {
  vi.clearAllMocks();
  state.flag = true;
  state.viewAll = true;
  rpc.mockImplementation(async (fn: string) =>
    fn === "listar_vendas_avulsas" ? { data: VAZIO, error: null } : { data: { replay: false }, error: null });
});

afterEach(cleanup);

it("aparece só com a flag da org e some no funil desligado", () => {
  const view = openButton(false);
  expect(screen.queryByRole("button", { name: "Registrar venda avulsa" })).not.toBeInTheDocument();
  view.unmount();
  state.flag = false;
  openButton(true);
  expect(screen.queryByRole("button", { name: "Registrar venda avulsa" })).not.toBeInTheDocument();
  expect(rpc).not.toHaveBeenCalled();
});

// Primeiro teste do arquivo a abrir o diálogo: a montagem a frio do Radix custa
// ~2,5 s no jsdom (medido em 27/11) e o fluxo inteiro passa dos 5 s padrão.
it("grava pela RPC e reaproveita o id ao repetir um envio", async () => {
  openButton();
  fireEvent.click(screen.getByRole("button", { name: "Registrar venda avulsa" }));
  expect(screen.getByText("Funil Balcão · Controle separado do faturamento oficial")).toBeInTheDocument();
  await waitFor(() => expect(rpcCalls("listar_vendas_avulsas")).toHaveLength(1));
  fillForm();

  rpc.mockImplementationOnce(async () => ({ data: null, error: { message: "Conexão interrompida" } }));
  fireEvent.click(screen.getByText("Registrar venda", { selector: "button" }));
  await waitFor(() => expect(notifyError).toHaveBeenCalledOnce());

  fireEvent.click(screen.getByText("Registrar venda", { selector: "button" }));
  await waitFor(() => expect(screen.getByLabelText("Nome da venda")).toHaveValue(""));

  const envios = rpcCalls("registrar_venda_avulsa");
  expect(envios).toHaveLength(2);
  expect(envios[0]).toEqual({
    p_pipeline_id: FUNIL,
    p_request_id: expect.any(String),
    p_title: "Venda de balcão",
    p_value: 1234.56,
    p_sold_on: "2026-01-10",
    p_owner_id: "seller-1",
  });
  expect(envios[1]).toEqual(envios[0]);
}, 15_000);

it("traduz a recusa do banco em vez de mostrar o erro cru", async () => {
  openButton();
  fireEvent.click(screen.getByRole("button", { name: "Registrar venda avulsa" }));
  await waitFor(() => expect(rpcCalls("listar_vendas_avulsas")).toHaveLength(1));
  fillForm();
  rpc.mockImplementationOnce(async () => ({ data: null, error: { code: "42501", message: "invalid_seller" } }));
  fireEvent.click(screen.getByText("Registrar venda", { selector: "button" }));

  await waitFor(() => expect(notifyError).toHaveBeenCalledOnce());
  expect(notifyError.mock.calls[0][1]).toMatchObject({ message: "Escolha um vendedor ativo da equipe." });
});

it("mostra o total e a quantidade que o banco calculou para o mês", async () => {
  rpc.mockImplementation(async () => ({
    data: {
      total: 60126.12,
      quantidade: 2,
      vendas: [
        { id: "1", title: "Total de 07/11", value: 42214.26, closed_at: "2026-11-07T15:00:00Z", owner_id: null },
        { id: "2", title: "Total de 09/11", value: 17911.86, closed_at: "2026-11-09T15:00:00Z", owner_id: null },
      ],
    },
    error: null,
  }));
  openButton();
  fireEvent.click(screen.getByRole("button", { name: "Registrar venda avulsa" }));
  fireEvent.change(screen.getByLabelText("Mês"), { target: { value: "2026-11" } });

  expect(await screen.findByText(/R\$\s60\.126,12/)).toBeInTheDocument();
  expect(screen.getByText("Total de vendas avulsas (2)")).toBeInTheDocument();
  expect(rpcCalls("listar_vendas_avulsas")).toContainEqual({
    p_pipeline_id: FUNIL, p_mes: "2026-11-01", p_owner_id: null, p_sem_vendedor: false,
  });
});

it("sem visão do time não oferece filtro de vendedor e deixa o escopo para o banco", async () => {
  state.viewAll = false;
  openButton();
  fireEvent.click(screen.getByRole("button", { name: "Registrar venda avulsa" }));

  await waitFor(() => expect(rpcCalls("listar_vendas_avulsas")).toHaveLength(1));
  expect(rpcCalls("listar_vendas_avulsas")[0]).toMatchObject({ p_owner_id: null, p_sem_vendedor: false });
  expect(screen.queryByLabelText("Filtrar por vendedor")).not.toBeInTheDocument();
  expect(screen.queryByLabelText("Vendedor")).not.toBeInTheDocument();
});
