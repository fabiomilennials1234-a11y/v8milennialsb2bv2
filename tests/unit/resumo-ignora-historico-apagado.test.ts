import { describe, expect, it } from "vitest";
import {
  depoisDoUltimoCorte,
  semMensagensApagadas,
} from "../../supabase/functions/summarize-conversation/historico-apagado";

const FONE = "5511999990000";
const corte = { instance_id: "a", normalized_phone: FONE, apagado_ate: "2026-12-10T00:00:00Z" };
const msg = (instance_id: string | null, dia: string, normalized_phone = FONE) => ({
  instance_id, normalized_phone, timestamp: `2026-12-${dia}T00:00:00Z`,
});

describe("resumo da IA ignora conversa apagada", () => {
  it("tira só o que é da caixa e do telefone apagados, até a data", () => {
    const depois = msg("a", "11");
    const outraCaixa = msg("b", "01");
    const outroFone = msg("a", "01", "5511888880000");
    expect(semMensagensApagadas([msg("a", "10"), msg(null, "01"), depois, outraCaixa, outroFone], [corte]))
      .toEqual([depois, outraCaixa, outroFone]);
  });

  it("conversa do agente respeita o corte mais novo do lead", () => {
    const nova = { created_at: "2026-12-12T00:00:00Z" };
    expect(depoisDoUltimoCorte([{ created_at: "2026-12-09T00:00:00Z" }, nova], [corte])).toEqual([nova]);
  });

  it("sem exclusão, passa tudo", () => {
    const todas = [msg("a", "01"), msg(null, "02")];
    expect(semMensagensApagadas(todas, [])).toEqual(todas);
  });
});
