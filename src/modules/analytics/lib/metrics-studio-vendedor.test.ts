import { describe, expect, it } from "vitest";
import { ENGINE_BY_ID, ENGINE_METRICS, type EngineMetric } from "./metrics-studio-engine-map";
import { filtrosComVendedor, MEDIDAS_SEM_FILTRO_DE_VENDEDOR, respeitaFiltroDeVendedor } from "./metrics-studio-vendedor";

const metrica = (id: string) => {
  const m = ENGINE_BY_ID.get(id);
  if (!m) throw new Error(`métrica ${id} fora do catálogo`);
  return m;
};

describe("filtro de vendedor do Estúdio", () => {
  it.each([
    "receita", "num_vendas", "leads_criados", "reunioes_marcadas", "leads_avaliados", "boas_avaliacoes", "valor_em_aberto", "negocios_perdidos",
    // Ensinadas ao banco em 20280219000500
    "negocios_abertos", "negocios_por_etapa", "leads_na_etapa", "tempo_medio_etapa", "tempo_resposta_equipe",
    "clientes_sem_resposta", "disparos_entregues", "ganho_perda",
  ])(
    "%s recebe member_id",
    (id) => {
      expect(filtrosComVendedor(metrica(id), "membro-1")).toEqual({ member_id: "membro-1" });
    },
  );

  it("leads_sem_responsavel NÃO recebe member_id (sem dono por vendedor é contradição) e a tela precisa avisar", () => {
    const m = metrica("leads_sem_responsavel");
    expect(respeitaFiltroDeVendedor(m)).toBe(false);
    expect(filtrosComVendedor(m, "membro-1")).toBe(m.filtrosFixos);
  });

  it("razão e árvore só filtram quando TODOS os operandos filtram", () => {
    expect(respeitaFiltroDeVendedor(metrica("ticket_medio"))).toBe(true); // receita ÷ vendas
    expect(respeitaFiltroDeVendedor(metrica("taxa_conversao_negocio"))).toBe(true); // vendas ÷ negócios abertos
    expect(respeitaFiltroDeVendedor(metrica("taxa_qualidade"))).toBe(true); // boas ÷ avaliados
  });

  it("leads_criados e as razões que a usam filtram (filtro canônico em prod desde 20280219001000)", () => {
    expect(respeitaFiltroDeVendedor(metrica("leads_criados"))).toBe(true);
    expect(respeitaFiltroDeVendedor(metrica("taxa_conversao"))).toBe(true); // vendas ÷ leads
    expect(respeitaFiltroDeVendedor(metrica("negocios_por_lead"))).toBe(true); // árvore: abertos ÷ leads
  });

  it("a regra de herança continua valendo: um operando sem filtro derruba a razão toda", () => {
    const comOperandoSemFiltro: EngineMetric = {
      ...metrica("taxa_conversao"),
      measureRef: { kind: "ratio", num: "num_vendas", den: "leads_sem_responsavel" },
    };
    // vendas do vendedor ÷ leads de ninguém: número plausível e errado
    expect(respeitaFiltroDeVendedor(comOperandoSemFiltro)).toBe(false);
  });

  it("sem vendedor devolve os filtros fixos intactos", () => {
    const m = metrica("receita");
    expect(filtrosComVendedor(m, null)).toBe(m.filtrosFixos);
  });

  it("preserva os filtros fixos da métrica ao somar o vendedor", () => {
    const m: EngineMetric = { ...metrica("receita"), filtrosFixos: { pipeline_id: "funil-1" } };
    expect(filtrosComVendedor(m, "membro-1")).toEqual({ pipeline_id: "funil-1", member_id: "membro-1" });
  });

  it("personalizada (operandos invisíveis ao front) não promete filtro", () => {
    const personalizada: EngineMetric = { ...metrica("receita"), measureRef: { kind: "custom", id: "x" } as unknown as EngineMetric["measureRef"] };
    expect(respeitaFiltroDeVendedor(personalizada)).toBe(false);
  });

  it("toda medida marcada como sem filtro existe no catálogo de fábrica", () => {
    const conhecidas = new Set(ENGINE_METRICS.flatMap((m) => (m.measureRef.kind === "leaf" ? [m.measureRef.id] : [])));
    for (const id of MEDIDAS_SEM_FILTRO_DE_VENDEDOR) expect(conhecidas.has(id)).toBe(true);
  });
});
