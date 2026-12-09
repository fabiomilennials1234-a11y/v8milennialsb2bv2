import { describe, it, expect } from "vitest";
import { ABA_LISTA_FRIA, applyLeadListFilters } from "./lead-list-filters";

/**
 * Duble do query builder do PostgREST: registra as chamadas encadeadas em vez de
 * ir à rede. O que importa aqui é o PREDICADO montado — é ele que decide se a
 * linha filtrada por um dono é a mesma que a coluna "Dono da conta" mostra.
 */
type QueryDuble = {
  calls: string[];
  is(col: string, val: null): QueryDuble;
  not(col: string, op: string, val: null): QueryDuble;
  eq(col: string, val: unknown): QueryDuble;
  gte(col: string, val: unknown): QueryDuble;
  lte(col: string, val: unknown): QueryDuble;
  lt(col: string, val: unknown): QueryDuble;
  or(expr: string): QueryDuble;
  neq(col: string, val: unknown): QueryDuble;
  gt(col: string, val: unknown): QueryDuble;
  in(col: string, vals: unknown[]): QueryDuble;
  overlaps(col: string, vals: unknown[]): QueryDuble;
};

function fakeQuery(): QueryDuble {
  const calls: string[] = [];
  const registra = (chamada: string): QueryDuble => {
    calls.push(chamada);
    return q;
  };
  const q: QueryDuble = {
    calls,
    is: (col, val) => registra(`is:${col}:${val}`),
    not: (col, op, val) => registra(`not:${col}:${op}:${val}`),
    eq: (col, val) => registra(`eq:${col}:${val}`),
    gte: (col, val) => registra(`gte:${col}:${val}`),
    lte: (col, val) => registra(`lte:${col}:${val}`),
    lt: (col, val) => registra(`lt:${col}:${val}`),
    or: (expr) => registra(`or:${expr}`),
    neq: (col, val) => registra(`neq:${col}:${val}`),
    gt: (col, val) => registra(`gt:${col}:${val}`),
    in: (col, vals) => registra(`in:${col}:${vals.join("|")}`),
    overlaps: (col, vals) => registra(`ov:${col}:${vals.join("|")}`),
  };
  return q;
}

const MEMBER = "6030520a-2ca7-477d-be89-55758e2cd808";

it("recorta Todos da Café Jurerê e preserva as demais organizações", () => {
  expect(applyLeadListFilters(fakeQuery(), { usaCadastroErpCafeJurere: true, filterClassificacao: "all" }).calls)
    .toEqual(["eq:visivel_lista_cafe_jurere:true"]);
  expect(applyLeadListFilters(fakeQuery(), { usaCadastroErpCafeJurere: false, filterClassificacao: "all" }).calls)
    .toEqual([]);
});

describe("applyLeadListFilters — dono da conta", () => {
  it("sem filtro quando ausente ou 'all'", () => {
    expect(applyLeadListFilters(fakeQuery(), {}).calls).toEqual([]);
    expect(applyLeadListFilters(fakeQuery(), { filterResponsible: "all" }).calls).toEqual([]);
  });

  it("'none' exige as três colunas de dono nulas", () => {
    const q = applyLeadListFilters(fakeQuery(), { filterResponsible: "none" });
    expect(q.calls).toEqual([
      "is:sale_responsible_id:null",
      "is:pre_sale_responsible_id:null",
      "is:responsible_id:null",
    ]);
  });

  it("casa a precedência que a lista exibe — sale, senão pre_sale, senão responsible", () => {
    const q = applyLeadListFilters(fakeQuery(), { filterResponsible: MEMBER });
    expect(q.calls).toEqual([
      `or:sale_responsible_id.eq.${MEMBER},` +
        `and(sale_responsible_id.is.null,pre_sale_responsible_id.eq.${MEMBER}),` +
        `and(sale_responsible_id.is.null,pre_sale_responsible_id.is.null,responsible_id.eq.${MEMBER})`,
    ]);
  });

  it("ignora valor que não é UUID — nada de predicado cru no or()", () => {
    // O `)` fecharia o and() e o resto viraria filtro do atacante.
    const q = applyLeadListFilters(fakeQuery(), { filterResponsible: "x),or(id.not.is.null" });
    expect(q.calls).toEqual([]);
  });

  it("não colide com o recorte de atribuição — os dois são predicados distintos", () => {
    const q = applyLeadListFilters(fakeQuery(), {
      filterAssignment: "unassigned",
      filterResponsible: MEMBER,
    });
    expect(q.calls).toEqual([
      "is:pre_sale_responsible_id:null",
      "is:sale_responsible_id:null",
      "is:sdr_id:null",
      "is:closer_id:null",
      expect.stringContaining(`or:sale_responsible_id.eq.${MEMBER}`),
    ]);
  });
});

