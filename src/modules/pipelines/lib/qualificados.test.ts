import { describe, expect, it } from "vitest";
import { etapaGuardaQualificados, ondeEstaAgora, rotuloDaQualificacao } from "./qualificados";

const SP = "America/Sao_Paulo";

describe("rotuloDaQualificacao — o dia é o da operação, não o do navegador", () => {
  // 15/12/2026 14:30 em Brasília (UTC-3) = 17:30 UTC
  const agora = new Date("2026-12-15T17:30:00Z");

  it("hoje, com a hora no fuso da org", () => {
    expect(rotuloDaQualificacao("2026-12-15T17:05:00Z", agora, SP)).toBe("hoje 14:05");
  });

  it("ontem", () => {
    expect(rotuloDaQualificacao("2026-12-14T12:10:00Z", agora, SP)).toBe("ontem 09:10");
  });

  it("antes de ontem: dia/mês e hora", () => {
    expect(rotuloDaQualificacao("2026-12-11T19:31:00Z", agora, SP)).toBe("11/12 16:31");
  });

  it("02:00 UTC ainda é a noite anterior em Brasília", () => {
    // 16/12 02:00Z = 15/12 23:00 BRT: com 'agora' em 15/12, é hoje, não amanhã.
    expect(rotuloDaQualificacao("2026-12-16T02:00:00Z", agora, SP)).toBe("hoje 23:00");
  });

  it("vira o mês sem erro de calendário (1º de janeiro → ontem = 31/12)", () => {
    const janeiro = new Date("2027-01-01T15:00:00Z");
    expect(rotuloDaQualificacao("2026-12-31T20:00:00Z", janeiro, SP)).toBe("ontem 17:00");
  });

  it("outro fuso muda o dia (Lisboa, UTC+0 no inverno)", () => {
    expect(rotuloDaQualificacao("2026-12-15T00:30:00Z", new Date("2026-12-15T12:00:00Z"), "Europe/Lisbon")).toBe("hoje 00:30");
  });

  it("sem fuso, ou com fuso inválido, usa o de Brasília em vez de quebrar", () => {
    expect(rotuloDaQualificacao("2026-12-15T17:05:00Z", agora, null)).toBe("hoje 14:05");
    expect(rotuloDaQualificacao("2026-12-15T17:05:00Z", agora, "Nao/Existe")).toBe("hoje 14:05");
  });

  it("data inválida devolve vazio, sem lançar", () => {
    expect(rotuloDaQualificacao("lixo", agora, SP)).toBe("");
  });
});

describe("ondeEstaAgora", () => {
  it("junta funil e etapa", () => {
    expect(ondeEstaAgora("VAREJO - NEGOCIAÇÃO", "Leads para Atendimento")).toBe("VAREJO - NEGOCIAÇÃO › Leads para Atendimento");
  });
  it("aceita só um dos dois", () => {
    expect(ondeEstaAgora("Funil", null)).toBe("Funil");
    expect(ondeEstaAgora(null, "Etapa")).toBe("Etapa");
  });
  it("sem card em funil nenhum não inventa texto", () => {
    expect(ondeEstaAgora(null, null)).toBeNull();
  });
});

describe("etapaGuardaQualificados", () => {
  it("só a etapa com transição automática guarda histórico", () => {
    expect(etapaGuardaQualificados({ target_pipeline_id: "pipe-neg" })).toBe(true);
    expect(etapaGuardaQualificados({ target_pipeline_id: null })).toBe(false);
    expect(etapaGuardaQualificados({})).toBe(false);
  });
});
