import { useState, useRef, useEffect, useCallback } from "react";
import {
  DndContext,
  DragOverlay,
  rectIntersection,
  PointerSensor,
  useSensor,
  useSensors,
  DragStartEvent,
  DragEndEvent,
  DragOverEvent,
  useDroppable,
} from "@dnd-kit/core";
import {
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { DraggableItem, StageRole } from "@/contracts/pipe";
import { motion, useReducedMotion } from "framer-motion";
import {
  Plus,
  MoreHorizontal,
  Trash2,
  FileDown,
  ListChecks,
  Loader2,
  ArrowUpDown,
  Check,
  CalendarClock,
  CalendarCheck,
  Trophy,
  CircleX,
  ChevronsLeft,
  ChevronsRight,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import {
  COLUMN_SORT_OPTIONS,
  DEFAULT_COLUMN_SORT,
  sortColumnItems,
  type ColumnSortKey,
} from "@/modules/pipelines/lib/column-sort";
import {
  partitionClosedOutcomes,
  type ClosedGroupingAccessors,
  type ClosedMonthSummary,
  type ClosedOutcome,
} from "@/modules/pipelines/lib/closed-outcome-groups";
import { ClosedOutcomeStack } from "./ClosedOutcomeStack";

// `DraggableItem` tem definição canônica em contracts (quebra import direto
// leads→pipelines). Re-exportado para manter a API pública inalterada.
export type { DraggableItem };

export interface KanbanColumn<T extends DraggableItem> {
  id: string;
  title: string;
  color: string;
  /** Papel da etapa — ícone no cabeçalho e fundo das colunas de desfecho. */
  role?: StageRole | null;
  /**
   * Etapa em que o card passa por automação, sem atendimento humano: ganha a
   * borda azulada e o botão de minimizar. Só chega ligada quando a org ativou
   * a flag; sem a flag o campo vem ausente e a coluna é a de sempre.
   */
  automatica?: boolean;
  items: T[];
  totalCount?: number;
  hasMore?: boolean;
  isFetchingMore?: boolean;
  onLoadMore?: () => void;
  /**
   * Resumo do servidor dos encerrados DESTA etapa, por desfecho e mês. Com ele
   * a pilha de Ganhos/Perdidos conta a etapa inteira; `null`/ausente = conta o
   * que a coluna carregou e se declara parcial. Ver `closed-outcome-groups`.
   */
  closedSummary?: readonly ClosedMonthSummary[] | null;
}

interface DraggableKanbanBoardProps<T extends DraggableItem> {
  columns: KanbanColumn<T>[];
  onStatusChange: (itemId: string, newStatus: string) => void;
  renderCard: (item: T, isDragging?: boolean) => React.ReactNode;
  columnClassName?: string;
  renderColumnFooter?: (column: KanbanColumn<T>) => React.ReactNode;
  /** Renders extra content in the column header (e.g. workflow badge) */
  renderColumnExtra?: (column: KanbanColumn<T>) => React.ReactNode;
  /** When provided, the column header three-dots menu shows "Excluir todos os leads desta etapa" */
  onDeleteAllLeads?: (stageId: string, stageTitle: string) => void;
  /** When provided, the column header three-dots menu shows "Exportar leads desta etapa" */
  onExportStage?: (stageId: string, stageTitle: string) => void;
  /**
   * Presente = o menu da coluna oferece "Selecionar todos desta etapa": marca a
   * etapa INTEIRA, inclusive o que a paginação ainda não carregou. Quem chama
   * busca os ids; o board só dispara e mostra o carregamento.
   */
  onSelectAllStage?: (stageId: string) => void;
  /** Coluna cuja seleção completa está sendo buscada — item desabilitado e girando. */
  selectingStageId?: string | null;
  /** Quando fornecido, cada coluna ganha o rodapé "+ Novo negócio" da etapa. */
  onCreateInColumn?: (stageId: string, stageTitle: string) => void;
  /** When true, drag-and-drop is disabled (permission denied) */
  disabled?: boolean;
  /**
   * Empilha os cards encerrados (ganhos e perdidos) de cada coluna num grupo
   * por desfecho, subdividido por mês. Sem os acessores, a coluna é uma lista
   * plana como sempre foi. Ver `closed-outcome-groups`.
   */
  closedGrouping?: ClosedGroupingAccessors<T>;
  /**
   * Card que precisa ESTAR À VISTA ("Ir para o negócio"): se ele é encerrado e
   * mora numa pilha recolhida, o board abre o grupo e o mês dele — uma vez por
   * id (quem recolher depois, recolheu). Card aberto não precisa de nada.
   */
  revelarId?: string | null;
  /**
   * Teclado no card: Enter/Espaço abrem o negócio, o contorno de foco é
   * desenhado por dentro (legível nos dois temas) e o leitor de tela recebe as
   * instruções em português. Piloto do "Ir para o negócio": desligado, o board
   * fica exatamente como era.
   */
  tecladoAbreCard?: boolean;
  /** Ids (stage_key) das colunas automáticas minimizadas. Ausente = nenhuma. */
  minimizadas?: ReadonlySet<string>;
  /** Presente = as colunas `automatica` mostram o botão de minimizar. */
  onAlternarMinimizada?: (stageKey: string) => void;
}

/**
 * Instruções do leitor de tela no card arrastável (com `tecladoAbreCard`). As
 * padrão do dnd-kit são em inglês e prometem arrasto por teclado, que este
 * board não tem. Sem permissão de mover, só a parte que vale.
 */
const INSTRUCOES_DO_LEITOR = {
  draggable: "Enter abre o negócio. Para mudar de etapa, arraste com o mouse ou use o menu do card.",
};
const INSTRUCOES_SO_ABRIR = { draggable: "Enter abre o negócio." };

/**
 * Aviso de que a ordenação só alcança o que já foi carregado.
 *
 * Sem ele, "Ordenar por valor" numa etapa com 100 cards mostraria o maior dos
 * 20 primeiros como se fosse o maior da etapa — o mesmo tipo de meia-verdade
 * que faz a soma por coluna errar acima de 20 cards.
 */
function PartialSortNotice() {
  return (
    <p className="mx-2.5 mb-1.5 shrink-0 text-[10.5px] leading-tight text-muted-foreground/80">
      Ordena os cards já carregados — role até o fim pra incluir o resto.
    </p>
  );
}

/** Ícone por papel; etapa aberta fica com o quadradinho da cor dela. */
const ROLE_ICON: Partial<Record<StageRole, { icon: LucideIcon; label: string; className: string }>> = {
  meeting_booked: { icon: CalendarClock, label: "Etapa de reunião marcada", className: "text-foreground/70" },
  meeting_held: { icon: CalendarCheck, label: "Etapa de reunião realizada", className: "text-foreground/70" },
  won: { icon: Trophy, label: "Etapa de ganho", className: "text-success-strong" },
  lost: { icon: CircleX, label: "Etapa de perda", className: "text-destructive" },
};

function DroppableColumn<T extends DraggableItem>({
  column,
  children,
  className,
  renderColumnFooter,
  renderColumnExtra,
  onDeleteAllLeads,
  onExportStage,
  onSelectAllStage,
  selectingStageId,
  onCreateInColumn,
  sortKey,
  onSortChange,
  autoLoadMore = true,
  minimizada = false,
  onAlternarMinimizada,
}: {
  column: KanbanColumn<T>;
  children: React.ReactNode;
  className?: string;
  renderColumnFooter?: (column: KanbanColumn<T>) => React.ReactNode;
  renderColumnExtra?: (column: KanbanColumn<T>) => React.ReactNode;
  onDeleteAllLeads?: (stageId: string, stageTitle: string) => void;
  onExportStage?: (stageId: string, stageTitle: string) => void;
  onSelectAllStage?: (stageId: string) => void;
  selectingStageId?: string | null;
  onCreateInColumn?: (stageId: string, stageTitle: string) => void;
  sortKey?: ColumnSortKey;
  onSortChange?: (stageId: string, sortKey: ColumnSortKey) => void;
  /**
   * `false` troca o carregamento por rolagem por um botão. Com cards
   * empilhados a coluna encolhe, o sentinela fica sempre visível e carregaria
   * página atrás de página até o fim da etapa sem ninguém pedir.
   */
  autoLoadMore?: boolean;
  minimizada?: boolean;
  onAlternarMinimizada?: (stageKey: string) => void;
}) {
  const { setNodeRef, isOver } = useDroppable({
    id: column.id,
  });
  const reduzido = useReducedMotion();
  const recolhivel = !!column.automatica && !!onAlternarMinimizada;
  const recolhida = recolhivel && minimizada;
  // Etapa automática: borda azulada nos dois temas. Etapa humana não muda.
  const bordaAutomatica = recolhivel && "border-sky-500/70 dark:border-sky-400/60";

  if (recolhida) {
    // A coluna continua sendo alvo de soltar: arrastar um card até o trilho
    // move o card para a etapa, igual à coluna aberta.
    return (
      <motion.div
        ref={setNodeRef}
        data-stage={column.id}
        data-minimizada="true"
        className={cn(
          "kanban-column flex w-[52px] shrink-0 flex-col overflow-hidden rounded-card border bg-sunken p-0",
          "transition-[background-color,box-shadow] duration-200",
          bordaAutomatica || "border-border/60",
          isOver && "bg-primary-soft/50 ring-2 ring-primary/60",
        )}
      >
        <button
          type="button"
          onClick={() => onAlternarMinimizada?.(column.id)}
          aria-label={`Expandir etapa ${column.title}`}
          aria-expanded={false}
          title={`Expandir ${column.title}`}
          className="flex h-full min-h-[140px] w-full flex-col items-center gap-3 px-1 py-3 text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ChevronsRight className="size-4 shrink-0" aria-hidden />
          <span className="inline-grid h-5 min-w-5 shrink-0 place-items-center rounded-full bg-card px-1.5 text-[10.5px] font-extrabold tabular-nums text-foreground shadow-relevo">
            {column.totalCount ?? column.items.length}
          </span>
          <span className="text-xs font-extrabold tracking-[-0.01em] text-foreground [writing-mode:vertical-rl]">
            {column.title}
          </span>
        </button>
      </motion.div>
    );
  }

  return (
    <motion.div
      ref={setNodeRef}
      initial={reduzido ? false : { opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.3 }}
      data-stage={column.id}
      className={cn(
        // Coluna é superfície própria (protótipo `.specs/mockups/funis-redesign/`):
        // o board deixa de ser fundo liso e cada etapa ganha contorno, o que dá
        // alvo visível pro arrasto e separa etapa cheia de etapa vazia.
        // `p-0` anula o `p-4` que `.kanban-column` aplica no CSS global. O
        // recheio agora é por faixa (cabeçalho `px-3`, corpo `px-2.5`); somados
        // davam 26px de cada lado e o card caía pra 240px dentro de 292px.
        //
        // V5: a coluna é uma raia AFUNDADA (`bg-sunken`) — um degrau entre a
        // bancada e o cartão, nos dois temas — e os cards brancos de bento
        // assentam sobre ela. Raio de cartão, contorno fino; o alvo do arrasto
        // acende em ouro suave.
        //
        // V5 (mockup): 272 px de piso e cresce para dividir a largura quando
        // há poucas etapas (`flex-[1_0_272px]`, teto de 380 px). Ganho e perda
        // ganham fundo tintado — o desfecho se lê de longe.
        "kanban-column flex min-w-[272px] max-w-[380px] flex-[1_0_272px] flex-col p-0",
        "overflow-hidden rounded-card border transition-[background-color,box-shadow] duration-200",
        bordaAutomatica || "border-border/60",
        column.role === "won" ? "bg-success/[.07]" : column.role === "lost" ? "bg-destructive/[.06]" : "bg-sunken",
        isOver && "bg-primary-soft/50 ring-2 ring-primary/60",
        className
      )}
    >
      <div className="flex shrink-0 items-center gap-2 px-3.5 pb-2.5 pt-3">
        {(() => {
          const role = column.role ? ROLE_ICON[column.role] : undefined;
          if (role) {
            const Icon = role.icon;
            return <Icon className={cn("size-4 shrink-0", role.className)} aria-label={role.label} />;
          }
          return (
            <span
              className="size-2 shrink-0 rounded-[3px]"
              style={{ backgroundColor: column.color }}
              aria-hidden
            />
          );
        })()}
        <h3 className="truncate text-xs font-extrabold tracking-[-0.01em]">
          {column.title}
        </h3>
        <span className="inline-grid h-5 min-w-5 shrink-0 place-items-center rounded-full bg-card px-1.5 text-[10.5px] font-extrabold tabular-nums text-foreground shadow-relevo">
          {column.totalCount ?? column.items.length}
        </span>
        {renderColumnExtra && renderColumnExtra(column)}
        <div className="ml-auto flex items-center gap-1">
          {recolhivel && (
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7 rounded-lg p-0 text-muted-foreground hover:text-foreground"
              onClick={(e) => {
                e.stopPropagation();
                onAlternarMinimizada?.(column.id);
              }}
              aria-label={`Minimizar etapa ${column.title}`}
              aria-expanded
              title="Minimizar etapa"
            >
              <ChevronsLeft />
            </Button>
          )}
          {(onSelectAllStage || onExportStage || onDeleteAllLeads || onSortChange) ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild onClick={(e) => e.stopPropagation()}>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7 rounded-lg p-0 text-muted-foreground hover:text-foreground"
                  aria-label={`Ações da etapa ${column.title}`}
                >
                  <MoreHorizontal />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {onSortChange && (
                  <>
                    <DropdownMenuSub>
                      <DropdownMenuSubTrigger>
                        <ArrowUpDown className="w-4 h-4 mr-2" />
                        Ordenar por
                      </DropdownMenuSubTrigger>
                      <DropdownMenuSubContent>
                        {COLUMN_SORT_OPTIONS.map((opt) => (
                          <DropdownMenuItem
                            key={opt.key}
                            onClick={(e) => {
                              e.stopPropagation();
                              onSortChange(column.id, opt.key);
                            }}
                          >
                            <Check
                              className={cn(
                                "w-4 h-4 mr-2",
                                sortKey === opt.key ? "opacity-100" : "opacity-0",
                              )}
                            />
                            {opt.label}
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuSubContent>
                    </DropdownMenuSub>
                    <DropdownMenuSeparator />
                  </>
                )}
                {onSelectAllStage && (
                  <DropdownMenuItem
                    disabled={selectingStageId === column.id}
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelectAllStage(column.id);
                    }}
                  >
                    {selectingStageId === column.id ? (
                      <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                    ) : (
                      <ListChecks className="w-4 h-4 mr-2" />
                    )}
                    Selecionar todos desta etapa
                  </DropdownMenuItem>
                )}
                {onExportStage && (
                  <DropdownMenuItem
                    onClick={(e) => {
                      e.stopPropagation();
                      onExportStage(column.id, column.title);
                    }}
                  >
                    <FileDown className="w-4 h-4 mr-2" />
                    Exportar leads desta etapa
                  </DropdownMenuItem>
                )}
                {onDeleteAllLeads && (
                  <DropdownMenuItem
                    className="text-destructive focus:text-destructive"
                    onClick={(e) => {
                      e.stopPropagation();
                      onDeleteAllLeads(column.id, column.title);
                    }}
                  >
                    <Trash2 className="w-4 h-4 mr-2" />
                    Mover todos para lixeira
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : (
            <button className="rounded-lg p-1.5 transition-colors hover:bg-card">
              <MoreHorizontal className="h-4 w-4 text-muted-foreground" />
            </button>
          )}
        </div>
      </div>

      {renderColumnFooter && renderColumnFooter(column)}

      {sortKey && sortKey !== DEFAULT_COLUMN_SORT && column.hasMore && <PartialSortNotice />}

      <div data-corpo-coluna className="min-h-[100px] flex-1 space-y-2.5 overflow-y-auto px-2.5 pb-2.5">
        {children}
        {column.hasMore && column.onLoadMore && (autoLoadMore ? (
          <LoadMoreSentinel onLoadMore={column.onLoadMore} isFetching={column.isFetchingMore ?? false} />
        ) : (
          <LoadMoreButton
            onLoadMore={column.onLoadMore}
            isFetching={column.isFetchingMore ?? false}
            remaining={column.totalCount !== undefined ? column.totalCount - column.items.length : null}
          />
        ))}
        {!column.hasMore && column.isFetchingMore && (
          <div className="flex justify-center py-2">
            <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" />
          </div>
        )}
      </div>

      {/* Criar direto na etapa. Substitui o "+" que existia no cabeçalho e não
          tinha handler nenhum — afordância que prometia e não fazia. */}
      {onCreateInColumn && (
        <button
          type="button"
          onClick={() => onCreateInColumn(column.id, column.title)}
          data-testid={`column-create-${column.id}`}
          aria-label={`Adicionar em ${column.title}`}
          title={`Adicionar em ${column.title}`}
          className={cn(
            "mx-2.5 mb-2.5 flex min-h-[44px] shrink-0 items-center justify-center",
            "rounded-2xl border-[1.5px] border-dashed border-border text-muted-foreground",
            "transition-colors duration-150 hover:border-primary/60 hover:bg-card hover:text-foreground",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          )}
        >
          <Plus className="size-4" aria-hidden />
        </button>
      )}
    </motion.div>
  );
}

function SortableCard<T extends DraggableItem>({
  item,
  renderCard,
  tecladoAbreCard = false,
}: {
  item: T;
  renderCard: (item: T, isDragging?: boolean) => React.ReactNode;
  /** Ver `DraggableKanbanBoardProps.tecladoAbreCard`. */
  tecladoAbreCard?: boolean;
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: item.id,
  });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      {...attributes}
      {...listeners}
      onPointerDown={(event) => {
        // Portais pertencem à árvore React do card, mas ficam fora dele no DOM.
        // Deixar o evento chegar ao documento preserva o clique-fora do Radix.
        if (event.target instanceof Node && event.currentTarget.contains(event.target)) {
          listeners?.onPointerDown?.(event);
        }
      }}
      onKeyDown={
        tecladoAbreCard
          ? (event) => {
              // O wrapper é o que recebe foco (role=button do dnd-kit); o clique
              // que abre o negócio está no card de dentro. Enter/Espaço fazem o
              // mesmo — nunca no meio de um arrasto.
              if (isDragging || event.target !== event.currentTarget) return;
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                event.currentTarget.querySelector<HTMLElement>("[data-lead-id]")?.click();
              }
            }
          : undefined
      }
      className={cn(
        "relative group/card cursor-grab active:cursor-grabbing touch-none",
        // Contorno de foco por DENTRO (a coluna corta o de fora) e por cima de
        // tudo do card (faixa, brilho): tinta do texto no claro, ouro no escuro.
        tecladoAbreCard &&
          "rounded-2xl focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-foreground dark:focus-visible:outline-ring",
        isDragging && "opacity-50 z-50"
      )}
    >
      {renderCard(item, isDragging)}
    </div>
  );
}

function LoadMoreSentinel({ onLoadMore, isFetching }: { onLoadMore: () => void; isFetching: boolean }) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting && !isFetching) onLoadMore();
      },
      { rootMargin: "200px" }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [onLoadMore, isFetching]);

  return (
    <div ref={ref} className="flex justify-center py-2">
      {isFetching && <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" />}
    </div>
  );
}

