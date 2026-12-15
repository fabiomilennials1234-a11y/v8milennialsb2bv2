import { useMemo, useRef, useState, type MutableRefObject, type ReactNode } from "react";
import { toast } from "sonner";
import { DraggableKanbanBoard, type KanbanColumn } from "@/modules/pipelines/components/kanban/DraggableKanbanBoard";
import { ExportStageDialog } from "@/modules/pipelines/components/kanban/ExportStageDialog";
import {
  CardEffectsHost,
  LeadCard,
  useEntradasEmDesfecho,
  usePrefetchFicha,
  type LeadCardData,
  type LeadMetrics,
} from "@/modules/leads";
import { useIntencao } from "@/shared/espera";
import { marcarInicioNavegacao } from "@/core/perf/medicao";
import { FunilColunaSkeleton } from "./FunilColunaSkeleton";
import { StageWorkflowsBadge } from "@/modules/pipelines/components/kanban/StageWorkflowsBadge";
import { MergedFunnelCardActions } from "@/modules/pipelines/components/kanban/MergedFunnelCardActions";
import { useCustomPipeStageWorkflows, useCustomPipeWorkflowCounts } from "@/modules/workflows/hooks/useStageWorkflows";
import type { StageData } from "@/modules/pipelines/hooks/model/usePaginatedPipeline";
import {
  fetchStageEntryRefs,
  SELECT_ALL_STAGE_CAP,
  type FunilFilterParams,
  type StageEntryRef,
} from "@/modules/pipelines/hooks/model/usePaginatedFunil";
import { useCanDo } from "@/modules/identity";
import { useBulkSelection } from "@/shared/hooks/useBulkSelection";
import { BulkActionBar } from "@/modules/leads/components/bulk-actions/BulkActionBar";
import { useCreateAcaoDoDia } from "@/modules/engagement/hooks/useAcoesDoDia";
import { notifyError } from "@/shared/errors";
import type { CustomPipelineStage } from "@/contracts/pipe";
import { projectSaleValue } from "./funil-card-value";
import { cardClosedAt, cardOutcome } from "./funil-card-outcome";
import type { ClosedGroupingAccessors } from "@/modules/pipelines/lib/closed-outcome-groups";
import { recorteCanonicoDeContagem } from "@/modules/pipelines/lib/stage-counts-query";
import { useFunilDesfechoPorMes } from "@/modules/pipelines/hooks/model/useFunilDesfechoPorMes";
import { useFeatureFlag } from "@/modules/platform/hooks/useFeatureFlag";
import { useEtapasAutomaticasRecolhiveis, useQualificadosHistorico } from "@/modules/platform/feature-flags";
import { etapaGuardaQualificados } from "@/modules/pipelines/lib/qualificados";
import { QualificadosHistorico } from "./QualificadosHistorico";
import { useEtapasMinimizadas } from "@/modules/pipelines/hooks/model/useEtapasMinimizadas";
import { ChegadaAoNegocio } from "./ChegadaAoNegocio";
import type { AlvoDaCamera } from "./useLevarAoNegocio";

/**
 * Card de funil na página unificada — o shape que `get_pipeline_page` devolve,
 * já achatado por `flattenMetadata` (o mesmo dos boards de sistema).
 */
export interface FunilEntry {
  id: string;
  lead_id: string | null;
  stage_key: string;
  notes: string | null;
  created_at: string;
  /** Datas da entrada — recuo de `cardClosedAt` quando o negócio não diz quando fechou. */
  entered_at?: string | null;
  stage_changed_at?: string | null;
  /** Funil mergeado (ADR-0004): dados de reunião achatados do metadata. */
  meeting_date?: string | null;
  /** Valor achatado de `metadata.sale_value` pelo leitor canônico do funil. */
  sale_value?: number | string | null;
  is_confirmed?: boolean;
  metadata?: Record<string, unknown> | null;
  lead?: {
    id: string;
    name: string | null;
    /** Código do cliente no ERP — projetado por `20270921000020`. */
    erp_code?: string | null;
    company: string | null;
    phone: string | null;
    email: string | null;
    origin?: string | null;
    urgency?: string | null;
    faturamento?: string | null;
    avatar_url?: string | null;
    pre_qualification_tier?: string | null;
    qualification_tier?: string | null;
    responsible?: { name?: string | null; avatar_url?: string | null } | null;
    sdr?: { name?: string | null } | null;
    closer?: { name?: string | null } | null;
    pre_sale_responsible?: { name: string | null; avatar_url?: string | null } | null;
    sale_responsible?: { name: string | null; avatar_url?: string | null } | null;
    lead_tags?: Array<{ tag?: { name?: string; color?: string | null } | null }>;
  } | null;
}

