import { beforeEach, describe, expect, it, vi } from "vitest";

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc } }));

import { buscarHistoricoApagadoAte } from "./historicoApagado";

const buscar = () => buscarHistoricoApagadoAte("org", ["a", "b"], "5511999990000");
const corte = (instance_id: string, apagado_ate: string) => ({ instance_id, normalized_phone: "5511999990000", apagado_ate });

beforeEach(() => {
  rpc.mockReset().mockResolvedValue({ data: [], error: null });
});

describe("buscarHistoricoApagadoAte", () => {
  it("sem exclusão, não corta nada", async () => {
    expect(await buscar()).toBeNull();
    expect(rpc).toHaveBeenCalledWith("cortes_de_historico", { p_org: "org", p_phones: ["5511999990000"] });
  });

  it("vale a exclusão mais recente entre as caixas do chip; caixa de outro número não conta", async () => {
    rpc.mockResolvedValue({
      data: [corte("a", "2026-12-01T00:00:00Z"), corte("b", "2026-12-05T00:00:00Z"), corte("outra", "2026-12-30T00:00:00Z")],
      error: null,
    });
    expect(await buscar()).toBe("2026-12-05T00:00:00Z");
  });

  it("erro sobe", async () => {
    rpc.mockResolvedValue({ data: null, error: new Error("rede") });
    await expect(buscar()).rejects.toThrow("rede");
  });
});
