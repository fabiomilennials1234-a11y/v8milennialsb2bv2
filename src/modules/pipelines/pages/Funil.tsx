import { useState, useMemo, useCallback, useEffect, useRef } from "react";
import { useParams, useNavigate, useSearchParams, useLocation } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Settings2,
  Plus,
  MoreHorizontal,
  Loader2,
  AlertTriangle,
  Kanban,
  LayoutGrid,
  List,
  BarChart3,
  Send,
  Calendar as CalendarIcon,
  CalendarPlus,
  CalendarRange,
  AlarmClock,
  Layers,
} from "lucide-react";
import { toast } from "sonner";

import { usePipelines } from "@/modules/pipelines/hooks/model/usePipelines";
import { resolveFunil } from "@/modules/pipelines/lib/resolve-funil";
import { EXTRAS_INICIAIS_DO_FUNIL, comporFiltrosDoFunil } from "@/modules/pipelines/lib/funil-filtros-estado";
import { Espera, Osso, useFaseEspera } from "@/shared/espera";
import { useMarcarUtil } from "@/core/perf/useMarcarUtil";
import { CardDoFunilEmOsso } from "@/modules/pipelines/components/funis/FunilColunaSkeleton";
import {
  useFunilStages,
  usePaginatedFunil,
} from "@/modules/pipelines/hooks/model/usePaginatedFunil";
import type { PaginatedFilters } from "@/modules/pipelines/hooks/model/usePaginatedPipeline";
import {
  useFunilFilters,
  createInitialFunilFilterState,
  type FunilFilterState,
} from "@/modules/pipelines/hooks/model/useFunilFilters";
import { useFunilMetrics } from "@/modules/pipelines/hooks/config/useFunilMetrics";
import {
  useCustomPipeline,
  useRemoveLeadFromCustomPipe,
} from "@/modules/pipelines/hooks/custom/useCustomPipelines";
// Delete GENÉRICO de entry (o corpo apaga `pipeline_entries` por id, com
// checagem de RLS via .select) — o nome é herança da página de Propostas.
import { useDeletePipeProposta as useDeleteEntry } from "@/modules/pipelines/hooks/legacy/usePipePropostas";
import { usePipelineStages } from "@/modules/pipelines/hooks/model/usePipelineStages";
import { FunilKanban, type FunilEntry } from "@/modules/pipelines/components/funis/FunilKanban";
import { useFunilMoveFlow, type FunilFlowEntry } from "@/modules/pipelines/components/funis/useFunilMoveFlow";
import { FunilAnalytics } from "@/modules/pipelines/components/funis/FunilAnalytics";
import { FunilListTable } from "@/modules/pipelines/components/funis/FunilListTable";
import { KanbanFilterPanel, FilterChips, type FilterSectionConfig } from "@/modules/pipelines/components/kanban/KanbanFilterPanel";
import { PipelineListView } from "@/modules/pipelines/components/kanban/PipelineListView";
import { VendaAvulsaButton } from "@/modules/pipelines/components/shared/VendaAvulsaButton";
import { CreateOpportunityModal } from "@/modules/pipelines/components/kanban/CreateOpportunityModal";
import { FunilMeetingTimeline } from "@/modules/pipelines/components/funis/FunilMeetingTimeline";
import { AddMeetingModal } from "@/modules/pipelines/components/legacy/confirmacao/AddMeetingModal";
import { PipeSettingsDialog } from "@/modules/pipelines/components/shared/PipeSettingsDialog";
import { StageWorkflowsBadgeWrapper } from "@/modules/pipelines/components/kanban/StageWorkflowsBadgeWrapper";
import { useStageWorkflowCounts } from "@/modules/workflows/hooks/useStageWorkflows";
import { AutoCreateLeadToggle } from "@/modules/pipelines/components/shared/AutoCreateLeadToggle";
import { CreateProposalModal } from "@/modules/carteira/components/proposal/CreateProposalModal";
import { useViewport } from "@/shared/hooks/use-viewport";
import {
  DealPanelProvider,
  useDealSheet,
  LeadPanelProvider,
  DealCardPanel,
  LeadCardPanel,
  LeadModal,
  useBatchedLeadMetrics,
  FLAG_FUNIL_CARD_SELO_AGENDA,
  useDeleteAllLeadsInPipe,
  prepararDissolucao,
} from "@/modules/leads";
import { LeadPanelLayout } from "@/modules/platform/components/layout/LeadPanelLayout";
import { useFeatureFlag } from "@/modules/platform/feature-flags";
import { useVisaoMeuTodos } from "@/modules/platform/hooks/useVisaoMeuTodos";
import { VisaoMeuTodosToggle } from "@/modules/platform/components/VisaoMeuTodosToggle";
import { AddLeadToPipeModal } from "@/modules/pipelines/components/custom/AddLeadToPipeModal";
import { CustomPipeSettingsDialog } from "@/modules/pipelines/components/custom/CustomPipeSettingsDialog";
import { DisparoWizard, type DisparoBoardFilter, type DisparoSource } from "../components/disparo";
import { FunnelControlBar } from "@/modules/pipelines/components/shared/FunnelControlBar";
import { FunnelViewsMenu } from "@/modules/pipelines/components/shared/FunnelViewsMenu";
import { revivePeriodState, createInitialPeriodState, type MetricsPeriodState } from "@/lib/metrics-period";
import { CONFIRMACAO_OVERDUE_EXCLUDE_STATUS_KEYS } from "@/modules/pipelines/lib/kanbanFilterParams";
import { calcularEtapaPorDataDaReuniao, podeAplicarDx } from "@/modules/pipelines/lib/meeting-dx";
import {
  useAuth,
  useFeaturePermission,
  useConfirmacaoOverdueDays,
  useOrganization,
  useResponsibleMembers,
} from "@/modules/identity";
import { useTags } from "@/modules/leads/hooks/useTags";
import { trackModuleVisit } from "@/lib/analytics";
import { LAST_FUNNEL_EVENT, browserStorage, lastFunnelKey, writeLastFunnel } from "@/lib/last-funnel";
import {
  startOfDay,
  endOfDay,
  addDays,
  startOfWeek,
  endOfWeek,
} from "date-fns";
import { ptBR } from "date-fns/locale";
import { IconChip } from "@/components/ui/bento";
import { FilterChip } from "@/shared/components/FilterChip";
import { useFunnelOptions } from "@/modules/pipelines/lib/funnel-nav";
import { notifyError, userMessageOf } from "@/shared/errors";
import { caminhoDoNegocio } from "@/contracts/pipe/negocio-no-funil";
import { useFocoNoNegocio } from "@/modules/pipelines/hooks/model/useFocoNoNegocio";
import { usePedidoDoNegocio } from "@/modules/pipelines/hooks/model/usePedidoDoNegocio";
import { aplicarFocoNoBoard, decidirIrAoNegocio, focoEfetivo } from "@/modules/pipelines/lib/foco-no-funil";
import { toastAviso, toastLocalizando, toastTodos, useAvisoLocalizando } from "@/modules/pipelines/lib/avisos-do-foco";
import type { AlvoDaCamera } from "@/modules/pipelines/components/funis/useLevarAoNegocio";
import type { Visao } from "@/modules/platform/lib/visao-meu-todos";

