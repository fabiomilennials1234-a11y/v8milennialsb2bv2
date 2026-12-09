/**
 * "Selecionar todos os que batem com os filtros" — leitura dos ids, sem React.
 *
 * A contagem da lista tem teto de 1.000 (`LEADS_COUNT_CAP`) de propósito, então
 * ela não diz quantos clientes o filtro pega. Os ids vêm por CURSOR (`id` maior
 * que o último), em páginas do tamanho do `max-rows` do PostgREST (1.000): sem
 * OFFSET que cresce a cada página, e sem depender de a ordem da lista (que
 * muda com o clique no cabeçalho) ser estável.
 *
 * Para na PÁGINA VAZIA, e não na curta: se o servidor devolver menos que o
 * pedido por qualquer motivo, a seleção não pode virar parcial em silêncio.
 */

/** Tamanho da página de ids. Igual ao `max-rows` de prod; ver `lib/capped-count`. */
export const PAGINA_IDS = 1000;

/**
 * Teto da seleção por filtro. Acima disso a leitura para e avisa: os ids viajam
 * numa chamada de RPC e moram na memória da aba, e uma ação em massa sobre
 * dezenas de milhares de clientes de uma vez precisa de outro desenho.
 */
export const MAX_SELECAO_FILTRO = 20_000;

export interface ResultadoSelecaoDoFiltro {
  ids: string[];
  /** `true` = o filtro tem MAIS do que `max`; `ids` traz só os primeiros. */
  truncado: boolean;
}

type PaginaDeIds = PromiseLike<{ data: Array<{ id: string }> | null; error: { message: string } | null }>;

export interface OpcoesLeituraDeIds {
  max?: number;
  onProgresso?: (lidos: number) => void;
  sinal?: AbortSignal;
}

export async function lerTodosOsIds(
  buscarPagina: (depoisDe: string | null) => PaginaDeIds,
  { max = MAX_SELECAO_FILTRO, onProgresso, sinal }: OpcoesLeituraDeIds = {},
): Promise<ResultadoSelecaoDoFiltro> {
  const ids: string[] = [];
  const vistos = new Set<string>();
  let cursor: string | null = null;

  for (;;) {
    if (sinal?.aborted) throw new DOMException("Seleção cancelada.", "AbortError");
    const { data, error } = await buscarPagina(cursor);
    if (error) throw new Error(error.message);
    if (!data?.length) return { ids, truncado: false };

    for (const linha of data) {
      if (vistos.has(linha.id)) continue;
      vistos.add(linha.id);
      ids.push(linha.id);
    }
    onProgresso?.(Math.min(ids.length, max));

    if (ids.length > max) return { ids: ids.slice(0, max), truncado: true };
    cursor = data[data.length - 1].id;
  }
}

/** `12.289` — o número que a faixa mostra. */
export function formatarQuantidade(n: number): string {
  return n.toLocaleString("pt-BR");
}
