// @vitest-environment node
import { describe, expect, it } from "vitest";
import { montarRelatorio } from "./metrics-studio-report";
import { dividirAba, gerarPdfDoRelatorio } from "./metrics-studio-report-pdf";

describe("dividirAba", () => {
  it("separa meta e tabela na primeira linha em branco", () => {
    const { meta, tabela } = dividirAba([["T", null], ["Org", "X"], [null, null], ["A", "B"], ["1", 2]]);
    expect(meta).toHaveLength(2);
    expect(tabela).toEqual([["A", "B"], ["1", 2]]);
  });

  it("sem linha em branco, a aba inteira é tabela", () => {
    const { meta, tabela } = dividirAba([["Funil", "Negócios"], ["Vendas", 3]]);
    expect(meta).toEqual([]);
    expect(tabela).toHaveLength(2);
  });

  it("descarta linhas em branco dentro da tabela (antes do Total)", () => {
    const { tabela } = dividirAba([["T", "C"], [null, null], ["H", "V"], ["a", 1], [null, null], ["Total", 1]]);
    expect(tabela.map((l) => l[0])).toEqual(["H", "a", "Total"]);
  });
});

describe("gerarPdfDoRelatorio", () => {
  it("gera um PDF válido a partir das abas do relatório", async () => {
    const abas = montarRelatorio({
      orgNome: "Órgão Ação Ltda",
      scope: "month",
      periodoLabel: "dezembro de 2026",
      geradoEm: new Date("2026-12-03T12:00:00Z"),
      itens: [],
      indicadores: [{ label: "Vendas", value: 10, previous: 8 }],
    });
    const blob = await gerarPdfDoRelatorio(abas, { titulo: "t", orgNome: "Órgão Ação Ltda" });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");
    expect(blob.size).toBeGreaterThan(1000);
  });
});
