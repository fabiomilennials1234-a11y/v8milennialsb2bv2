/**
 * Alterar vencimento do título: só habilita Salvar com data nova e manda à RPC
 * exatamente o título, a data e o motivo digitados.
 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { EditarVencimentoDialog } from "./dialogos";

const mutate = vi.fn();

vi.mock("../hooks/useCobrancaMutacoes", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../hooks/useCobrancaMutacoes")>()),
  useEditarVencimentoDoTitulo: () => ({ mutate, isPending: false }),
}));

const salvar = () => screen.getByRole("button", { name: "Salvar" }) as HTMLButtonElement;
const campo = () => screen.getByLabelText("Novo vencimento") as HTMLInputElement;

function abrir() {
  render(<EditarVencimentoDialog aberto onFechar={vi.fn()} tituloId="t1" numero="0802.03" vencimentoAtual="2026-12-21" />);
}

describe("EditarVencimentoDialog", () => {
  beforeEach(() => mutate.mockReset());

  it("abre na data atual, com Salvar desabilitado até a data mudar", async () => {
    abrir();
    expect(campo().value).toBe("2026-12-21");
    expect(salvar().disabled).toBe(true);
    await userEvent.clear(campo());
    expect(salvar().disabled).toBe(true);
  });

  it("manda título, nova data e motivo à RPC", async () => {
    abrir();
    await userEvent.clear(campo());
    await userEvent.type(campo(), "2026-12-28");
    await userEvent.type(screen.getByLabelText("Motivo (opcional)"), "cliente pediu prazo");
    await userEvent.click(salvar());
    expect(mutate).toHaveBeenCalledTimes(1);
    expect(mutate.mock.calls[0][0]).toEqual({ tituloId: "t1", vencimento: "2026-12-28", motivo: "cliente pediu prazo" });
  });
});