describe("applyLeadListFilters — N donos por lead (Chamado 793f4b05)", () => {
  const CO_LEAD = "0d7f5a3e-1b2c-4d5e-8f90-123456789abc";

  it("org com a flag: casa QUALQUER dono — principais, legado sem principal e co-dono", () => {
    const { calls } = applyLeadListFilters(fakeQuery(), {
      filterResponsible: MEMBER,
      donosMultiplos: true,
      coOwnedLeadIds: [CO_LEAD],
    });
    expect(calls).toEqual([
      `or:sale_responsible_id.eq.${MEMBER},` +
        `pre_sale_responsible_id.eq.${MEMBER},` +
        `and(sale_responsible_id.is.null,pre_sale_responsible_id.is.null,responsible_id.eq.${MEMBER}),` +
        `id.in.(${CO_LEAD})`,
    ]);
  });

  it("org com a flag: pré-venda casa mesmo quando há outra pessoa na venda", () => {
    const { calls } = applyLeadListFilters(fakeQuery(), { filterResponsible: MEMBER, donosMultiplos: true });
    expect(calls[0]).toContain(`pre_sale_responsible_id.eq.${MEMBER}`);
    expect(calls[0]).not.toContain(`and(sale_responsible_id.is.null,pre_sale_responsible_id.eq.`);
  });

  it("sem co-donos: nenhum id.in vazio (PostgREST recusa `in.()`)", () => {
    const { calls } = applyLeadListFilters(fakeQuery(), { filterResponsible: MEMBER, donosMultiplos: true, coOwnedLeadIds: [] });
    expect(calls[0]).not.toContain("id.in.");
  });

  it("id de co-dono fora do formato uuid não entra no or()", () => {
    const { calls } = applyLeadListFilters(fakeQuery(), {
      filterResponsible: MEMBER,
      donosMultiplos: true,
      coOwnedLeadIds: ["x),name.eq.y", CO_LEAD],
    });
    expect(calls[0]).toContain(`id.in.(${CO_LEAD})`);
    expect(calls[0]).not.toContain("name.eq.y");
  });

  it("'none' não regride: as três colunas nulas, com ou sem a flag", () => {
    for (const donosMultiplos of [true, false]) {
      expect(applyLeadListFilters(fakeQuery(), { filterResponsible: "none", donosMultiplos }).calls).toEqual([
        "is:sale_responsible_id:null",
        "is:pre_sale_responsible_id:null",
        "is:responsible_id:null",
      ]);
    }
  });

  it("org sem a flag: ids de co-dono são ignorados e o predicado é o de sempre", () => {
    const { calls } = applyLeadListFilters(fakeQuery(), { filterResponsible: MEMBER, coOwnedLeadIds: [CO_LEAD] });
    expect(calls[0]).not.toContain("id.in.");
    expect(calls[0]).toContain(`and(sale_responsible_id.is.null,pre_sale_responsible_id.eq.${MEMBER})`);
  });
});