interface FunilKanbanProps {
  pipelineId: string;
  stages: CustomPipelineStage[];
  /** Dados paginados por `stage_key` (usePaginatedFunil). */
  stageData: Record<string, StageData>;
  onMove: (entryId: string, stage: CustomPipelineStage) => void;
  onRemoveEntry?: (entryId: string) => void;
  onClickEntry?: (entry: FunilEntry) => void;
  /**
   * Contadores por lead (comentários/checklists) — 2 queries batched sobre os
   * ids CARREGADOS (`useBatchedLeadMetrics`), mesmo custo que o board legado de
   * Qualificação pagava. Opcional: sem o mapa o card só omite os badges.
   */
  metricsMap?: Record<string, LeadMetrics>;
  /**
   * "Disparar" da barra de bulk abre o wizard de Disparo pré-semeado com a
   * seleção (fonte Manual) — porte das páginas de sistema. Sem o handler a
   * barra cai no QuickBlast interno (comportamento antigo do board custom).
   */
  onDisparar?: (leadIds: string[]) => void;
  /**
   * "Mover leads da etapa pra lixeira" (menu da coluna) — porte das páginas de
   * sistema; a página só o oferece onde o delete em massa existe (trio).
   */
  onDeleteAllLeads?: (stageKey: string, stageTitle: string) => void;
  /**
   * Badge de workflows da coluna. Workflows de funil de SISTEMA ainda são
   * configurados por pipe_type (slug) — a página injeta o badge legado aqui;
   * sem override, o badge por pipeline_id (funil custom) é usado.
   */
  renderStageBadge?: (col: { id: string; title: string }) => ReactNode;
  /** "+" ao pé da coluna — só onde a página sabe criar direto na etapa. */
  onCreateInStage?: (stage: CustomPipelineStage) => void;
  /**
   * Recorte ativo do board (`usePaginatedFunil().filterParams`). Presente = o
   * menu da coluna oferece "Selecionar todos desta etapa", que busca a etapa
   * inteira com ESTE recorte — o mesmo que a coluna pagina.
   */
  filterParams?: FunilFilterParams;
  /**
   * "Ir para o negócio": o negócio fixado no topo da coluna (a página já o pôs
   * em `stageData`). Faixa lateral em ouro no card e, se encerrado, a pilha
   * dele abre no mês certo.
   */
  focoEntryId?: string | null;
  /** A chegada a levar até a tela (uma vez por pedido) — câmera + brilho de 5 s. */
  levarAte?: AlvoDaCamera | null;
  /**
   * O nonce da chegada que JÁ aconteceu. Da página, não deste componente: o
   * Kanban desmonta e remonta (aba Lista, breakpoint) e não repete a viagem.
   */
  viagemFeita?: MutableRefObject<number | null>;
  /** O card não apareceu no prazo: a página oferece abrir o negócio. */
  onNaoDeuParaMostrar?: (alvo: AlvoDaCamera) => void;
  /**
   * Enter/Espaço no card focado abrem o negócio, com contorno de foco legível
   * nos dois temas. Piloto do "Ir para o negócio" (a página liga com a flag).
   */
  tecladoAbreCard?: boolean;
}

const NADA_A_FAZER = () => {};

/** Intenção sobre o card antes de aquecer a ficha (dado do servidor). */
const INTENCAO_DO_CARD_MS = 150;
const FRASE_DO_BOARD = "Trazendo os negócios de cada etapa…";

/**
 * Aquece a ficha quando o ponteiro PARA sobre o card (150 ms) ou o card ganha
 * foco — passar por cima a caminho de outro não busca nada; toque também não.
 * `display: contents`: não entra no layout nem no arrasto do card.
 */
