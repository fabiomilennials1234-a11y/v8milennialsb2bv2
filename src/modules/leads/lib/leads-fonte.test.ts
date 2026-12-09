import { describe, it, expect, vi } from "vitest";
import { fichaRpcArgs, fonteDeLeads } from "./leads-fonte";

const TAG = "6030520a-2ca7-477d-be89-55758e2cd808";

describe("fichaRpcArgs", () => {
  it("sem filtro da aba não precisa da função", () => {
    expect(fichaRpcArgs(undefined)).toBeNull();
    expect(fichaRpcArgs({})).toBeNull();
    expect(fichaRpcArgs({ filterSituacao: [], filterCidades: [], filterTagIds: [], filterNegocios: "all", filterTelefone: "com" })).toBeNull();
  });

  it("telefone é coluna de verdade: sozinho não manda a consulta para a função", () => {
    expect(fichaRpcArgs({ filterTelefone: "sem" })).toBeNull();
  });

  it("só leva o que está ligado", () => {
    expect(fichaRpcArgs({ filterSituacao: ["0", "1"], filterNegocios: "varios" }))
      .toEqual({ p_situacoes: ["0", "1"], p_negocios: "varios" });
  });

  it("situação fora da lista fechada não entra; só inválida = sem filtro", () => {
    expect(fichaRpcArgs({ filterSituacao: ["0", "9", "x),id.not.is.null"] })).toEqual({ p_situacoes: ["0"] });
    expect(fichaRpcArgs({ filterSituacao: ["9"] })).toBeNull();
  });

  it("cidade tira aspas e barras e descarta vazio", () => {
    expect(fichaRpcArgs({ filterCidades: ['SÃO "PAULO"', "  ", "CAMPINAS\\"] })).toEqual({ p_cidades: ["SÃO PAULO", "CAMPINAS"] });
  });

  it("etiquetas: só uuid", () => {
    expect(fichaRpcArgs({ filterTagIds: [TAG, "nao-e-uuid", "1,2"] })).toEqual({ p_tag_ids: [TAG] });
  });

  it("negócios fora do contrato não vira argumento", () => {
    expect(fichaRpcArgs({ filterNegocios: "'; drop" as never })).toBeNull();
  });

  it.each(["aberto", "sem-aberto", "varios", "nenhum"] as const)("negócios '%s' passa", (v) => {
    expect(fichaRpcArgs({ filterNegocios: v })).toEqual({ p_negocios: v });
  });
});

describe("fonteDeLeads", () => {
  function fake() {
    const select = vi.fn((cols: string) => ({ origem: "builder", cols }));
    const from = vi.fn(() => ({ select }));
    const rpc = vi.fn(() => ({ select }));
    return { from, rpc, select };
  }

  it("sem filtro da aba parte de `leads` e nunca referencia a função", () => {
    const sb = fake();
    fonteDeLeads(sb as never, "id", undefined);
    expect(sb.from).toHaveBeenCalledWith("leads");
    expect(sb.rpc).not.toHaveBeenCalled();
    expect(sb.select).toHaveBeenCalledWith("id");
  });

  it("com filtro da aba parte de `leads_ficha` com os argumentos e as MESMAS colunas", () => {
    const sb = fake();
    fonteDeLeads(sb as never, "id, name", { filterNegocios: "aberto", filterSituacao: ["1"] });
    expect(sb.rpc).toHaveBeenCalledWith("leads_ficha", { p_situacoes: ["1"], p_negocios: "aberto" });
    expect(sb.from).not.toHaveBeenCalled();
    expect(sb.select).toHaveBeenCalledWith("id, name");
  });
});
