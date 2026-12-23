import { describe, expect, it } from "vitest";
import { applyLeadListFilters } from "@/modules/leads/lib/lead-list-filters";
import { PAGINA_SEM_AGENDA, filtrosSemAgenda, rotuloDaPagina, temProximaPagina } from "./clientes-sem-agenda";

const base = { busca: "", donoId: null, usaCadastroErpCafeJurere: false, usaLeiDoErp: false };

/** Duble do builder do PostgREST: registra as chamadas, não vai à rede. */
function registra(filtros: ReturnType<typeof filtrosSemAgenda>) {
  const calls: string[] = [];
  const q: Record<string, (...a: unknown[]) => unknown> = {};
  for (const m of ["eq", "is", "not", "gte", "lte", "or"]) {
    q[m] = (...a: unknown[]) => {
      calls.push(`${m}:${a.join(":")}`);
      return q;
    };
  }
  applyLeadListFilters(q, filtros);
  return calls;
}

describe("filtrosSemAgenda", () => {
  it("é a regra do filtro Não agendados da ficha: tem_agenda = false", () => {
    expect(registra(filtrosSemAgenda(base))).toContain("eq:tem_agenda:false");
  });

  it("só clientes: a gaveta vem da lei da org (Relação, ERP ou Café Jurerê)", () => {
    expect(registra(filtrosSemAgenda(base))).toContain("eq:relacao_negocios:cliente");
    expect(registra(filtrosSemAgenda({ ...base, usaLeiDoErp: true }))).toContain("eq:classificacao:cliente");
    expect(registra(filtrosSemAgenda({ ...base, usaCadastroErpCafeJurere: true }))).toEqual(
      expect.arrayContaining(["eq:visivel_lista_cafe_jurere:true", "eq:classificacao_cafe_jurere:cliente"]),
    );
  });

  it("'Meus' recorta pelo dono da conta; a org inteira não recorta dono", () => {
    const dono = "6030520a-2ca7-477d-be89-55758e2cd808";
    expect(registra(filtrosSemAgenda({ ...base, donoId: dono })).some((c) => c.startsWith("or:") && c.includes(dono))).toBe(true);
    expect(registra(filtrosSemAgenda(base)).some((c) => c.startsWith("or:"))).toBe(false);
  });

  it("a busca entra aparada, e vazia não recorta", () => {
    expect(filtrosSemAgenda({ ...base, busca: "  padaria " }).searchQuery).toBe("padaria");
    expect(registra(filtrosSemAgenda({ ...base, busca: "   " })).some((c) => c.startsWith("or:"))).toBe(false);
  });
});

describe("paginação", () => {
  it("rotula a faixa em pt-BR", () => {
    expect(rotuloDaPagina(0, PAGINA_SEM_AGENDA, 12289)).toBe("1–50 de 12.289");
    expect(rotuloDaPagina(245, PAGINA_SEM_AGENDA, 12289)).toBe("12.251–12.289 de 12.289");
    expect(rotuloDaPagina(0, PAGINA_SEM_AGENDA, 0)).toBe("0");
  });

  it("sem o total (ainda não chegou): mostra a faixa da página e 'de …'", () => {
    expect(rotuloDaPagina(0, PAGINA_SEM_AGENDA, null, 50)).toBe("1–50 de …");
    expect(rotuloDaPagina(2, PAGINA_SEM_AGENDA, null, 7)).toBe("101–107 de …");
    expect(rotuloDaPagina(0, PAGINA_SEM_AGENDA, null, 0)).toBe("0");
  });

  it("sem o total, página cheia indica que há mais; incompleta é a última", () => {
    expect(temProximaPagina(0, 50, null, 50)).toBe(true);
    expect(temProximaPagina(3, 50, null, 12)).toBe(false);
  });

  it("só há próxima enquanto sobra cliente", () => {
    expect(temProximaPagina(0, 50, 50)).toBe(false);
    expect(temProximaPagina(0, 50, 51)).toBe(true);
    expect(temProximaPagina(1, 50, 100)).toBe(false);
  });
});