function CardComIntencao({ leadId, children }: { leadId: string | undefined; children: ReactNode }) {
  const aquecer = usePrefetchFicha();
  const intencao = useIntencao(() => aquecer(leadId), INTENCAO_DO_CARD_MS);
  return (
    <div className="contents" {...intencao}>
      {children}
    </div>
  );
}

function FunilStageBadge({
  pipelineId,
  stageKey,
  stageName,
  counts,
}: {
  pipelineId: string;
  stageKey: string;
  stageName: string;
  counts?: { total: number; active: number };
}) {
  const { data: workflows } = useCustomPipeStageWorkflows(pipelineId, stageKey);

  return (
    <StageWorkflowsBadge
      total={counts?.total ?? 0}
      active={counts?.active ?? 0}
      workflows={workflows}
      pipelineId={pipelineId}
      stageKey={stageKey}
      stageName={stageName}
    />
  );
}

/**
 * Board da página unificada `/funil/:slug` (SCRUM-632).
 *
 * Fork PAGINADO de `CustomPipelineKanban`: preserva a identidade visual do
 * kanban atual (DraggableKanbanBoard + LeadCard, mesmos tokens) e troca só a
 * fonte de dados — colunas alimentadas por `usePaginatedFunil`, com
 * `hasMore/onLoadMore` por coluna (mata o truncamento de 1.000 do board
 * custom). Na SCRUM-637 o board legado morre e este vira o único.
 *
 * Slots estruturados p/ 633/634 (paridade de sistema): filtros ricos entram
 * pela página (server-side, `PaginatedFilters`); saved views/bulk avançado/
 * métricas de funil se penduram aqui sem tocar na composição das colunas.
 */
