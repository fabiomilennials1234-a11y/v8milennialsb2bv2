import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { SaleValueRequiredModal } from "@/shared/components/SaleValueRequiredModal";

function setup(defaultValue?: number) {
  const onConfirm = vi.fn();
  render(<SaleValueRequiredModal open onConfirm={onConfirm} onCancel={vi.fn()} defaultValue={defaultValue} />);
  return { onConfirm, input: screen.getByLabelText("Valor total (BRL)") as HTMLInputElement };
}

describe("SaleValueRequiredModal", () => {
  it("confirma 1.032,89 como 1032.89, sem perder milhar nem centavos", async () => {
    const { onConfirm, input } = setup();
    fireEvent.change(input, { target: { value: "1.032,89" } });
    expect(input.value).toBe("1.032,89");
    fireEvent.click(screen.getByRole("button", { name: "Confirmar venda" }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledWith(1032.89));
  });

  it("pré-preenche com a máscara e recusa valor zerado", async () => {
    const { onConfirm, input } = setup(1500.5);
    expect(input.value).toBe("1.500,50");
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirmar venda" }));
    await screen.findByText("O valor precisa ser maior que zero");
    expect(onConfirm).not.toHaveBeenCalled();
  });
});
