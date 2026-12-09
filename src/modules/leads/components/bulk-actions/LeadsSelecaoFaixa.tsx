import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatarQuantidade } from "../../lib/selecao-do-filtro";
import type { EstadoSelecaoDoFiltro } from "../../hooks/useSelecionarTodosDoFiltro";

export interface LeadsSelecaoFaixaProps {
  /** Quantos clientes a página mostra. */
  naPagina: number;
  /** A página inteira está marcada? */
  paginaInteiraMarcada: boolean;
  /** Pode haver mais clientes no filtro do que a página mostra? */
  podeHaverMais: boolean;
  /** Total marcado agora (a seleção inteira, de todas as páginas). */
  totalSelecionado: number;
  /** Selecionou o filtro inteiro: `n` clientes, e `truncado` se passou do teto. */
  filtroInteiro: { truncado: boolean; max: number } | null;
  leitura: EstadoSelecaoDoFiltro;
  onSelecionarTodos: () => void;
  onCancelar: () => void;
  onLimpar: () => void;
}

/**
 * Faixa de seleção da lista de leads (padrão do Gmail).
 *
 * Marcar o cabeçalho marca a PÁGINA; a faixa oferece ir além: "selecionar todos
 * os que batem com os filtros". Só aparece quando faz diferença — página inteira
 * marcada e possibilidade de haver mais — ou enquanto lê, ou depois de ler.
 */
export function LeadsSelecaoFaixa({
  naPagina, paginaInteiraMarcada, podeHaverMais, totalSelecionado, filtroInteiro,
  leitura, onSelecionarTodos, onCancelar, onLimpar,
}: LeadsSelecaoFaixaProps) {
  let conteudo: React.ReactNode = null;

  if (leitura.fase === "lendo") {
    conteudo = (
      <>
        <span className="flex items-center gap-2">
          <Loader2 aria-hidden className="size-3.5 animate-spin" />
          Buscando todos os clientes do filtro… {formatarQuantidade(leitura.lidos)} encontrados
        </span>
        <Button type="button" variant="ghost" size="sm" onClick={onCancelar}>Cancelar</Button>
      </>
    );
  } else if (leitura.fase === "erro") {
    conteudo = (
      <>
        <span className="text-destructive">Não foi possível selecionar todos: {leitura.mensagem}</span>
        <Button type="button" variant="ghost" size="sm" onClick={onSelecionarTodos}>Tentar de novo</Button>
      </>
    );
  } else if (filtroInteiro) {
    conteudo = (
      <>
        <span>
          {filtroInteiro.truncado
            ? <>Selecionados os primeiros <strong>{formatarQuantidade(totalSelecionado)}</strong> clientes: o filtro tem mais que o limite de {formatarQuantidade(filtroInteiro.max)}. Refine os filtros para pegar o restante.</>
            : <>Todos os <strong>{formatarQuantidade(totalSelecionado)}</strong> clientes que batem com os filtros estão selecionados.</>}
        </span>
        <Button type="button" variant="ghost" size="sm" onClick={onLimpar}>Limpar seleção</Button>
      </>
    );
  } else if (paginaInteiraMarcada && podeHaverMais && naPagina > 0) {
    conteudo = (
      <>
        <span>
          {totalSelecionado === naPagina
            ? <>Os <strong>{formatarQuantidade(naPagina)}</strong> clientes desta página estão selecionados.</>
            : <><strong>{formatarQuantidade(totalSelecionado)}</strong> clientes selecionados.</>}
        </span>
        <Button type="button" variant="ghost" size="sm" onClick={onSelecionarTodos}>
          Selecionar todos os que batem com os filtros
        </Button>
      </>
    );
  }

  if (!conteudo) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="leads-selecao-faixa"
      className="flex flex-wrap items-center justify-between gap-2 rounded-card border border-card-border bg-card px-4 py-2 text-xs text-foreground shadow-relevo"
    >
      {conteudo}
    </div>
  );
}