describe("applyLeadListFilters — telefone secundário (Chamado 82c50502)", () => {
  const LEAD = "0d7f5a3e-1b2c-4d5e-8f90-123456789abc";

  it("a busca acha o lead pelo telefone secundário: id entra no MESMO or()", () => {
    const { calls } = applyLeadListFilters(fakeQuery(), {
      searchQuery: "(17) 98125-7650",
      secondaryPhoneLeadIds: [LEAD],
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatch(/^or:/);
    expect(calls[0]).toContain("normalized_phone.ilike.%17981257650%");
    expect(calls[0]).toContain(`id.in.(${LEAD})`);
  });

  it("sem ids do secundário, a busca é a de sempre", () => {
    const { calls } = applyLeadListFilters(fakeQuery(), { searchQuery: "Padaria", secondaryPhoneLeadIds: [] });
    expect(calls[0]).not.toContain("id.in.");
  });

  it("id fora do formato uuid não entra no or() (quebraria a busca inteira)", () => {
    const { calls } = applyLeadListFilters(fakeQuery(), {
      searchQuery: "98125",
      secondaryPhoneLeadIds: ["x),name.eq.y", LEAD],
    });
    expect(calls[0]).toContain(`id.in.(${LEAD})`);
    expect(calls[0]).not.toContain("name.eq.y");
  });

  it("sem busca, ids soltos não filtram nada", () => {
    expect(applyLeadListFilters(fakeQuery(), { secondaryPhoneLeadIds: [LEAD] }).calls).toEqual([]);
  });
});

describe("applyLeadListFilters — Lista fria (ADR-0042)", () => {
  it("org sem a flag: a lista é a de sempre, sem tocar na coluna da seção", () => {
    expect(applyLeadListFilters(fakeQuery(), { filterClassificacao: "lead" }).calls.join()).not.toContain("lista_fria_busca_id");
    expect(applyLeadListFilters(fakeQuery(), { usaListaFria: false, filterClassificacao: "all" }).calls).toEqual([]);
  });

  it("com a flag, toda aba que não é a Lista fria esconde os leads da seção", () => {
    expect(applyLeadListFilters(fakeQuery(), { usaListaFria: true, filterClassificacao: "all" }).calls)
      .toEqual(["is:lista_fria_busca_id:null"]);
    expect(applyLeadListFilters(fakeQuery(), { usaListaFria: true }).calls).toEqual(["is:lista_fria_busca_id:null"]);
    expect(applyLeadListFilters(fakeQuery(), { usaListaFria: true, filterClassificacao: "lead" }).calls)
      .toContain("is:lista_fria_busca_id:null");
  });

  it("a aba Lista fria mostra só a seção, e não vira classificação do lead", () => {
    for (const erp of [false, true]) {
      const { calls } = applyLeadListFilters(fakeQuery(), { usaListaFria: true, usaLeiDoErp: erp, filterClassificacao: ABA_LISTA_FRIA });
      expect(calls).toEqual(["not:lista_fria_busca_id:is:null"]);
    }
  });

  it("sem a flag a aba Lista fria não recorta nada (e não vira eq:classificacao)", () => {
    const { calls } = applyLeadListFilters(fakeQuery(), { usaListaFria: false, usaLeiDoErp: true, filterClassificacao: ABA_LISTA_FRIA });
    expect(calls).toEqual([]);
  });
});

describe("applyLeadListFilters — agenda do cliente", () => {
  it("Agendados filtra pela coluna computada tem_agenda = true", () => {
    expect(applyLeadListFilters(fakeQuery(), { filterAgenda: "com" }).calls).toEqual(["eq:tem_agenda:true"]);
  });

  it("Não agendados filtra por tem_agenda = false", () => {
    expect(applyLeadListFilters(fakeQuery(), { filterAgenda: "sem" }).calls).toEqual(["eq:tem_agenda:false"]);
  });

  it("Todos e ausente não tocam na coluna (front novo, banco velho segue de pé)", () => {
    expect(applyLeadListFilters(fakeQuery(), { filterAgenda: "all" }).calls).toEqual([]);
    expect(applyLeadListFilters(fakeQuery(), {}).calls).toEqual([]);
  });

  it("compõe com os outros recortes sem trocar nada deles", () => {
    const { calls } = applyLeadListFilters(fakeQuery(), { filterUf: "SC", filterAgenda: "sem", filterOrigin: "meta_ads" });
    expect(calls).toEqual(["eq:origin:meta_ads", "eq:uf:SC", "eq:tem_agenda:false"]);
  });
});

describe("applyLeadListFilters — aba de filtros da Ficha do Parceiro", () => {
  it("sem recorte não referencia nenhuma coluna nova (banco velho segue funcionando)", () => {
    const q = applyLeadListFilters(fakeQuery(), {
      filterSituacao: [], filterCidades: [], filterTagIds: [], filterNegocios: "all", filterTelefone: "all",
    });
    expect(q.calls).toEqual([]);
  });

  it("situação filtra pela coluna calculada; código fora da lista não entra", () => {
    const q = applyLeadListFilters(fakeQuery(), { filterSituacao: ["0", "-", "9", "x),id.not.is.null"] });
    expect(q.calls).toEqual(["in:lead_erp_situacao:0|-"]);
  });

  it("só situação inválida = sem filtro, não lista vazia", () => {
    expect(applyLeadListFilters(fakeQuery(), { filterSituacao: ["9"] }).calls).toEqual([]);
  });

  it("cidade tira aspas e barras e descarta vazio", () => {
    const q = applyLeadListFilters(fakeQuery(), { filterCidades: ['SÃO "PAULO"', "  ", "CAMPINAS\\"] });
    expect(q.calls).toEqual(["in:lead_erp_cidade:SÃO PAULO|CAMPINAS"]);
  });

  it("etiquetas: qualquer uma (overlap), só uuid", () => {
    const q = applyLeadListFilters(fakeQuery(), { filterTagIds: [MEMBER, "nao-e-uuid", "1,2"] });
    expect(q.calls).toEqual([`ov:lead_tag_ids:${MEMBER}`]);
  });

  it.each([
    ["aberto", ["gt:lead_negocios_abertos:0"]],
    ["sem-aberto", ["eq:lead_negocios_abertos:0"]],
    ["varios", ["gt:lead_negocios_total:1"]],
    ["nenhum", ["eq:lead_negocios_total:0"]],
  ] as const)("negócios '%s'", (valor, esperado) => {
    expect(applyLeadListFilters(fakeQuery(), { filterNegocios: valor }).calls).toEqual(esperado);
  });

  it("telefone com/sem usa a coluna real; vazio conta como sem", () => {
    expect(applyLeadListFilters(fakeQuery(), { filterTelefone: "com" }).calls)
      .toEqual(["not:phone:is:null", "neq:phone:"]);
    expect(applyLeadListFilters(fakeQuery(), { filterTelefone: "sem" }).calls)
      .toEqual(["or:phone.is.null,phone.eq."]);
  });

  it("combina com os filtros que já existiam", () => {
    const q = applyLeadListFilters(fakeQuery(), { filterOrigin: "indicacao", filterAgenda: "sem", filterNegocios: "aberto" });
    expect(q.calls).toEqual(["eq:origin:indicacao", "eq:tem_agenda:false", "gt:lead_negocios_abertos:0"]);
  });
});