const MONTHS_PT = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
function formatPeriodLabel(range: { startStr: string; endStr: string }): string {
  const [sy, sm, sd] = range.startStr.slice(0, 10).split("-").map(Number);
  const [ey, em, ed] = range.endStr.slice(0, 10).split("-").map(Number);
  if (sy === ey && sm === em) return `${sd}–${ed} ${MONTHS_PT[em - 1]} ${ey}`;
  if (sy === ey) return `${sd} ${MONTHS_PT[sm - 1]} – ${ed} ${MONTHS_PT[em - 1]} ${ey}`;
  return `${sd} ${MONTHS_PT[sm - 1]} ${sy} – ${ed} ${MONTHS_PT[em - 1]} ${ey}`;
}

type FunilViewMode = "kanban" | "list" | "timeline" | "analytics";
/** Valor da 5ª aba da pílula — navega para o hub em vez de trocar a visão. */
const HUB_TAB = "todos-os-funis";

/** Papel efetivo da etapa — `open` quando a governança ainda não a marcou. */
const roleDe = (s: { stage_role?: import("@/contracts/pipe").StageRole | null }) =>
  s.stage_role ?? "open";

/** Faixas de reunião (porte do quick-filter da Confirmação). */
type TimeFilter = "all" | "today" | "tomorrow" | "week" | "overdue";
const TIME_OPTIONS: { value: TimeFilter; label: string; icon: typeof CalendarIcon }[] = [
  { value: "today", label: "Hoje", icon: CalendarIcon },
  { value: "tomorrow", label: "Amanhã", icon: CalendarPlus },
  { value: "week", label: "Semana", icon: CalendarRange },
  { value: "overdue", label: "Atrasadas", icon: AlarmClock },
];

/**
 * Dimensões que NÃO são universais (SCRUM-633) — portadas das páginas velhas
 * e ligadas por CAPACIDADE do funil, não por slug: faixas de reunião aparecem
 * quando o funil tem etapas de reunião; tipo de produto quando o funil tem
 * etapa `won` (é onde valor faz sentido); status-multi
 * sempre (qualquer board multi-coluna filtra por etapa).
 */
type ExtraFilterState = {
  timeFilter: TimeFilter;
  urgencyFilter: string;
  selectedStatuses: string[];
  productType: string;
};

const DEFAULT_EXTRA_FILTERS: ExtraFilterState = {
  timeFilter: "all",
  ...EXTRAS_INICIAIS_DO_FUNIL,
};

/**
 * Payload da saved view (SCRUM-634): o estado universal do controller + as
 * dimensões extras + busca + visão, num objeto serializável só. Range custom
 * de período carrega `Date` — revive na aplicação.
 */
type FunilBoardState = { [K in keyof FunilFilterState]: FunilFilterState[K] } &
  ExtraFilterState & {
    searchQuery: string;
    viewMode: FunilViewMode;
  };

