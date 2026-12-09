import { describe, it, expect } from "vitest";
import {
  PAINEL_VAZIO, chipsDoPainel, contarFiltrosAtivos, fichaDoPainel, painelDe, type PainelFiltros,
} from "./leads-filtros-painel";

const ctx = {
  tagNomes: { t1: "ENVASE", t2: "VIP", t3: "ATACADO" },
  membroNomes: { m1: "Francielle" },
  qualificacaoLabel: (t: string) => t.toUpperCase(),
};
const com = (p: Partial<PainelFiltros>): PainelFiltros => ({ ...PAINEL_VAZIO, ...p });

describe("fichaDoPainel", () => {
  it("painel vazio não gera filtro nenhum (a query fica idêntica à de hoje)", () => {
    expect(fichaDoPainel(PAINEL_VAZIO)).toBeUndefined();
  });

  it("só leva o que está ligado", () => {
    expect(fichaDoPainel(com({ situacoes: ["0"], negocios: "varios" })))
      .toEqual({ filterSituacao: ["0"], filterNegocios: "varios" });
  });

  it("filtros que já existiam (origem, dono, agenda, UF) não entram na ficha", () => {
    expect(fichaDoPainel(com({ origem: "site", dono: "m1", agenda: "com", uf: "SP" }))).toBeUndefined();
  });
});

describe("painelDe", () => {
  const base = { origem: "all", qualificacao: "all", dono: "all", agenda: "all" as const, uf: "" };

  it("sem ficha volta ao vazio", () => {
    expect(painelDe(base, undefined)).toEqual(PAINEL_VAZIO);
  });

  it("round-trip com fichaDoPainel", () => {
    const p = com({ situacoes: ["1", "-"], cidades: ["CAMPINAS"], tagIds: ["t1"], negocios: "aberto", telefone: "sem" });
    expect(painelDe(base, fichaDoPainel(p))).toEqual(p);
  });

  it("estado adulterado (visão salva, localStorage) cai no neutro, não quebra", () => {
    const lixo = { filterSituacao: "0", filterCidades: [1, "SP"], filterNegocios: "x", filterTelefone: "??" } as never;
    expect(painelDe(base, lixo)).toEqual(com({ cidades: ["SP"] }));
  });
});

describe("contarFiltrosAtivos", () => {
  it("zero no vazio", () => expect(contarFiltrosAtivos(PAINEL_VAZIO)).toBe(0));

  it("conta um por filtro, não por valor (3 etiquetas = 1)", () => {
    expect(contarFiltrosAtivos(com({ tagIds: ["t1", "t2", "t3"], situacoes: ["0", "1"], uf: "SP" }))).toBe(3);
  });

  it("dono forçado pela visão 'Meus' não conta: o usuário não o escolheu", () => {
    expect(contarFiltrosAtivos(com({ dono: "m1" }), { donoForcado: true })).toBe(0);
    expect(contarFiltrosAtivos(com({ dono: "m1" }))).toBe(1);
  });
});

describe("chipsDoPainel", () => {
  it("nenhum chip no vazio", () => expect(chipsDoPainel(PAINEL_VAZIO, ctx)).toEqual([]));

  it("resume listas longas: 2 nomes + N", () => {
    const [chip] = chipsDoPainel(com({ tagIds: ["t1", "t2", "t3"] }), ctx);
    expect(chip.label).toBe("Etiquetas: ENVASE, VIP +1");
  });

  it("situação usa o nome da tela, não o código", () => {
    const [chip] = chipsDoPainel(com({ situacoes: ["1", "-"] }), ctx);
    expect(chip.label).toBe("Situação: Inativo, Não informada");
  });

  it("remover tira só aquele filtro e preserva os outros", () => {
    const p = com({ situacoes: ["0"], cidades: ["CAMPINAS"], negocios: "aberto" });
    const chipCidade = chipsDoPainel(p, ctx).find((c) => c.id === "cidade")!;
    expect(chipCidade.remover(p)).toEqual(com({ situacoes: ["0"], negocios: "aberto" }));
  });

  it("dono forçado não vira chip", () => {
    expect(chipsDoPainel(com({ dono: "m1" }), { ...ctx, donoForcado: true })).toEqual([]);
  });

  it("etiqueta que não está no catálogo aparece como reticências, não 'undefined'", () => {
    expect(chipsDoPainel(com({ tagIds: ["apagada"] }), ctx)[0].label).toBe("Etiquetas: …");
  });
});
