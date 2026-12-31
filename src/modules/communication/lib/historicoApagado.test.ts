import { beforeEach, describe, expect, it, vi } from "vitest";

const resultado: { data: unknown[] | null; error: unknown } = { data: [], error: null };
const builder = {
  select: vi.fn(() => builder),
  eq: vi.fn(() => builder),
  in: vi.fn(() => builder),
  or: vi.fn(() => Promise.resolve(resultado)),
};
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: () => builder } }));

import { buscarHistoricoApagadoAte } from "./historicoApagado";

const buscar = () => buscarHistoricoApagadoAte("org", ["a", "b"], "5511999990000");

beforeEach(() => {
  resultado.data = [];
  resultado.error = null;
});

describe("buscarHistoricoApagadoAte", () => {
  it("sem exclusão, não corta nada", async () => {
    expect(await buscar()).toBeNull();
  });

  it("vale a exclusão mais recente, entre caixas e entre as duas colunas", async () => {
    resultado.data = [
      { historico_apagado_ate: "2026-12-01T00:00:00Z", deleted_at: null },
      { historico_apagado_ate: "2026-11-01T00:00:00Z", deleted_at: "2026-12-05T00:00:00Z" },
    ];
    expect(await buscar()).toBe("2026-12-05T00:00:00Z");
    expect(builder.eq).toHaveBeenCalledWith("organization_id", "org");
  });

  it("erro sobe", async () => {
    resultado.error = new Error("rede");
    await expect(buscar()).rejects.toThrow("rede");
  });
});