/** Forma do board enquanto o funil abre: cabeçalho + 4 colunas com cards em osso. */
function FunilBoardEmOsso() {
  return (
    <div className="flex flex-col gap-4 pt-1">
      <div className="flex items-end justify-between gap-4">
        <div className="flex flex-col gap-2">
          <Osso className="h-7 w-56 rounded-lg" />
          <Osso className="h-3 w-40" />
        </div>
        <Osso className="h-10 w-36 rounded-full" />
      </div>
      <div className="flex gap-3 overflow-hidden">
        {[3, 2, 3, 1].map((cards, i) => (
          <div
            key={i}
            className="flex min-w-[272px] flex-[1_0_272px] flex-col gap-2.5 rounded-card border border-border/60 bg-sunken p-2.5"
          >
            <div className="flex items-center gap-2 px-1 py-1">
              <Osso className="h-2 w-2 rounded-[3px]" />
              <Osso className="h-3 w-24" />
              <Osso className="h-5 w-5 rounded-full" />
            </div>
            {Array.from({ length: cards }, (_, j) => (
              <CardDoFunilEmOsso key={j} />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * `/funil/:slug` — a página ÚNICA de funil (SCRUM-632 → fechada na SCRUM-637).
 *
 * Paridade rica com as 3 páginas de sistema, generalizada por `stage_role`:
 * fluxos de move com desfecho (`useFunilMoveFlow`), painel completo de filtros
 * (`useFunilFilters` + seções extras por capacidade), analytics por funil
 * (`FunilAnalytics` + `useFunilMetrics`), timeline de reuniões e recálculo D-x
 * quando o funil tem o trilho. As rotas `/pipe-*` viraram redirects pra cá.
 */
function FunilPageInner() {
  const { slug: param } = useParams<{ slug: string }>();
  const navigate = useNavigate();

  const { openDeal } = useDealSheet();
  const { organizationId } = useOrganization();
  const { user } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const queryClient = useQueryClient();

  // ── "Ir para o negócio" (chat): o pedido chega pela URL ───────────────────
  // Consumido uma vez (e só com a flag da org). O que fazer com ele também é
  // decidido uma vez só, sobre a 1ª resposta fresca do banco — ver mais abaixo.
  const { pedido: pedidoAtivo, ligado: irParaNegocioLigado } = usePedidoDoNegocio(param);
  // "Meus" escondendo o negócio pedido vira Todos SÓ nesta visita: a escolha
  // gravada (30 dias) não muda, e ao sair do funil volta para Meus.
  const [visaoDaVisita, setVisaoDaVisita] = useState<Visao | null>(null);
  const [levarAte, setLevarAte] = useState<AlvoDaCamera | null>(null);
  // O nonce do pedido que JÁ viajou (câmera + brilho). Vive na página: o Kanban
  // desmonta e remonta (aba Lista, breakpoint) e não pode repetir a chegada.
  const viagemFeita = useRef<number | null>(null);
  // A página não desmonta ao trocar de funil: a visita do funil anterior acaba.
  useEffect(() => {
    setVisaoDaVisita(null);
    setLevarAte(null);
  }, [param]);

  const {
    data: pipelines = [],
    isLoading: loadingPipelines,
    isFetching: fetchingPipelines,
    error: pipelinesError,
    refetch: refetchPipelines,
  } = usePipelines();
  const pipeline = resolveFunil(pipelines, param);

  // Um slug ausente da lista em cache ainda não é "não encontrado": quem acabou
  // de criar o funil navega antes do cache da lista atualizar. Refaz a consulta
  // uma vez por slug antes de afirmar que o funil não existe (ADR-0038).
  const conferidoNoServidor = useRef(new Set<string>());
  const precisaConferir = !loadingPipelines && !pipeline && !!param && !conferidoNoServidor.current.has(param);
  useEffect(() => {
    if (!precisaConferir || !param) return;
    conferidoNoServidor.current.add(param);
    void refetchPipelines();
  }, [precisaConferir, param, refetchPipelines]);
  // Memoriza o funil aberto: o item "Funil" do menu volta para ele depois de uma
  // ida ao chat (ou a qualquer outra tela). Só grava funil que resolveu.
  const slugAberto = pipeline?.slug;
  useEffect(() => {
    const key = lastFunnelKey(organizationId, user?.id);
    const storage = browserStorage();
    if (!key || !slugAberto || !storage) return;
    writeLastFunnel(storage, key, slugAberto);
    window.dispatchEvent(new Event(LAST_FUNNEL_EVENT));
  }, [organizationId, user?.id, slugAberto]);
  const ehCustom = pipeline?.type === "custom";
  const ehSystem = pipeline?.type === "system";
  /** Slug de sistema do trio legado — liga os portes específicos de família. */
  const trioSlug =
    ehSystem &&
    (pipeline?.slug === "whatsapp" || pipeline?.slug === "confirmacao" || pipeline?.slug === "propostas")
      ? pipeline.slug
      : null;

  useEffect(() => {
    // Mantém a série histórica dos 3 slugs (`pipe_*`); funil novo entra como `funil_*`.
    if (pipeline?.slug) {
      trackModuleVisit(trioSlug ? `pipe_${trioSlug}` : `funil_${pipeline.slug}`, organizationId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pipeline?.slug]);

  // Linha RICA do funil custom (lifecycle, metas, config) — os diálogos
  // reaproveitados (settings/delete/import) falam este shape.
  const { data: customRow } = useCustomPipeline(ehCustom ? pipeline?.slug : undefined);

  const { data: stages = [], isLoading: loadingStages } = useFunilStages(pipeline?.id);
  // Editor de etapas dos funis de sistema (PipeSettingsDialog fala o shape da
  // família por pipe_type — mesmo diálogo das páginas velhas). Hook incondicional
  // (regra de hooks); o resultado só é usado quando `trioSlug` existe.
  const { data: familyStages = [] } = usePipelineStages(trioSlug ?? "whatsapp");
  const responsibleMembers = useResponsibleMembers();
  // Workflows de funil de sistema seguem configurados por pipe_type — o badge
  // por slug entra como override no board (custom usa o badge por pipeline_id).
  const { data: systemWorkflowCounts = {} } = useStageWorkflowCounts(trioSlug ?? undefined);

  // ── Filtros: bloco universal (SCRUM-633) + dimensões extras por capacidade ─
  // Visão Meus · Todos (flag `visao_meu_todos`, só admin): "Meus" recorta o
  // board pelos negócios em que o membro é responsável.
  const visaoFunis = useVisaoMeuTodos("funis");
  const donoForcado = visaoDaVisita === "todos" ? null : visaoFunis.donoForcado;
  const controller = useFunilFilters(pipeline?.id, { donoForcado });
  // O hub ("Todos os funis") abre o funil já na visão escolhida na pílula.
  const initialView = (location.state as { view?: FunilViewMode } | null)?.view;
  const [viewMode, setViewMode] = useState<FunilViewMode>(initialView ?? "kanban");
  const { options: funnelOptions } = useFunnelOptions();
  const activeFunnelCount = funnelOptions.filter((o) => !o.ended).length;
  const [extra, setExtra] = useState<ExtraFilterState>(DEFAULT_EXTRA_FILTERS);
  const patchExtra = useCallback(
    (patch: Partial<ExtraFilterState>) => setExtra((s) => ({ ...s, ...patch })),
    [],
  );

  const overdueDays = useConfirmacaoOverdueDays();
  const { data: orgTags = [] } = useTags();

  const temEtapaMeeting = useMemo(
    () => stages.some((s) => roleDe(s) === "meeting_booked" || roleDe(s) === "meeting_held"),
    [stages],
  );
  const temEtapaWon = useMemo(
    () => stages.some((s) => roleDe(s) === "won" || (roleDe(s) === "open" && s.is_final_positive)),
    [stages],
  );
  /** Chaves de desfecho por PAPEL — âncora de período dos fechados (motor 633). */
  const closedStatusKeys = useMemo(
    () =>
      stages
        .filter(
          (s) =>
            roleDe(s) === "won" ||
            roleDe(s) === "lost" ||
            (roleDe(s) === "open" && (s.is_final_positive || s.is_final_negative)),
        )
        .map((s) => s.stage_key),
    [stages],
  );

  // Faixas de reunião → params server-side (mesma matemática da página velha).
  const timeParams = useMemo(() => {
    const now = new Date();
    if (extra.timeFilter === "today") {
      return { meetingAfter: startOfDay(now).toISOString(), meetingBefore: endOfDay(now).toISOString() };
    }
    if (extra.timeFilter === "tomorrow") {
      const t = addDays(now, 1);
      return { meetingAfter: startOfDay(t).toISOString(), meetingBefore: endOfDay(t).toISOString() };
    }
    if (extra.timeFilter === "week") {
      return {
        meetingAfter: startOfWeek(now, { locale: ptBR }).toISOString(),
        meetingBefore: endOfWeek(now, { locale: ptBR }).toISOString(),
      };
    }
    if (extra.timeFilter === "overdue") {
      const limit = new Date();
      limit.setDate(limit.getDate() - overdueDays);
      return {
        updatedBefore: limit.toISOString(),
        overdueExcludeStatusKeys: [...CONFIRMACAO_OVERDUE_EXCLUDE_STATUS_KEYS],
      };
    }
    return {};
  }, [extra.timeFilter, overdueDays]);

  // Composição pura compartilhada com o prefetch do trilho (`usePrefetchPipes`):
  // o board aquecido no hover tem de cair na MESMA chave que esta tela lê.
  const filters = useMemo<PaginatedFilters>(
    () =>
      comporFiltrosDoFunil(controller.paginatedFilters, extra, {
        closedStatusKeys,
        temPeriodo: !!controller.metricsRange,
        timeParams,
      }),
    [controller.paginatedFilters, controller.metricsRange, extra, closedStatusKeys, timeParams],
  );

  const { stageData: stageDataNatural, isLoading: loadingBoard, filterParams } = usePaginatedFunil(pipeline?.id, stages, filters);

  // O negócio pedido, lido com o MESMO recorte do board, só depois de a visão
  // salva (Meus · Todos) ser lida — senão a 1ª resposta viria com o recorte errado.
  const focoQuery = useFocoNoNegocio(pipeline?.id, pedidoAtivo, filterParams, { pronto: visaoFunis.pronto });
  const etapasDoBoard = useMemo(() => new Set(stages.map((s) => s.stage_key)), [stages]);
  const foco = useMemo(
    () => focoEfetivo(focoQuery.data, { entryId: pedidoAtivo?.entryId, pipelineId: pipeline?.id, etapas: etapasDoBoard }),
    [focoQuery.data, pedidoAtivo?.entryId, pipeline?.id, etapasDoBoard],
  );
  // O board de sempre, com o negócio pedido fixado no topo da coluna dele.
  const stageData = useMemo(() => aplicarFocoNoBoard(stageDataNatural, foco), [stageDataNatural, foco]);

  const allItems = useMemo(
    () => stages.flatMap((s) => stageData[s.stage_key]?.items ?? []),
    [stages, stageData],
  );

  // ── Métricas de funil (SCRUM-633) — alimentam o viewMode Analytics ────────
  const metrics = useFunilMetrics(pipeline?.id, controller.metricsRange);

  // ── Contadores por lead nos cards (comentários/checklists, 2 queries) ─────
  const loadedLeadIds = useMemo(
    () => [...new Set(allItems.filter((it: any) => it.lead_id).map((it: any) => it.lead_id as string))],
    [allItems],
  );
  // Selo "Agenda" do card: só a org com a flag (Café Jurerê) paga as 3 consultas.
  const { enabled: seloAgenda } = useFeatureFlag(FLAG_FUNIL_CARD_SELO_AGENDA);
  const { data: metricsMap = {} } = useBatchedLeadMetrics(loadedLeadIds, { agenda: seloAgenda });

  // ── Fluxos ricos de move (por stage_role — SCRUM-637) ─────────────────────
  const findEntry = useCallback(
    (entryId: string): FunilFlowEntry | undefined =>
      allItems.find((e: any) => e.id === entryId) as FunilFlowEntry | undefined,
    [allItems],
  );
  const flow = useFunilMoveFlow({ pipeline, pipelines, stages, findEntry });

  const handleMove = useCallback(
    (entryId: string, stage: (typeof stages)[number]) => {
      flow.requestMove(entryId, stage);
    },
    [flow],
  );

  // ── Recálculo D-x: etapa segue a data da reunião (porte da Confirmação) ───
  const stageKeySet = useMemo(() => new Set(stages.map((s) => s.stage_key)), [stages]);
  const dxRunning = useRef(false);
  useEffect(() => {
    if (!flow.temTrilhoDx || allItems.length === 0 || dxRunning.current) return;
    dxRunning.current = true;
    (async () => {
      try {
        for (const item of allItems as any[]) {
          const meetingDate = item.meeting_date ? new Date(item.meeting_date) : null;
          const alvo = calcularEtapaPorDataDaReuniao(meetingDate, item.status);
          if (podeAplicarDx(stageKeySet, alvo) && alvo !== item.status) {
            try {
              await flow.updateEntryConfirmacao.mutateAsync({
                id: item.id,
                status: alvo as never,
                leadId: item.lead_id,
                assignedTo: item.sdr_id || item.closer_id,
              });
            } catch (error) {
              console.error("[Funil] Erro no recálculo D-x:", error);
            }
          }
        }
      } finally {
        dxRunning.current = false;
      }
    })();
    // Roda quando o volume carregado muda — mesmo guarda da página velha
    // contra loop infinito.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flow.temTrilhoDx, allItems.length]);

  // ── Saved views (SCRUM-634): payload único e serializável ─────────────────
  const [activeViewId, setActiveViewId] = useState<string | null>(searchParams.get("view"));
  const handleActiveViewChange = useCallback(
    (viewId: string | null) => {
      setActiveViewId(viewId);
      setSearchParams(viewId ? { view: viewId } : {}, { replace: true });
    },
    [setSearchParams],
  );

  const currentBoardState = useMemo<FunilBoardState>(
    () => ({
      ...controller.state,
      ...extra,
      searchQuery: controller.search,
      viewMode,
    }),
    [controller.state, controller.search, extra, viewMode],
  );
  const defaultBoardState = useMemo<FunilBoardState>(
    () => ({
      ...createInitialFunilFilterState(),
      ...DEFAULT_EXTRA_FILTERS,
      searchQuery: "",
      viewMode: "kanban",
    }),
    [],
  );
  const applyBoardState = useCallback(
    (f: FunilBoardState) => {
      const { searchQuery, viewMode: vm, timeFilter, urgencyFilter, selectedStatuses, productType, ...rest } = f;
      // Visões salvas antes de 2026-09-03 ainda trazem `calor`/`priority` — as
      // duas dimensões saíram com o calor da interface. Descarte-as aqui, senão
      // elas vazariam para o estado universal do controller.
      const { calor: _calor, priority: _priority, ...universal } = rest as typeof rest & {
        calor?: string;
        priority?: string;
      };
      controller.setState({
        ...universal,
        // Datas de range custom voltam do JSON como string — revive.
        period: revivePeriodState(universal.period as MetricsPeriodState),
      });
      setExtra({ timeFilter, urgencyFilter, selectedStatuses, productType });
      controller.setSearch(searchQuery ?? "");
      setViewMode(vm ?? "kanban");
    },
    [controller],
  );

  // ── Seções do painel: universais + extras por capacidade ──────────────────
  const filterSections: FilterSectionConfig[] = useMemo(() => {
    const extras: FilterSectionConfig[] = [];
    // As faixas de reunião (Hoje · Amanhã · Semana · Atrasadas) saíram do
    // painel para a barra de controle, em chips à vista (V5). Um lugar só para
    // o mesmo filtro — o painel não as repete.
    if (temEtapaMeeting) {
      extras.push({ type: "urgency", value: extra.urgencyFilter, onChange: (v: string) => patchExtra({ urgencyFilter: v }) });
    }
    if (temEtapaWon) {
      extras.push({ type: "product-type", value: extra.productType, onChange: (v: string) => patchExtra({ productType: v }) });
    }
    if (stages.length > 1) {
      extras.push({
        type: "status-multi",
        value: extra.selectedStatuses,
        onChange: (v: string[]) => patchExtra({ selectedStatuses: v }),
        options: stages.map((s) => ({ id: s.stage_key, title: s.name, color: s.color || "#64748b" })),
      });
    }
    return [...controller.sections, ...extras];
  }, [controller.sections, extra, temEtapaMeeting, temEtapaWon, stages, patchExtra]);

  const handleClearFilters = useCallback(() => {
    // Busca e visão sobrevivem ao "limpar filtros" — mesmo recorte de sempre.
    controller.clearAll();
    setExtra(DEFAULT_EXTRA_FILTERS);
  }, [controller]);

  // ── Disparo: fonte "Filtro ativo" + seed manual do bulk (porte) ───────────
  const [isDisparoOpen, setIsDisparoOpen] = useState(false);
  const [disparoSource, setDisparoSource] = useState<DisparoSource>("estagio");
  const [disparoManualIds, setDisparoManualIds] = useState<string[]>([]);

  const disparoBoardFilter: DisparoBoardFilter = useMemo(() => {
    const chips: string[] = [];
    const term = controller.search.trim();
    if (term) chips.push(`Busca: "${term}"`);
    if (donoForcado) {
      chips.push("Responsável: você");
    } else if (controller.state.responsibleId !== "all") {
      const member = controller.sections.find((s) => s.type === "responsible");
      const name =
        member && "members" in member
          ? member.members.find((m) => m.id === controller.state.responsibleId)?.name
          : undefined;
      chips.push(`Responsável: ${name ?? "selecionado"}`);
    }
    if (controller.state.tagIds.length > 0) {
      const names = controller.state.tagIds
        .map((id) => orgTags.find((t: any) => t.id === id)?.name)
        .filter(Boolean) as string[];
      if (names.length > 0) chips.push(`Tags: ${names.join(", ")}`);
    }
    return {
      search: controller.search,
      responsibleId: controller.responsibleIdEfetivo,
      tagIds: controller.state.tagIds,
      chips,
    };
  }, [controller.search, controller.state.responsibleId, controller.responsibleIdEfetivo, controller.state.tagIds, controller.sections, orgTags, donoForcado]);

  const handleOpenDisparoStage = useCallback(() => {
    setDisparoManualIds([]);
    setDisparoSource("estagio");
    setIsDisparoOpen(true);
  }, []);
  const handleDispararManual = useCallback((leadIds: string[]) => {
    setDisparoManualIds(leadIds);
    setDisparoSource("manual");
    setIsDisparoOpen(true);
  }, []);

  // ── Criação por família (porte dos primaryActions das páginas velhas) ─────
  const [showAddLead, setShowAddLead] = useState(false);
  /** Etapa do "+" ao pé da coluna — o modal de adicionar abre nela. */
  const [addLeadStageId, setAddLeadStageId] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [showSystemSettings, setShowSystemSettings] = useState(false);
  const [removeEntryId, setRemoveEntryId] = useState<string | null>(null);
  const [showCreateOpportunity, setShowCreateOpportunity] = useState(false);
  const [showCreateLead, setShowCreateLead] = useState(false);
  const [showCreateMeeting, setShowCreateMeeting] = useState(false);
  const [showCreateProposal, setShowCreateProposal] = useState(false);

  const removeLead = useRemoveLeadFromCustomPipe();
  const deleteEntry = useDeleteEntry();
  // "Mover etapa pra lixeira" — o motor de delete em massa é chaveado pelas
  // views do trio; hook incondicional (regra de hooks), oferecido só no trio.
  const deleteAllLeadsInPipe = useDeleteAllLeadsInPipe(trioSlug ?? "whatsapp");
  const [stageToDelete, setStageToDelete] = useState<{ id: string; title: string } | null>(null);
  const { allowed: canDeleteCards } = useFeaturePermission("pipeline.delete_cards");

  const isLoading = loadingPipelines || loadingStages;

  // ── Mobile: lista por stage ───────────────────────────────────────────────
  const { isMobile } = useViewport();
  const mobileStages = useMemo(
    () => stages.map((s) => ({ id: s.id, name: s.name, stage_key: s.stage_key, color: s.color ?? undefined })),
    [stages],
  );
  const mobileLeads = useMemo(
    () =>
      stages.flatMap((s) =>
        ((stageData[s.stage_key]?.items ?? []) as FunilEntry[]).map((e) => ({
          id: e.id,
          name: e.lead?.name || "Sem nome",
          company: e.lead?.company || undefined,
          phone: e.lead?.phone || undefined,
          stage_key: e.stage_key,
          created_at: e.created_at,
        })),
      ),
    [stages, stageData],
  );
  const handleMobileLeadClick = useCallback(
    (entryId: string) => {
      const entry = findEntry(entryId);
      if (entry?.lead_id) openDeal(entry.id, entry.lead_id);
    },
    [findEntry, openDeal],
  );
  const handleMobileMove = useCallback(
    (entryId: string, stageKey: string) => {
      const stage = stages.find((s) => s.stage_key === stageKey);
      if (stage) handleMove(entryId, stage);
    },
    [stages, handleMove],
  );

  // ── "Ir para o negócio": a decisão, UMA vez por pedido ────────────────────
  // Depois dela, respostas novas do foco (refetch por invalidação, troca de
  // filtro, "Voltar para Meus") só fixam ou soltam o card, em silêncio: nada de
  // navegar, avisar ou trocar a visão de novo.
  const decidido = useRef<number | null>(null);
  const mostrouTodosNoPedido = useRef<number | null>(null);
  const abrirNegocio = useCallback(
    (entryId: string, leadId: string | null) => openDeal(entryId, leadId),
    [openDeal],
  );

  // Funil que não abre (não existe, desativado, outra org, erro): nada a
  // localizar AGORA. O pedido continua vivo — o "Tentar de novo" pode resolvê-lo.
  const funilSemResolver = !pipeline && !isLoading && !precisaConferir && !fetchingPipelines;

  // Busca demorada: "Localizando o negócio…" (sai em toda saída — ver o hook).
  // Depois do "Mostrando Todos", o aviso dele já diz o que está acontecendo.
  const nonceAtivo = pedidoAtivo?.nonce ?? null;
  useAvisoLocalizando(nonceAtivo, {
    pausado: funilSemResolver,
    aindaEsperando: () => decidido.current !== nonceAtivo && mostrouTodosNoPedido.current !== nonceAtivo,
  });

  useEffect(() => {
    if (!pedidoAtivo || !pipeline || loadingStages || decidido.current === pedidoAtivo.nonce) return;
    const { nonce, entryId, viaTeclado } = pedidoAtivo;
    // "Todos" não bastou para chegar a ele: a visita volta para Meus.
    const desfazerTodos = () => {
      if (mostrouTodosNoPedido.current !== nonce) return;
      setVisaoDaVisita(null);
      toast.dismiss(toastTodos(nonce));
    };
    if (focoQuery.isError) {
      decidido.current = nonce;
      toast.dismiss(toastLocalizando(nonce));
      desfazerTodos();
      notifyError(focoQuery.error, { fallback: "Não foi possível localizar o negócio." });
      return;
    }
    // Só a resposta FRESCA desta viagem decide — nunca placeholder nem cache.
    if (!focoQuery.isSuccess || focoQuery.isFetching || focoQuery.isPlaceholderData) return;

    const decisao = decidirIrAoNegocio(focoQuery.data, {
      pipelineId: pipeline.id,
      etapas: etapasDoBoard,
      mobile: isMobile,
      meusAtivo: donoForcado !== null,
      jaMostrouTodos: mostrouTodosNoPedido.current === nonce,
    });
    const leadId = focoQuery.data?.leadId ?? null;
    const abrir = { label: "Abrir negócio", onClick: () => abrirNegocio(entryId, leadId) };
    toast.dismiss(toastLocalizando(nonce));

    if (decisao.tipo === "mostrar-todos") {
      // Decide de novo com o recorte Todos (a próxima resposta fresca).
      mostrouTodosNoPedido.current = nonce;
      setVisaoDaVisita("todos");
      toast("Mostrando Todos para chegar ao negócio", {
        id: toastTodos(nonce),
        description: "Ele não está em Meus. Ao sair do funil, volta para Meus.",
        duration: 6000,
        action: { label: "Voltar para Meus", onClick: () => setVisaoDaVisita(null) },
      });
      return;
    }

    decidido.current = nonce;
    const id = toastAviso(nonce);
    switch (decisao.tipo) {
      case "indisponivel":
        desfazerTodos();
        toast("Não encontramos este negócio", {
          id,
          description: "Ele pode ter sido excluído ou estar fora do seu acesso.",
        });
        // A linha velha no chat se corrige na volta.
        void queryClient.invalidateQueries({ queryKey: ["lead_all_pipelines"] });
        return;
      case "outro-funil":
        navigate(caminhoDoNegocio({ pipelineId: decisao.pipelineId, entryId }), {
          replace: true,
          state: { viaTeclado },
        });
        return;
      case "filtro-esconde":
        desfazerTodos();
        toast("Este negócio não aparece no quadro", { id, action: abrir });
        return;
      case "etapa-fora":
        desfazerTodos();
        toast("Este negócio está numa etapa desativada", {
          id,
          description: "A etapa dele não aparece no quadro.",
          action: abrir,
        });
        return;
      case "abrir-painel":
        // Celular: a lista não tem o board — abre o negócio.
        abrirNegocio(decisao.entryId, decisao.leadId);
        return;
      case "levar": {
        setViewMode("kanban");
        const lead = focoQuery.data?.linha?.lead as { name?: string | null } | null | undefined;
        setLevarAte({
          entryId: decisao.entryId,
          stageKey: decisao.stageKey,
          nonce,
          viaTeclado,
          nomeDoLead: lead?.name ?? null,
          nomeDaEtapa: stages.find((s) => s.stage_key === decisao.stageKey)?.name ?? null,
        });
        return;
      }
    }
  }, [
    pedidoAtivo,
    pipeline,
    loadingStages,
    focoQuery.isError,
    focoQuery.error,
    focoQuery.isSuccess,
    focoQuery.isFetching,
    focoQuery.isPlaceholderData,
    focoQuery.data,
    etapasDoBoard,
    isMobile,
    donoForcado,
    abrirNegocio,
    queryClient,
    navigate,
    stages,
  ]);

  const naoDeuParaMostrar = useCallback(
    (alvo: AlvoDaCamera) => {
      toast("Não foi possível mostrar o negócio no quadro", {
        id: toastAviso(alvo.nonce),
        action: { label: "Abrir negócio", onClick: () => abrirNegocio(alvo.entryId, focoQuery.data?.leadId ?? null) },
      });
    },
    [abrirNegocio, focoQuery.data?.leadId],
  );

  const handleRemoveEntry = async () => {
    if (!removeEntryId || !pipeline) return;
    // Cópia do card antes de remover: vira poeira só se a remoção der certo.
    const poeira = prepararDissolucao([removeEntryId]);
    try {
      if (ehCustom) {
        await removeLead.mutateAsync({ entry_id: removeEntryId, pipeline_id: pipeline.id });
      } else {
        await deleteEntry.mutateAsync(removeEntryId);
      }
      poeira.dissolver();
      toast.success("Lead removido do funil");
      setRemoveEntryId(null);
    } catch (e) {
      notifyError(e, { fallback: "Não foi possível remover lead." });
    }
  };

  // Timeline: entradas com reunião, fora das etapas de desfecho (por PAPEL).
  const timelineItems = useMemo(() => {
    const closed = new Set(closedStatusKeys);
    return (allItems as any[]).filter((it) => it.meeting_date && !closed.has(it.status));
  }, [allItems, closedStatusKeys]);

  // ── Régua de espera (CX ①) ────────────────────────────────────────────────
  // A página inteira só espera o funil e as etapas; depois disso cada coluna
  // espera sozinha (`FunilColunaSkeleton`). O osso do board tem a forma real
  // (colunas + cards) e cumpre os 300 ms mínimos — nada de spinner central.
  const paginaEsperando = isLoading || (!pipeline && (precisaConferir || fetchingPipelines));
  const esperaDaPagina = useFaseEspera(paginaEsperando);
  // Útil = o board com a 1ª página das colunas na tela (não o skeleton).
  useMarcarUtil("funil", !!pipeline && !paginaEsperando && !loadingBoard);

  if (paginaEsperando || esperaDaPagina.segurando) {
    return (
      <Espera carregando forma={<FunilBoardEmOsso />} frase="Abrindo o funil…" rotulo="Carregando funil">
        {null}
      </Espera>
    );
  }

  // Consulta que falhou não é funil inexistente.
  if (!pipeline && pipelinesError) {
    return (
      <div className="flex flex-col items-center justify-center h-[60vh] gap-4 text-center px-6">
        <AlertTriangle className="w-12 h-12 text-muted-foreground" />
        <h2 className="text-lg font-semibold">Não conseguimos carregar este funil</h2>
        <p className="max-w-sm text-sm text-muted-foreground">
          {userMessageOf(pipelinesError, "Tente de novo em instantes.")}
        </p>
        <Button variant="outline" onClick={() => void refetchPipelines()}>
          Tentar de novo
        </Button>
      </div>
    );
  }

  if (!pipeline) {
    return (
      <div className="flex h-[60vh] flex-col items-center justify-center gap-4 text-center">
        <span className="grid h-12 w-12 place-items-center rounded-2xl bg-muted text-muted-foreground">
          <AlertTriangle className="h-5 w-5" aria-hidden />
        </span>
        <h2 className="text-lg font-bold tracking-tight">Funil não encontrado</h2>
        <Button variant="outline" onClick={() => navigate("/funis")}>
          Ver todos os funis
        </Button>
      </div>
    );
  }

  const periodRange = controller.metricsRange;

  const viewOptions: { value: FunilViewMode; icon: typeof LayoutGrid; label: string }[] = [
    { value: "kanban", icon: LayoutGrid, label: "Kanban" },
    { value: "list", icon: List, label: "Lista" },
    ...(temEtapaMeeting ? [{ value: "timeline" as const, icon: CalendarIcon, label: "Timeline" }] : []),
    { value: "analytics", icon: BarChart3, label: "Analytics" },
  ];

  // O ÚNICO botão de ouro do cabeçalho (V5): a criação típica de cada família.
  const primaryAction = ehCustom ? (
    <Button onClick={() => setShowAddLead(true)}>
      <Plus />
      Adicionar lead
    </Button>
  ) : trioSlug === "whatsapp" ? (
    <Button onClick={() => setShowCreateOpportunity(true)}>
      <Plus />
      Novo negócio
    </Button>
  ) : trioSlug === "confirmacao" ? (
    <Button onClick={() => setShowCreateMeeting(true)}>
      <Plus />
      Nova reunião
    </Button>
  ) : trioSlug === "propostas" ? (
    <Button onClick={() => setShowCreateProposal(true)}>
      <Plus />
      Nova proposta
    </Button>
  ) : undefined;

  return (
    // A pílula de visões é navegação Radix (`Tabs`) e cada visão é o seu
    // `TabsContent` — mesmo `viewMode`, mesmo estado; só ganhou forma.
    <Tabs
      value={viewMode}
      onValueChange={(v) => {
        // "Todos os funis" é a 5ª aba da pílula, mas é outra página (o hub).
        if (v === HUB_TAB) navigate("/funis");
        else setViewMode(v as FunilViewMode);
      }}
      className="space-y-5"
    >
      <FunnelControlBar
        funnelKey={`pipeline:${pipeline.id}`}
        funnelLabel={pipeline.name}
        funnelColor={pipeline.color}
        funnelIcon={pipeline.icon}
        subtitle={pipeline.description || undefined}
        search={controller.search}
        onSearchChange={controller.setSearch}
        scope={
          visaoFunis.disponivel ? (
            <VisaoMeuTodosToggle
              rotulo="Visão dos negócios"
              visao={visaoDaVisita ?? visaoFunis.visao}
              onChange={(v) => {
                // Escolher no controle desfaz o Todos da visita e grava, como sempre.
                setVisaoDaVisita(null);
                visaoFunis.setVisao(v);
              }}
              className="self-start sm:self-auto"
            />
          ) : undefined
        }
        tabs={
          <TabsList variant="pill" aria-label="Visão do funil">
            {stages.length > 0 &&
              viewOptions.map(({ value, icon: Icon, label }) => (
                <TabsTrigger key={value} value={value}>
                  <Icon className="size-4" aria-hidden />
                  {label}
                </TabsTrigger>
              ))}
            <TabsTrigger value={HUB_TAB}>
              <Layers className="size-4" aria-hidden />
              Todos os funis
              {activeFunnelCount > 0 && (
                <span className="rounded-full bg-tinta-3 px-1.5 py-px text-[10px] font-extrabold tabular-nums text-tinta-foreground">
                  {activeFunnelCount}
                </span>
              )}
            </TabsTrigger>
          </TabsList>
        }
        summary={
          metrics.generic ? (
            <div
              className="inline-flex h-[34px] items-center gap-3 whitespace-nowrap rounded-full bg-tinta px-4 text-xs text-tinta-muted shadow-relevo-tinta"
              data-testid="funnel-summary"
            >
              <span>
                Negócios{" "}
                <b className="text-[13px] font-extrabold tabular-nums text-tinta-foreground">
                  {metrics.generic.total.toLocaleString("pt-BR")}
                </b>
              </span>
              <span>
                Conversão{" "}
                <b className="text-[13px] font-extrabold tabular-nums text-tinta-foreground">
                  {metrics.generic.conversionRate.toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%
                </b>
              </span>
            </div>
          ) : undefined
        }
        quickFilters={
          temEtapaMeeting && viewMode !== "analytics"
            ? TIME_OPTIONS.map(({ value, label, icon }) => {
                const active = extra.timeFilter === value;
                return (
                  <FilterChip
                    key={value}
                    icon={icon}
                    active={active}
                    aria-pressed={active}
                    title={value === "overdue" ? "Reuniões atrasadas" : `Reuniões: ${label.toLowerCase()}`}
                    onClick={() => patchExtra({ timeFilter: active ? "all" : value })}
                  >
                    {label}
                  </FilterChip>
                );
              })
            : undefined
        }
        views={
          <FunnelViewsMenu
            viewMode={viewMode}
            onViewModeChange={setViewMode}
            viewOptions={viewOptions}
            pipelineId={pipeline.id}
            currentFilters={currentBoardState}
            defaultFilters={defaultBoardState}
            onApplyFilters={applyBoardState}
            activeViewId={activeViewId}
            onActiveViewChange={handleActiveViewChange}
            // A pílula acima já troca a visão; o menu fica com as views salvas.
            withViewSwitcher={false}
          />
        }
        filters={
          stages.length > 0 && viewMode !== "analytics" ? (
            <KanbanFilterPanel sections={filterSections} onClearAll={handleClearFilters} />
          ) : undefined
        }
        headerActions={
          (ehCustom && customRow) || trioSlug ? (
            <Button
              size="icon"
              variant="outline"
              aria-label="Configurações"
              title="Configurações do funil"
              onClick={() => (trioSlug ? setShowSystemSettings(true) : setShowSettings(true))}
            >
              <Settings2 />
            </Button>
          ) : undefined
        }
        actions={
          <>
            {stages.length > 0 && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    size="icon"
                    variant="outline"
                    className="h-[34px] w-[34px] shrink-0"
                    aria-label="Mais ações do funil"
                    data-testid="funnel-overflow"
                  >
                    <MoreHorizontal />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-60">
                  <DropdownMenuItem onClick={handleOpenDisparoStage}>
                    <Send className="w-4 h-4 mr-2 text-primary" />
                    Disparo
                  </DropdownMenuItem>
                  {trioSlug === "whatsapp" && (
                    <DropdownMenuItem onClick={() => setShowCreateLead(true)}>
                      <Plus className="w-4 h-4 mr-2" />
                      Novo lead
                    </DropdownMenuItem>
                  )}
                  {trioSlug && (
                    <>
                      <DropdownMenuSeparator />
                      <div className="px-2 py-1.5">
                        <AutoCreateLeadToggle />
                      </div>
                    </>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </>
        }
        primaryAction={
          <>
            <VendaAvulsaButton key={pipeline.id} pipelineId={pipeline.id} pipelineName={pipeline.name}
              ligadaNoFunil={pipeline.config?.venda_avulsa !== false} />
            {primaryAction}
          </>
        }
        chips={
          viewMode !== "analytics" ? (
            <FilterChips sections={filterSections} onClearAll={handleClearFilters} />
          ) : null
        }
      />

      {/* Sem GhostLeadsBanner de propósito: `get_pipeline_page` usa INNER JOIN
          com `leads` sob RLS — entry cujo lead o usuário não enxerga nem chega
          na tela, e a contagem da coluna sai do MESMO recorte. */}

      {/* Indicador de período ativo (porte das páginas velhas) */}
      {viewMode !== "analytics" && periodRange && (
        <div className="flex items-center gap-3 rounded-2xl border border-card-border bg-card py-2 pl-2 pr-2 text-sm text-muted-foreground shadow-relevo">
          <IconChip icon={CalendarIcon} tone="gold" />
          <span className="min-w-0 flex-1">
            Exibindo cards criados em{" "}
            <span className="font-semibold text-foreground tabular-nums">{formatPeriodLabel(periodRange)}</span>
          </span>
          <Button
            variant="ghost"
            size="sm"
            className="h-8 rounded-full text-xs"
            onClick={() =>
              controller.setState((s) => ({ ...s, period: createInitialPeriodState() }))
            }
          >
            Ver todos
          </Button>
        </div>
      )}

      {stages.length > 0 ? (
        <>
          <TabsContent value="analytics" className="mt-0">
            <FunilAnalytics
              pipeline={pipeline}
              stages={stages}
              stageData={stageData}
              allItems={allItems}
              metrics={metrics}
              periodRange={periodRange}
              responsibleMembers={responsibleMembers}
            />
          </TabsContent>
          <TabsContent value="timeline" className="mt-0">
            <FunilMeetingTimeline
              meetings={timelineItems}
              stages={stages}
              onMeetingClick={(meeting) => {
                if (meeting.lead_id) openDeal(meeting.id, meeting.lead_id);
              }}
            />
          </TabsContent>
          <TabsContent value="list" className="mt-0">
            {isMobile ? (
              <PipelineListView
                stages={mobileStages}
                leads={mobileLeads}
                onLeadClick={handleMobileLeadClick}
                onMoveLeadToStage={handleMobileMove}
                isLoading={loadingBoard}
              />
            ) : (
              // Desktop: tabela agrupada por etapa (mockup V5), os mesmos cards do quadro.
              <FunilListTable
                stages={stages}
                stageData={stageData}
                onOpen={(entry) => {
                  if (entry.lead_id) openDeal(entry.id, entry.lead_id);
                }}
                onMove={handleMobileMove}
                isLoading={loadingBoard}
              />
            )}
          </TabsContent>
          <TabsContent value="kanban" className="mt-0">
            {isMobile ? (
              <PipelineListView
                stages={mobileStages}
                leads={mobileLeads}
                onLeadClick={handleMobileLeadClick}
                onMoveLeadToStage={handleMobileMove}
                isLoading={loadingBoard}
              />
            ) : (
              <FunilKanban
                pipelineId={pipeline.id}
                stages={stages}
                stageData={stageData}
                filterParams={filterParams}
                focoEntryId={foco?.entryId ?? null}
                levarAte={levarAte}
                viagemFeita={viagemFeita}
                onNaoDeuParaMostrar={naoDeuParaMostrar}
                tecladoAbreCard={irParaNegocioLigado}
                onMove={handleMove}
                onRemoveEntry={canDeleteCards ? (id) => setRemoveEntryId(id) : undefined}
                onClickEntry={(entry) => openDeal(entry.id, entry.lead_id)}
                onCreateInStage={
                  ehCustom
                    ? (stage) => {
                        setAddLeadStageId(stage.id);
                        setShowAddLead(true);
                      }
                    : undefined
                }
                metricsMap={metricsMap}
                onDisparar={handleDispararManual}
                onDeleteAllLeads={
                  trioSlug
                    ? (stageKey, stageTitle) => setStageToDelete({ id: stageKey, title: stageTitle })
                    : undefined
                }
                renderStageBadge={
                  trioSlug
                    ? (col) => {
                        const allCounts = systemWorkflowCounts["__all__"] || { total: 0, active: 0 };
                        const stageCounts = systemWorkflowCounts[col.id] || { total: 0, active: 0 };
                        return (
                          <StageWorkflowsBadgeWrapper
                            pipeType={trioSlug}
                            stageKey={col.id}
                            stageName={col.title}
                            counts={{
                              total: stageCounts.total + allCounts.total,
                              active: stageCounts.active + allCounts.active,
                            }}
                          />
                        );
                      }
                    : undefined
                }
              />
            )}
          </TabsContent>
        </>
      ) : (
        <div className="flex flex-col items-center rounded-panel border border-dashed border-border bg-card/50 px-6 py-14 text-center">
          <span className="mb-4 grid h-12 w-12 place-items-center rounded-2xl bg-muted text-muted-foreground">
            <Kanban className="h-5 w-5" aria-hidden />
          </span>
          <p className="text-base font-bold tracking-tight">Nenhuma etapa configurada</p>
          {ehCustom && customRow ? (
            <>
              <p className="mt-1 text-sm text-muted-foreground">Abra as configurações para criar etapas.</p>
              <Button variant="outline" className="mt-5" onClick={() => setShowSettings(true)}>
                <Settings2 />
                Configurar etapas
              </Button>
            </>
          ) : (
            <p className="mt-1 text-sm text-muted-foreground">Este funil ainda não tem etapas ativas.</p>
          )}
        </div>
      )}

      {/* Diálogos dos fluxos ricos de move (won/lost/reunião/destinos) */}
      {flow.dialogs}

      {/* Modals de criação/gestão por família */}
      {ehCustom && pipeline && stages.length > 0 && (
        <AddLeadToPipeModal
          open={showAddLead}
          onOpenChange={(open) => {
            setShowAddLead(open);
            if (!open) setAddLeadStageId(null);
          }}
          defaultStageId={addLeadStageId}
          pipelineId={pipeline.id}
          pipelineName={pipeline.name}
          stages={stages}
          onMoverCardExistente={(entryId, stageId) => {
            const stage = stages.find((x) => x.id === stageId);
            if (!stage || !findEntry(entryId)) return false;
            flow.requestMove(entryId, stage);
            return true;
          }}
        />
      )}

      {ehCustom && customRow && (
        <CustomPipeSettingsDialog
          open={showSettings}
          onOpenChange={setShowSettings}
          pipeline={customRow}
          stages={stages}
        />
      )}

      {trioSlug && (
        <PipeSettingsDialog
          open={showSystemSettings}
          onOpenChange={setShowSystemSettings}
          pipeType={trioSlug}
          stages={familyStages}
        />
      )}

      {trioSlug === "whatsapp" && (
        <>
          <CreateOpportunityModal
            open={showCreateOpportunity}
            onOpenChange={setShowCreateOpportunity}
            onSuccess={() => {}}
          />
          <LeadModal
            open={showCreateLead}
            onOpenChange={setShowCreateLead}
            lead={null}
            onSuccess={() => {}}
          />
        </>
      )}

      {trioSlug === "confirmacao" && (
        <AddMeetingModal
          open={showCreateMeeting}
          onOpenChange={setShowCreateMeeting}
          onSuccess={() => {}}
        />
      )}

      {trioSlug === "propostas" && (
        <CreateProposalModal
          open={showCreateProposal}
          onOpenChange={setShowCreateProposal}
          onSuccess={() => {}}
        />
      )}

      {isDisparoOpen && pipeline && (
        <DisparoWizard
          open={isDisparoOpen}
          onOpenChange={setIsDisparoOpen}
          context={
            /* Kind canônico da fatia B: UM pipelineId serve qualquer funil —
               os shapes legados (system/custom) seguem aceitos na leitura. */
            { kind: "pipeline", pipelineId: pipeline.id }
          }
          boardFilter={disparoBoardFilter}
          initialSource={disparoSource}
          initialManualLeadIds={disparoManualIds}
        />
      )}

      {/* Mover leads de uma etapa pra lixeira (trio de sistema) */}
      <AlertDialog open={!!stageToDelete} onOpenChange={(open) => { if (!open) setStageToDelete(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Mover leads da etapa "{stageToDelete?.title}" para lixeira</AlertDialogTitle>
            <AlertDialogDescription>
              Todos os leads da etapa "{stageToDelete?.title}" serão movidos para a lixeira. Leads em
              outras etapas não serão afetados. Você pode restaurá-los pela página de lixeira.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              onClick={async () => {
                if (!stageToDelete) return;
                try {
                  const result = await deleteAllLeadsInPipe.mutateAsync({ stageId: stageToDelete.id });
                  setStageToDelete(null);
                  toast.success(
                    result?.deleted
                      ? `${result.deleted} leads movidos para lixeira.`
                      : "Leads movidos para lixeira.",
                  );
                } catch (caught) {
                  notifyError(caught, { fallback: "Não foi possível mover leads para lixeira." });
                }
              }}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {deleteAllLeadsInPipe.isPending ? "Movendo para lixeira..." : "Mover para lixeira"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Confirmar remoção de lead */}
      <AlertDialog open={!!removeEntryId} onOpenChange={() => setRemoveEntryId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remover lead do funil</AlertDialogTitle>
            <AlertDialogDescription>
              O lead será removido deste funil, mas continuará existindo no sistema.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleRemoveEntry}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {(removeLead.isPending || deleteEntry.isPending) && (
                <Loader2 className="w-4 h-4 animate-spin" />
              )}
              Remover
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Tabs>
  );
}

export default function FunilPage() {
  // A navegação já é decidida por pipelines.config.navigation. Slug e UUID
  // resolvem o mesmo funil; acesso de master/loading não representa rollout.
  return (
    <LeadPanelProvider>
      <DealPanelProvider>
        <LeadPanelLayout
          panel={
            <>
              <DealCardPanel />
              <LeadCardPanel />
            </>
          }
        >
          <FunilPageInner />
        </LeadPanelLayout>
      </DealPanelProvider>
    </LeadPanelProvider>
  );
}