export function FunilKanban({
  pipelineId,
  stages,
  stageData,
  onMove,
  onRemoveEntry,
  onClickEntry,
  metricsMap,
  onDisparar,
  onDeleteAllLeads,
  renderStageBadge,
  onCreateInStage,
  filterParams,
  focoEntryId = null,
  levarAte = null,
  viagemFeita,
  onNaoDeuParaMostrar = NADA_A_FAZER,
  tecladoAbreCard = false,
}: FunilKanbanProps) {
  const createAcaoDoDia = useCreateAcaoDoDia();
  const viagemLocal = useRef<number | null>(null);
  // A câmera só parte com o card do pedido JÁ numa coluna (a linha do foco
  // chegou e foi fixada) — e mira a coluna em que ele está AGORA: ele pode ter
  // mudado de etapa (automação, outra pessoa, um arrasto) desde a decisão.
  const etapaDoAlvo = useMemo(() => {
    if (!levarAte) return null;
    for (const [stageKey, slot] of Object.entries(stageData)) {
      if (((slot?.items ?? []) as FunilEntry[]).some((e) => e.id === levarAte.entryId)) return stageKey;
    }
    return null;
  }, [levarAte, stageData]);
  const { allowed: canMovePipe } = useCanDo("move_pipe_record");
  // Workflows pendurados no funil: para custom o trigger_config guarda o
  // pipeline_id + stage_key — a MESMA chave serve aqui. Funil de sistema não
  // guarda por pipeline_id (slot 633/634); a query volta vazia e o badge fica 0.
  const { data: workflowCounts = {} } = useCustomPipeWorkflowCounts(pipelineId);
  const [stageToExport, setStageToExport] = useState<{ id: string; title: string; count: number } | null>(null);
  const bulk = useBulkSelection();
  // Negócios buscados pelo "Selecionar todos desta etapa" — inclusive os que a
  // coluna ainda não carregou. A barra filtra `leadIds` pela seleção e age
  // sobre `entryIds`: id que não estiver nessas listas some em silêncio.
  const [fetchedRefs, setFetchedRefs] = useState<StageEntryRef[]>([]);
  const [selectingStageId, setSelectingStageId] = useState<string | null>(null);

  const selectAllStage = async (stageKey: string) => {
    if (!filterParams) return;
    setSelectingStageId(stageKey);
    try {
      const { refs, truncated } = await fetchStageEntryRefs({ pipelineId, stageKey, filterParams });
      setFetchedRefs((prev) => {
        const known = new Set(prev.map((r) => r.entryId));
        return [...prev, ...refs.filter((r) => !known.has(r.entryId))];
      });
      bulk.addMany(refs.map((r) => r.leadId));
      if (truncated) {
        toast.warning(
          `A etapa passa de ${SELECT_ALL_STAGE_CAP.toLocaleString("pt-BR")} negócios — selecionamos os ${SELECT_ALL_STAGE_CAP.toLocaleString("pt-BR")} mais recentes.`,
        );
      }
    } catch (err) {
      notifyError(err, { fallback: "Não foi possível selecionar a etapa.", context: { feature: "funil-selecionar-etapa" } });
    } finally {
      setSelectingStageId(null);
    }
  };

  const clearSelection = () => {
    bulk.clearSelection();
    setFetchedRefs([]);
  };

  // Cards ganhos e perdidos ficam empilhados na coluna, por mês do desfecho.
  // Exceção: o card cuja onda de ganho/perda ainda vai tocar fica solto até
  // ela acabar — senão a celebração tocaria dentro da pilha fechada.
  const emDesfecho = useEntradasEmDesfecho();
  const closedGrouping = useMemo<ClosedGroupingAccessors<LeadCardData>>(
    () => ({
      outcomeOf: (card) => (emDesfecho.has(card.id) ? null : card.outcome),
      closedAtOf: (card) => card.closedAt,
      amountOf: (card) => card.value,
    }),
    [emDesfecho],
  );

  // Os NÚMEROS da pilha (quantos e quanto, por mês) vêm da etapa inteira —
  // Chamado 172ef046: a pilha somava só os 20 cards carregados. O resumo é da
  // etapa SEM recorte; com qualquer filtro ativo no board ele contaria outra
  // coisa, então não se aplica e a pilha fica no modo parcial ("+", "≥").
  // "Filtro ativo" = o mesmo recorte canônico da contagem das colunas, sem a
  // org. Sem `filterParams` não dá para saber: fica parcial.
  const semFiltro = useMemo(
    () =>
      !!filterParams &&
      Object.keys(recorteCanonicoDeContagem(filterParams)).every((k) => k === "p_org_id"),
    [filterParams],
  );
  // Hotfix Café Jurerê (flag `funil_total_com_filtro`): com filtro ativo, o
  // resumo vem da versão filtrada (mesmo WHERE dos cards). A pilha mostra o
  // total certo sem "Carregar mais", com ou sem filtro.
  const { enabled: totalComFiltro } = useFeatureFlag("funil_total_com_filtro");
  const { porEtapa: desfechoPorEtapa } = useFunilDesfechoPorMes(
    pipelineId,
    totalComFiltro && filterParams && !semFiltro
      ? { enabled: true, filtros: filterParams }
      : { enabled: semFiltro },
  );

  // Destino do "Marcar perdido": papel PRIMEIRO, flag depois — em duas
  // passadas. Um `find` único com OR escolhe por acidente de posição: etapa de
  // falta marcada final_negative que vem antes ganharia da etapa `lost` real,
  // e o botão moveria o card pra onde ele já está (fix portado da main,
  // 46f27b2f — "falta a reunião deixa de contar como perda"). `stage_role` é o
  // mesmo critério que a métrica usa pra contar perda. Stages já chegam só
  // ativas (usePaginatedFunil filtra is_active).
  const lostStageKey = useMemo(
    () =>
      (stages.find((s) => s.stage_role === "lost") ??
        stages.find((s) => (s.stage_role ?? "open") === "open" && s.is_final_negative))
        ?.stage_key ?? null,
    [stages],
  );

  // Ordered lead ids (shift-select em range) — só o que está CARREGADO.
  const loadedLeadIds = useMemo(
    () =>
      stages.flatMap((s) =>
        ((stageData[s.stage_key]?.items ?? []) as FunilEntry[])
          .filter((e) => e.lead_id)
          .map((e) => e.lead_id as string),
      ),
    [stages, stageData],
  );

  // Negócios que a barra enxerga: carregados + buscados pela seleção da etapa.
  const knownRefs = useMemo(() => {
    const byEntry = new Map<string, string>();
    for (const s of stages) {
      for (const e of (stageData[s.stage_key]?.items ?? []) as FunilEntry[]) {
        if (e.lead_id) byEntry.set(e.id, e.lead_id);
      }
    }
    for (const r of fetchedRefs) if (!byEntry.has(r.entryId)) byEntry.set(r.entryId, r.leadId);
    return byEntry;
  }, [stages, stageData, fetchedRefs]);

  const barLeadIds = useMemo(() => [...new Set(knownRefs.values())], [knownRefs]);

  // Papel semântico por `stage_key`, resolvido no CLIENTE a partir das etapas
  // que o board já carregou. É o que aposenta a lista de slugs chumbados do
  // card de reunião: `reuniao_marcada` numa org e `agendado` noutra são a
  // mesma coisa para o produto, e só `stage_role` sabe disso. Resolver aqui
  // mantém `get_pipeline_page` com a MESMA assinatura (S6).
  const stageRoleByKey = useMemo(
    () => new Map(stages.map((s) => [s.stage_key, s.stage_role ?? null])),
    [stages],
  );

  const transformToCard = (entry: FunilEntry): LeadCardData => {
    const lead = entry.lead;
    const meetingDate =
      entry.meeting_date ?? (entry.metadata?.meeting_date as string | undefined) ?? null;
    return {
      id: entry.id,
      name: lead?.name || "Sem nome",
      erpCode: lead?.erp_code ?? null,
      company: lead?.company || null,
      phone: lead?.phone || null,
      email: lead?.email || null,
      origin: lead?.origin ?? undefined,
      urgency: lead?.urgency || null,
      faturamento: lead?.faturamento ?? null,
      value: projectSaleValue(entry),
      responsible: lead?.sale_responsible?.name ?? lead?.pre_sale_responsible?.name ?? null,
      preSaleResponsible: lead?.pre_sale_responsible ?? null,
      saleResponsible: lead?.sale_responsible ?? null,
      avatarUrl: lead?.avatar_url || null,
      // O RPC devolve o tier como texto livre; o card espera o enum — a RLS do
      // banco já garante o domínio (CHECK), então o cast é seguro.
      preQualTier: (lead?.pre_qualification_tier || null) as LeadCardData["preQualTier"],
      qualTier: (lead?.qualification_tier || null) as LeadCardData["qualTier"],
      tags: (lead?.lead_tags ?? [])
        .map((lt) => ({ name: lt.tag?.name ?? "", color: lt.tag?.color || "#888" }))
        .filter((t) => t.name),
      createdAt: entry.created_at,
      notes: entry.notes,
      leadId: entry.lead_id ?? undefined,
      metrics: entry.lead_id ? metricsMap?.[entry.lead_id] : undefined,
      // ── Reunião no card: os BOTÕES de confirmação continuam gateados pela
      // flag `merged_opportunity_funnel` dentro do próprio componente de
      // ações (ADR-0004); a DATA não. Montar amplo é seguro.
      stageKey: entry.stage_key ?? null,
      stageRole: stageRoleByKey.get(entry.stage_key) ?? null,
      // Ganho/perda é o desfecho do NEGÓCIO, não a coluna: o card ganho num
      // funil sem etapa de ganho também pinta de verde. Ver `cardOutcome`.
      outcome: cardOutcome(entry, stageRoleByKey.get(entry.stage_key)),
      closedAt: cardClosedAt(entry),
      emFoco: !!focoEntryId && entry.id === focoEntryId,
      pipelineId,
      meetingDate,
      // ── A reunião no card (S6) ──
      // `date` é a linha de compromisso do card e NENHUM board do repo a
      // preenchia — `parsedDate` era sempre nulo em todo funil. Ela passa a
      // sair da MESMA projeção que o funil mergeado já lia
      // (`metadata.meeting_date`), que é onde o espelho da Agenda grava a
      // reunião marcada. Sem flag de org e sem lista de etapa: a data aparece
      // porque ela existe.
      date: meetingDate,
      confirmationStatus:
        (entry.metadata?.confirmation_status as LeadCardData["confirmationStatus"]) ??
        (entry.is_confirmed ? "confirmado" : "pendente"),
    };
  };

  const etapasAutomaticas = useEtapasAutomaticasRecolhiveis();
  const qualificados = useQualificadosHistorico();
  const { minimizadas, alternar: alternarMinimizada } = useEtapasMinimizadas(pipelineId);

  const columns: KanbanColumn<LeadCardData>[] = useMemo(
    () =>
      stages.map((stage) => {
        const slot = stageData[stage.stage_key];
        const items = ((slot?.items ?? []) as FunilEntry[]).map(transformToCard);
        return {
          // Coluna endereçada por stage_key — a chave que `get_pipeline_page`
          // pagina e que o espelho do banco mantém para as duas famílias.
          id: stage.stage_key,
          title: stage.name,
          color: stage.color || "#64748b",
          role: stage.stage_role ?? null,
          // Só com a flag da org ligada a etapa marcada vira "automática" no
          // quadro; sem ela o campo nem existe e a coluna é a de sempre.
          automatica: etapasAutomaticas.ativa && stage.is_automatic === true ? true : undefined,
          items,
          totalCount: slot?.totalCount ?? items.length,
          hasMore: slot?.hasMore ?? false,
          isFetchingMore: slot?.isFetchingMore ?? false,
          onLoadMore: slot?.fetchMore,
          // Etapa sem linha no resumo = nenhum encerrado nela (exato, zero).
          closedSummary: desfechoPorEtapa ? (desfechoPorEtapa[stage.stage_key] ?? []) : null,
        };
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [stages, stageData, metricsMap, desfechoPorEtapa, focoEntryId, etapasAutomaticas.ativa],
  );

  // Uma coluna só fala pelo board (a 1ª ainda em espera) — as outras mostram
  // o osso caladas, para o leitor de tela não ouvir a frase por etapa.
  const primeiraEmEspera = stages.find((s) => stageData[s.stage_key]?.isLoading)?.stage_key ?? null;

  const findEntry = (entryId: string): FunilEntry | undefined => {
    for (const s of stages) {
      const hit = ((stageData[s.stage_key]?.items ?? []) as FunilEntry[]).find((e) => e.id === entryId);
      if (hit) return hit;
    }
    return undefined;
  };

  return (
    <>
      <DraggableKanbanBoard<LeadCardData>
        columns={columns}
        onStatusChange={(itemId, newStageKey) => {
          const stage = stages.find((s) => s.stage_key === newStageKey);
          if (stage) onMove(itemId, stage);
        }}
        disabled={!canMovePipe}
        minimizadas={etapasAutomaticas.ativa ? minimizadas : undefined}
        onAlternarMinimizada={etapasAutomaticas.ativa ? alternarMinimizada : undefined}
        // Régua de espera por coluna: cada uma pagina sozinha, então cada uma
        // mostra o próprio osso (forma do card real) até a 1ª página chegar.
        renderColumnFooter={(col) => {
          // Etapa que move o card para outro funil (ex.: ✅ Qualificado) não acumula
          // nada na coluna; com a flag da org, o histórico dos que passaram por ela
          // aparece aqui, só leitura.
          const stage = qualificados.ativa ? stages.find((s) => s.stage_key === col.id) : undefined;
          return (
            <>
              {stage && pipelineId && etapaGuardaQualificados(stage) && (
                <QualificadosHistorico pipelineId={pipelineId} stageId={stage.id} />
              )}
              <FunilColunaSkeleton
                carregando={!!stageData[col.id]?.isLoading}
                frase={col.id === primeiraEmEspera ? FRASE_DO_BOARD : undefined}
              />
            </>
          );
        }}
        closedGrouping={closedGrouping}
        revelarId={focoEntryId}
        tecladoAbreCard={tecladoAbreCard}
        onDeleteAllLeads={onDeleteAllLeads}
        onSelectAllStage={filterParams ? (stageKey) => void selectAllStage(stageKey) : undefined}
        selectingStageId={selectingStageId}
        onCreateInColumn={
          onCreateInStage
            ? (stageKey) => {
                const stage = stages.find((s) => s.stage_key === stageKey);
                if (stage) onCreateInStage(stage);
              }
            : undefined
        }
        onExportStage={(stageKey, stageTitle) => {
          const col = columns.find((c) => c.id === stageKey);
          setStageToExport({ id: stageKey, title: stageTitle, count: col?.items.length ?? 0 });
        }}
        renderColumnExtra={(col) => {
          if (renderStageBadge) return renderStageBadge({ id: col.id, title: col.title });
          const allCounts = workflowCounts["__all__"] || { total: 0, active: 0 };
          const stageCounts = workflowCounts[col.id] || { total: 0, active: 0 };
          const merged = {
            total: stageCounts.total + allCounts.total,
            active: stageCounts.active + allCounts.active,
          };
          return (
            <FunilStageBadge
              pipelineId={pipelineId}
              stageKey={col.id}
              stageName={col.title}
              counts={merged}
            />
          );
        }}
        renderCard={(card) => (
          <CardComIntencao leadId={card.leadId || undefined}>
            <LeadCard
              lead={card}
              variant="custom"
              density="compact"
              showValue
              extraActions={
                <MergedFunnelCardActions
                  entryId={card.id}
                  stageKey={card.stageKey}
                  stageRole={card.stageRole}
                  meetingDate={card.meetingDate}
                  confirmationStatus={card.confirmationStatus}
                  lostStageKey={lostStageKey}
                  onMoveStage={(toStage) => {
                    const st = stages.find((s) => s.stage_key === toStage);
                    if (st) onMove(card.id, st);
                  }}
                  leadId={card.leadId}
                  leadName={card.name}
                  leadCompany={card.company}
                  leadPhone={card.phone}
                />
              }
              selected={bulk.isSelected(card.leadId || "")}
              onSelect={(e) => {
                const lid = card.leadId || "";
                if (e.shiftKey) bulk.toggleRange(lid, loadedLeadIds);
                else bulk.toggle(lid);
              }}
              onClick={() => {
                const entry = findEntry(card.id);
                if (!entry) return;
                // A ficha mede "tempo até útil" a partir daqui (src/core/perf).
                marcarInicioNavegacao();
                onClickEntry?.(entry);
              }}
              onRemove={onRemoveEntry ? () => onRemoveEntry(card.id) : undefined}
              onQuickAction={(title) => {
                createAcaoDoDia.mutate({ title, lead_id: card.leadId || undefined });
              }}
            />
          </CardComIntencao>
        )}
      />
      <ExportStageDialog
        open={!!stageToExport}
        onOpenChange={(o) => {
          if (!o) setStageToExport(null);
        }}
        // Modo unificado (SCRUM-633): etapa endereçada por
        // (pipelines.id, pipeline_stages.id) — serve qualquer família.
        stageId={stages.find((s) => s.stage_key === stageToExport?.id)?.id ?? ""}
        stageTitle={stageToExport?.title ?? ""}
        pipelineId={pipelineId}
        leadCount={stageToExport?.count ?? 0}
      />
      {/* SCRUM-611 — o que está marcado aqui são NEGÓCIOS, não pessoas.
          Sem `escopoFunil`, o botão vermelho desta barra mandava a PESSOA para
          a lixeira: ela sumia da lista de Leads, dos outros funis, da carteira
          e do chat — a partir de um clique dado sobre um card de negócio. */}
      {/* Poeira dos cards excluídos — ver `prepararDissolucao`. */}
      <CardEffectsHost />
      {/* "Ir para o negócio": câmera + brilho, e a chegada dita ao leitor de tela. */}
      {levarAte && (
        <ChegadaAoNegocio
          alvo={levarAte}
          etapa={etapaDoAlvo}
          pipelineId={pipelineId}
          registro={viagemFeita ?? viagemLocal}
          onNaoDeu={onNaoDeuParaMostrar}
        />
      )}
      <BulkActionBar
        selectedIds={bulk.selectedIds}
        onClear={clearSelection}
        leadIds={barLeadIds}
        escopoFunil={{
          pipelineId,
          entryIds: [...knownRefs]
            .filter(([, leadId]) => bulk.selectedIds.has(leadId))
            .map(([entryId]) => entryId),
        }}
        onDisparar={
          onDisparar
            ? (leadIds) => {
                onDisparar(leadIds);
                clearSelection();
              }
            : undefined
        }
      />
    </>
  );
}
