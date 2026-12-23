/**
 * "Sem agenda" do Comando — regras puras, sem React.
 *
 * A Agenda do Comando só lista o que EXISTE (reunião, mensagem, próximo
 * contato). Quem não tem nada marcado não aparece nela, e é justamente quem
 * precisa de um próximo passo. Esta lista é o espelho: os CLIENTES da
 * organização sem nenhum compromisso aberto.
 *
 * "Sem agenda" é a coluna computada `leads.tem_agenda = false` (migration
 * 20280206000000) — a mesma regra do filtro "Não agendados" da Ficha do
 * Parceiro. Não há segunda definição aqui.
 */
import type { LeadListFilterValues } from "@/modules/leads/lib/lead-list-filters";

/** Linhas por página: a lista é de milhares de clientes, nunca de uma vez. */
export const PAGINA_SEM_AGENDA = 50;

export interface EntradaSemAgenda {
  /** Texto digitado na busca; vazio = sem busca. */
  busca: string;
  /**
   * `team_members.id` de quem olha, quando a visão é "Meus". `null` = a org
   * inteira (admin em "Todos"). É o Dono da conta que a lista de leads mostra.
   */
  donoId: string | null;
  /** A org classifica por cadastro no ERP (Café Jurerê)? */
  usaCadastroErpCafeJurere: boolean;
  /** A org tem a lei do ERP (integração feita)? */
  usaLeiDoErp: boolean;
}

/**
 * Filtros da lista, no formato da fonte única `applyLeadListFilters` — o mesmo
 * que a página de leads usa, para "cliente" querer dizer a mesma coisa nas duas.
 * A gaveta "cliente" vem da lei da org (ERP, Café Jurerê ou Relação); lead,
 * perdido e indefinido não entram: quem ainda não comprou não é "cliente sem
 * próximo passo", é funil.
 */
export function filtrosSemAgenda(e: EntradaSemAgenda): LeadListFilterValues {
  return {
    searchQuery: e.busca.trim(),
    filterAgenda: "sem",
    filterClassificacao: "cliente",
    usaCadastroErpCafeJurere: e.usaCadastroErpCafeJurere,
    usaLeiDoErp: e.usaLeiDoErp,
    filterResponsible: e.donoId ?? "all",
  };
}

/**
 * `1–50 de 12.289`. Enquanto o total não chegou (`null`), só a faixa da página:
 * o total é uma consulta à parte, para a lista não esperar por ele.
 */
export function rotuloDaPagina(pagina: number, tamanho: number, total: number | null, naPagina = tamanho): string {
  if (total === null) {
    if (naPagina === 0) return "0";
    const de = pagina * tamanho + 1;
    return `${de.toLocaleString("pt-BR")}–${(de + naPagina - 1).toLocaleString("pt-BR")} de …`;
  }
  if (total === 0) return "0";
  const de = pagina * tamanho + 1;
  const ate = Math.min(total, (pagina + 1) * tamanho);
  return `${de.toLocaleString("pt-BR")}–${ate.toLocaleString("pt-BR")} de ${total.toLocaleString("pt-BR")}`;
}

/**
 * A página seguinte existe? Com o total, compara com ele. Sem o total, uma
 * página CHEIA é indício de que há mais (a seguinte, se vazia, é tratada pela
 * lista); uma incompleta é a última.
 */
export function temProximaPagina(pagina: number, tamanho: number, total: number | null, naPagina = tamanho): boolean {
  if (total === null) return naPagina >= tamanho;
  return (pagina + 1) * tamanho < total;
}
