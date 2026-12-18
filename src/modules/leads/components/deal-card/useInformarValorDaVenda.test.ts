import { describe, expect, it } from "vitest";
import { informarValorError } from "./useInformarValorDaVenda";

describe("informarValorError", () => {
  it("traduz os códigos da RPC nova", () => {
    expect(informarValorError({ message: "entry_not_won" })).toBe(
      "Este card não está numa etapa de venda. Atualize a ficha.",
    );
    expect(informarValorError({ message: "sale_already_linked" })).toContain("Corrigir data e valor da venda");
  });

  it("cai nos códigos da correção de venda (valor, data, motivo, permissão)", () => {
    expect(informarValorError({ message: "invalid_sale_value" })).toBe(
      "Informe um valor maior que zero, com até duas casas decimais.",
    );
    expect(informarValorError({ message: "access_denied" })).toBe(
      "Você não tem permissão para corrigir esta venda.",
    );
  });

  it("erro desconhecido carrega o código do banco para o suporte", () => {
    expect(informarValorError({ message: "boom", code: "23502" })).toBe(
      "Não foi possível salvar a correção (código 23502). Atualize a ficha e tente novamente.",
    );
  });
});