function LoadMoreButton({ onLoadMore, isFetching, remaining }: {
  onLoadMore: () => void;
  isFetching: boolean;
  remaining: number | null;
}) {
  return (
    <button
      type="button"
      onClick={onLoadMore}
      disabled={isFetching}
      className={cn(
        "flex w-full items-center justify-center gap-1.5 rounded-lg px-2 py-2",
        "text-[11px] font-medium text-muted-foreground transition-colors",
        "hover:bg-background hover:text-foreground disabled:opacity-60",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
      )}
    >
      {isFetching && <Loader2 className="size-3.5 animate-spin" aria-hidden />}
      Carregar mais
      {remaining !== null && remaining > 0 && (
        <span className="tabular-nums text-muted-foreground/70">· {remaining} na etapa</span>
      )}
    </button>
  );
}

const groupKey = (columnId: string, outcome: ClosedOutcome) => `${columnId}::${outcome}`;
const monthKey = (columnId: string, outcome: ClosedOutcome, month: string) => `${columnId}::${outcome}::${month}`;

function toggleIn(set: ReadonlySet<string>, key: string): Set<string> {
  const next = new Set(set);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
}

export function DraggableKanbanBoard<T extends DraggableItem>({
  columns,
  onStatusChange,
  renderCard,
  columnClassName,
  renderColumnFooter,
  renderColumnExtra,
  onDeleteAllLeads,
  onExportStage,
  onSelectAllStage,
  selectingStageId,
  onCreateInColumn,
  disabled,
  closedGrouping,
  revelarId,
  tecladoAbreCard = false,
  minimizadas,
  onAlternarMinimizada,
}: DraggableKanbanBoardProps<T>) {
  const [activeItem, setActiveItem] = useState<T | null>(null);
  // Ordenação por coluna: cada etapa guarda a sua. Fica no board (e não na
  // página) porque é preferência de leitura da coluna, não recorte de dado —
  // não entra nas visualizações salvas nem na URL.
  const [sortByColumn, setSortByColumn] = useState<Record<string, ColumnSortKey>>({});
  const handleSortChange = useCallback((stageId: string, sortKey: ColumnSortKey) => {
    setSortByColumn((prev) => ({ ...prev, [stageId]: sortKey }));
  }, []);
  // Grupos de encerrados abertos e meses abertos dentro deles. Leitura da
  // coluna, como a ordenação: vive no board, não entra em URL nem em view salva.
  const [expandedGroups, setExpandedGroups] = useState<ReadonlySet<string>>(() => new Set());
  const [openMonths, setOpenMonths] = useState<ReadonlySet<string>>(() => new Set());

  // "Ir para o negócio": o card encerrado que precisa aparecer mora numa pilha
  // recolhida. Abre o grupo e o mês dele, uma vez por id.
  const revelado = useRef<string | null>(null);
  useEffect(() => {
    if (!revelarId || !closedGrouping || revelado.current === revelarId) return;
    for (const column of columns) {
      const ordenados = sortColumnItems(column.items, sortByColumn[column.id] ?? DEFAULT_COLUMN_SORT);
      const { closed } = partitionClosedOutcomes(ordenados, closedGrouping, column.closedSummary);
      for (const group of closed) {
        const mes = group.months.find((m) => m.items.some((item) => item.id === revelarId));
        if (!mes) continue;
        revelado.current = revelarId;
        setExpandedGroups((prev) => new Set(prev).add(groupKey(column.id, group.outcome)));
        setOpenMonths((prev) => new Set(prev).add(monthKey(column.id, group.outcome, mes.key)));
        return;
      }
    }
  }, [revelarId, columns, closedGrouping, sortByColumn]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const topScrollRef = useRef<HTMLDivElement>(null);
  const [scrollWidth, setScrollWidth] = useState(0);
  const syncing = useRef(false);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setScrollWidth(el.scrollWidth));
    observer.observe(el);
    return () => observer.disconnect();
  }, [columns]);

  const handleTopScroll = useCallback(() => {
    if (syncing.current) return;
    syncing.current = true;
    if (scrollRef.current && topScrollRef.current) {
      scrollRef.current.scrollLeft = topScrollRef.current.scrollLeft;
    }
    syncing.current = false;
  }, []);

  const handleMainScroll = useCallback(() => {
    if (syncing.current) return;
    syncing.current = true;
    if (topScrollRef.current && scrollRef.current) {
      topScrollRef.current.scrollLeft = scrollRef.current.scrollLeft;
    }
    syncing.current = false;
  }, []);

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 8,
      },
    })
  );

  const findItemById = (id: string): T | null => {
    for (const column of columns) {
      const item = column.items.find((item) => item.id === id);
      if (item) return item;
    }
    return null;
  };

  const findColumnByItemId = (id: string): string | null => {
    for (const column of columns) {
      const item = column.items.find((item) => item.id === id);
      if (item) return column.id;
    }
    return null;
  };

  const handleDragStart = (event: DragStartEvent) => {
    const { active } = event;
    const item = findItemById(active.id as string);
    setActiveItem(item);
  };

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    setActiveItem(null);

    if (!over || disabled) return;

    const activeId = active.id as string;
    const overId = over.id as string;

    // Find the column the item is being dropped into
    const overColumn = columns.find((col) => col.id === overId);
    const itemColumn = findColumnByItemId(activeId);

    if (overColumn) {
      // Dropped directly on a column
      if (itemColumn !== overColumn.id) {
        onStatusChange(activeId, overColumn.id);
      }
    } else {
      // Dropped on another item - find which column that item is in
      const targetColumn = findColumnByItemId(overId);
      if (targetColumn && itemColumn !== targetColumn) {
        onStatusChange(activeId, targetColumn);
      }
    }
  };

  const handleDragOver = (event: DragOverEvent) => {
    const { active, over } = event;
    if (!over) return;

    const activeId = active.id as string;
    const overId = over.id as string;

    const activeColumn = findColumnByItemId(activeId);
    const overColumn = columns.find((col) => col.id === overId)?.id || findColumnByItemId(overId);

    // Update visual feedback happens automatically via isOver in DroppableColumn
  };

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={rectIntersection}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
      onDragOver={handleDragOver}
      accessibility={
        tecladoAbreCard
          ? { screenReaderInstructions: disabled ? INSTRUCOES_SO_ABRIR : INSTRUCOES_DO_LEITOR }
          : undefined
      }
    >
      {/* Top scrollbar — espelho do trilho; a câmera do "Ir para o negócio"
          escreve os dois com o mesmo valor (`data-quadro`). */}
      <div
        ref={topScrollRef}
        onScroll={handleTopScroll}
        data-quadro="barra-topo"
        className="overflow-x-auto overflow-y-hidden"
        style={{ height: 12 }}
      >
        <div style={{ width: scrollWidth, height: 1 }} />
      </div>

      {/* Kanban columns */}
      <div
        ref={scrollRef}
        onScroll={handleMainScroll}
        data-quadro="rolagem"
        // O topo V5 do funil tem cabeçalho, pílula, faixa de funis e barra de
        // controle; o quadro ocupa o resto da altura e rola por coluna.
        className="flex gap-3 overflow-x-auto overflow-y-hidden pb-4 max-h-[calc(100vh-300px)] min-h-[420px] scrollbar-hide"
      >
        {columns.map((column) => {
          const columnSort = sortByColumn[column.id] ?? DEFAULT_COLUMN_SORT;
          const sortedItems = sortColumnItems(column.items, columnSort);
          const { open: openItems, closed: closedGroups } = closedGrouping
            ? partitionClosedOutcomes(sortedItems, closedGrouping, column.closedSummary)
            : { open: sortedItems, closed: [] };

          // Só o que está NA TELA entra no SortableContext.
          const visibleClosed = closedGroups.flatMap((group) =>
            expandedGroups.has(groupKey(column.id, group.outcome))
              ? group.months
                  .filter((m) => openMonths.has(monthKey(column.id, group.outcome, m.key)))
                  .flatMap((m) => m.items)
              : [],
          );
          const closedCount = closedGroups.reduce((n, g) => n + g.items.length, 0);
          const hidesClosed = visibleClosed.length < closedCount;
          const renderSortable = (item: T) => (
            <SortableCard key={item.id} item={item} renderCard={renderCard} tecladoAbreCard={tecladoAbreCard} />
          );

          return (
            <DroppableColumn
              key={column.id}
              column={column}
              className={columnClassName}
              renderColumnFooter={renderColumnFooter}
              renderColumnExtra={renderColumnExtra}
              onDeleteAllLeads={onDeleteAllLeads}
              onExportStage={onExportStage}
              onSelectAllStage={onSelectAllStage}
              selectingStageId={selectingStageId}
              onCreateInColumn={onCreateInColumn}
              sortKey={columnSort}
              onSortChange={handleSortChange}
              autoLoadMore={!hidesClosed}
              minimizada={minimizadas?.has(column.id) ?? false}
              onAlternarMinimizada={onAlternarMinimizada}
            >
              <SortableContext
                items={[...visibleClosed, ...openItems].map((item) => item.id)}
                strategy={verticalListSortingStrategy}
              >
                {closedGroups.map((group) => {
                  const gKey = groupKey(column.id, group.outcome);
                  const expanded = expandedGroups.has(gKey);
                  const prefix = `${gKey}::`;
                  return (
                    <ClosedOutcomeStack<T>
                      key={gKey}
                      group={group}
                      expanded={expanded}
                      hasMore={column.hasMore}
                      onLoadMore={column.onLoadMore}
                      isFetchingMore={column.isFetchingMore}
                      openMonths={
                        new Set(
                          [...openMonths]
                            .filter((k) => k.startsWith(prefix))
                            .map((k) => k.slice(prefix.length)),
                        )
                      }
                      onToggleExpanded={() => {
                        setExpandedGroups((prev) => toggleIn(prev, gKey));
                        // Um mês só abre sozinho ao expandir (um clique a menos
                        // para nada). Agrupar fecha os meses, para a próxima
                        // abertura começar do resumo.
                        setOpenMonths((prev) => {
                          const next = new Set([...prev].filter((k) => !k.startsWith(prefix)));
                          if (!expanded && group.months.length === 1) {
                            next.add(monthKey(column.id, group.outcome, group.months[0].key));
                          }
                          return next;
                        });
                      }}
                      onToggleMonth={(m) =>
                        setOpenMonths((prev) => toggleIn(prev, monthKey(column.id, group.outcome, m)))
                      }
                      onOpenAllMonths={() =>
                        setOpenMonths((prev) => {
                          const next = new Set(prev);
                          for (const m of group.months) next.add(monthKey(column.id, group.outcome, m.key));
                          return next;
                        })
                      }
                      renderItem={renderSortable}
                    />
                  );
                })}
                {openItems.map(renderSortable)}
              </SortableContext>
            </DroppableColumn>
          );
        })}
      </div>

      <DragOverlay>
        {activeItem ? (
          <div className="rotate-2 scale-[1.03] cursor-grabbing [&>*]:shadow-relevo-alto">
            {renderCard(activeItem, true)}
          </div>
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}
