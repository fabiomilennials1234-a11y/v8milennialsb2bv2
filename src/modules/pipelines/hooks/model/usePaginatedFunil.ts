import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useCanDo, useCurrentTeamMember, useOrganization } from "@/modules/identity";
import { useRealtimeSubscription } from "@/shared/realtime/useRealtimeSubscription";
import { flattenMetadata } from "./usePipelineEntries";
import {
  MAX_STAGES,
  PAGE_SIZE,
  SEARCH_DEBOUNCE_MS,
  sharedRpcFilterParams,
  type PaginatedFilters,
  type StageData,
} from "./usePaginatedPipeline";
import { executarMoveCustom } from "../custom/useCustomPipelines";
import { useFunilRealtime } from "./useFunilRealtime";
import { fetchStageCounts, stageCountsQueryKey } from "@/modules/pipelines/lib/stage-counts-query";
import {
  fetchPipelineBoard,
  pipelineBoardKey,
  semearQuadroNoCache,
} from "@/modules/pipelines/lib/pipeline-board-query";
import {
  aplicarMoveOtimista,
  cancelarFetchDoMove,
  colunaDoCardNoCache,
  reconciliarMoveNoFunil,
  concluirMoveOtimista,
  reverterMoveOtimista,
  type MoveOtimista,
} from "@/modules/pipelines/lib/funil-move-cache";
import type { CustomPipelineStage } from "@/contracts/pipe";
import { filtersKeyDe, pipelinePageKey } from "@/modules/pipelines/lib/pipeline-page-key";
import {
  nextPipelinePageCursor,
  pipelinePageCursorArgs,
  type PipelinePageCursor,
} from "@/modules/pipelines/lib/pipeline-page-cursor";

/**
 * Board paginado da PÁGINA UNIFICADA `/funil/:slug` (SCRUM-632, F4).
 *
 * Irmão de `usePaginatedPipeline` com uma diferença de endereço: o funil entra
 * por `p_pipeline_id` — o caminho canônico que a SCRUM-626 abriu — e as
 * contagens vêm de `get_pipeline_stage_counts_by_id`, o motor único que serve
 * qualquer funil (system ou custom). O bloco de filtros é o MESMO objeto
 * (`sharedRpcFilterParams`), então badge e cards nunca divergem de recorte.
 *
 * QueryKeys por pipeline_id (padrão 626): `["pipeline-page", pipelineId,
 * stageKey, …]` e `["pipeline-stage-counts", pipelineId, …]`. O prefixo é o
 * mesmo do board legado — quem invalida por prefixo de fora (lead drawer,
 * tags) continua alcançando o board. Move e Realtime DESTA página, ao
 * contrário, endereçam coluna por coluna (`lib/funil-move-cache`).
 *
 * Na W6 (demolição), `usePaginatedPipeline` colapsa neste hook.
 */

/** Chave das etapas de um funil — a mesma da tela e do prefetch. */
export const funilStagesKey = (pipelineId: string | undefined) => ["funil-stages", pipelineId] as const;

/** Etapas ativas do funil, na ordem. Compartilhado com o prefetch do trilho. */
export async function buscarEtapasDoFunil(pipelineId: string | undefined): Promise<CustomPipelineStage[]> {
  if (!pipelineId) return [] as CustomPipelineStage[];

  // Pós-F1 (20270906001000) toda etapa — de sistema ou custom — vive em
  // `pipeline_stages` com FK real pro funil. Uma query serve as duas
  // famílias; o shape devolvido é o contrato `CustomPipelineStage`, que os
  // diálogos reaproveitados (settings/import/disparo) já consomem.
  const { data, error } = await supabase
    .from("pipeline_stages")
    .select(
      "id, organization_id, pipeline_id, stage_key, name, color, position, is_active, is_final_positive, is_final_negative, stage_role, requires_sale_value, is_automatic, target_pipeline_id, target_stage_id, target_pipe_type, target_stage_key, checklist_template_id, created_at, updated_at",
    )
    .eq("pipeline_id", pipelineId)
    .eq("is_active", true)
    .order("position", { ascending: true });

  if (error) throw error;
  return (data ?? []) as unknown as CustomPipelineStage[];
}

/** Etapas de QUALQUER funil, direto da fonte única `pipeline_stages` (F1). */
export function useFunilStages(pipelineId: string | undefined) {
  useRealtimeSubscription("pipeline_stages", ["funil-stages"]);

  return useQuery({
    queryKey: funilStagesKey(pipelineId),
    queryFn: () => buscarEtapasDoFunil(pipelineId),
    enabled: !!pipelineId,
    staleTime: 60_000,
  });
}

/**
 * Ponte de tipo até o regen de `types.ts` — `p_pipeline_id` (626) ainda não
 * existe na assinatura gerada de `get_pipeline_page`, e
 * `get_pipeline_stage_counts_by_id` nem consta. Mesmo padrão documentado em
 * `usePaginatedPipeline.rpcArgs`; morre no próximo `supabase gen types`.
 */
function rpcArgs<T extends object>(params: T): never {
  return params as unknown as never;
}

type RpcPageRow = Record<string, unknown> & { lead?: unknown };

/** Linha do `get_pipeline_page` no formato do card — também a do foco ("Ir para o negócio"). */
export function flattenRpcEntry(row: RpcPageRow) {
  const lead = typeof row.lead === "string" ? JSON.parse(row.lead) : row.lead;
  return flattenMetadata({ ...row, lead });
}

/** Uma página de uma coluna — o queryFn da tela e do prefetch do trilho. */
export async function buscarPaginaDoFunil(
  pipelineId: string,
  stageKey: string,
  filterParams: ReturnType<typeof sharedRpcFilterParams>,
  pageParam: PipelinePageCursor | null,
) {
  const { data, error } = await supabase.rpc(
    "get_pipeline_page",
    rpcArgs({
      ...filterParams,
      p_pipeline_id: pipelineId,
      p_stage_id: stageKey,
      p_page_size: PAGE_SIZE,
      ...pipelinePageCursorArgs(pageParam),
    }),
  );
  if (error) throw error;
  return ((data ?? []) as RpcPageRow[]).map(flattenRpcEntry);
}

/**
 * O quadro numa ida (`get_pipeline_board`): busca e SEMEIA as chaves das
 * colunas e da contagem — as mesmas que a tela e o prefetch leem. Devolve se
 * semeou; `false` = RPC ausente/erro, e as colunas buscam sozinhas como antes.
 * Compartilhado pela tela (`usePaginatedFunil`) e pelo prefetch do trilho.
 */
export async function carregarQuadroDoFunil(
  queryClient: QueryClient,
  args: {
    pipelineId: string;
    organizationId: string;
    stageKeys: readonly string[];
    filterParams: ReturnType<typeof sharedRpcFilterParams>;
  },
): Promise<{ semeado: boolean }> {
  const stageKeys = args.stageKeys.slice(0, MAX_STAGES);
  if (stageKeys.length === 0) return { semeado: false };
  const pedidoEm = Date.now();
  const quadro = await fetchPipelineBoard({
    pipelineId: args.pipelineId,
    stageKeys,
    filterParams: args.filterParams,
    pageSize: PAGE_SIZE,
  });
  if (!quadro) return { semeado: false };
  semearQuadroNoCache(queryClient, {
    pipelineId: args.pipelineId,
    organizationId: args.organizationId,
    filtersKey: filtersKeyDe(args.filterParams),
    stageKeys,
    countsArgs: { ...args.filterParams, p_pipeline_id: args.pipelineId },
    quadro,
    pedidoEm,
    paraCard: flattenRpcEntry,
  });
  return { semeado: true };
}

function useStageSlot(
  pipelineId: string | undefined,
  filterParams: ReturnType<typeof sharedRpcFilterParams>,
  stageKey: string | undefined,
  filtersKey: string,
  organizationId: string | null | undefined,
  enabled: boolean,
) {
  return useInfiniteQuery({
    queryKey: pipelinePageKey(pipelineId, stageKey, organizationId, filtersKey),
    queryFn: ({ pageParam }) => buscarPaginaDoFunil(pipelineId!, stageKey!, filterParams, pageParam),
    initialPageParam: null as PipelinePageCursor | null,
    // Cursor composto (created_at, id): empate de created_at na borda da página
    // não pula mais as irmãs (ver lib/pipeline-page-cursor).
    getNextPageParam: (lastPage) => nextPipelinePageCursor(lastPage, PAGE_SIZE),
    enabled: enabled && !!organizationId && !!pipelineId && !!stageKey,
    staleTime: 30_000,
  });
}

export function usePaginatedFunil(
  pipelineId: string | undefined,
  stages: Array<Pick<CustomPipelineStage, "stage_key">>,
  filters: PaginatedFilters = {},
) {
  const { organizationId, isReady } = useOrganization();
  const queryClient = useQueryClient();
  const [debouncedSearch, setDebouncedSearch] = useState(filters.search ?? "");
  const debounceRef = useRef<ReturnType<typeof setTimeout>>();

  useEffect(() => {
    clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      setDebouncedSearch(filters.search ?? "");
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(debounceRef.current);
  }, [filters.search]);

  // Fonte única (SCRUM-621): cards de qualquer funil vivem em pipeline_entries.
  // Cirúrgico: cada evento invalida só as colunas que toca neste funil.
  useFunilRealtime(pipelineId);

  const filterParams = useMemo(
    () => sharedRpcFilterParams(organizationId ?? "", debouncedSearch, filters),
    // A lista dimensiona cada campo do filtro — espelho de usePaginatedPipeline.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      organizationId,
      debouncedSearch,
      filters.responsibleId,
      filters.tagIds,
      filters.origins,
      filters.urgency,
      filters.productType,
      filters.meetingAfter,
      filters.meetingBefore,
      filters.periodAfter,
      filters.periodBefore,
      filters.closedStatusKeys,
      filters.updatedBefore,
      filters.overdueExcludeStatusKeys,
      filters.statusKeys,
      filters.scheduled,
      filters.qualificationTier,
      filters.preQualificationTier,
      filters.stalledMinDays,
      filters.stalledMaxDays,
    ],
  );

  const filtersKey = useMemo(() => filtersKeyDe(filterParams), [filterParams]);

  const stageKeys = useMemo(() => stages.map((s) => s.stage_key), [stages]);
  const stageKeysDoQuadro = useMemo(() => stageKeys.slice(0, MAX_STAGES), [stageKeys]);

  // O quadro numa ida (1ª página de todas as colunas + contagens), semeando as
  // chaves de sempre. Colunas e contagem só se habilitam DEPOIS dele: com o
  // cache cheio e fresco elas não saem; sem o quadro (RPC ausente/erro) saem
  // como antes. Sem refetch por foco: o quadro é a carga inicial, quem se
  // mantém fresca depois é cada coluna (Realtime, move, fetchMore).
  const quadroHabilitado =
    isReady && !!organizationId && !!pipelineId && stageKeysDoQuadro.length > 0;
  const quadroQuery = useQuery({
    queryKey: pipelineBoardKey(pipelineId, organizationId, filtersKey, stageKeysDoQuadro),
    queryFn: () =>
      carregarQuadroDoFunil(queryClient, {
        pipelineId: pipelineId!,
        organizationId: organizationId!,
        stageKeys: stageKeysDoQuadro,
        filterParams,
      }),
    enabled: quadroHabilitado,
    staleTime: 30_000,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  });
  const quadroResolvido =
    !quadroHabilitado || (!quadroQuery.isFetching && quadroQuery.status !== "pending");
  const aguardandoQuadro = !quadroResolvido;

  // Chave/busca compartilhadas com o cabeçalho (`useFunilMetrics`): mesmo
  // recorte ⇒ mesma chave ⇒ uma ida só no mount (ver `stage-counts-query`).
  const countsArgs = useMemo(
    () => ({ ...filterParams, p_pipeline_id: pipelineId ?? "" }),
    [filterParams, pipelineId],
  );
  const countsQuery = useQuery({
    queryKey: stageCountsQueryKey(pipelineId, countsArgs),
    queryFn: () => fetchStageCounts(countsArgs),
    enabled: isReady && !!organizationId && !!pipelineId && quadroResolvido,
    staleTime: 30_000,
  });

  const stageCounts = countsQuery.data ?? {};

  // Fixed-slots (mesma regra do board legado): sempre MAX_STAGES hooks,
  // habilita só os ativos — a contagem de hooks por render nunca muda.
  /* eslint-disable react-hooks/rules-of-hooks */
  const stageQueries: ReturnType<typeof useStageSlot>[] = [];
  for (let i = 0; i < MAX_STAGES; i++) {
    const key = stageKeys[i];
    stageQueries.push(
      useStageSlot(
        pipelineId,
        filterParams,
        key,
        filtersKey,
        organizationId,
        isReady && !!organizationId && i < stageKeys.length && quadroResolvido,
      ),
    );
  }
  /* eslint-enable react-hooks/rules-of-hooks */

  const stageData = useMemo(() => {
    const map: Record<string, StageData> = {};
    for (let i = 0; i < stageKeys.length && i < MAX_STAGES; i++) {
      const key = stageKeys[i];
      const q = stageQueries[i];
      const items = q.data?.pages.flat() ?? [];
      map[key] = {
        items,
        totalCount: stageCounts[key] ?? items.length,
        hasMore: q.hasNextPage ?? false,
        isFetchingMore: q.isFetchingNextPage,
        fetchMore: () => {
          if (q.hasNextPage && !q.isFetchingNextPage) q.fetchNextPage();
        },
        // Coluna desligada esperando o quadro não é "carregada vazia".
        isLoading: q.isLoading || (aguardandoQuadro && !q.data),
      };
    }
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stageKeys, ...stageQueries.map((q) => q.data), stageCounts, aguardandoQuadro]);

  const isLoadingCounts = countsQuery.isLoading || (aguardandoQuadro && !countsQuery.data);
  const isLoading =
    isLoadingCounts ||
    stageQueries.some(
      (q, i) => i < stageKeys.length && (q.isLoading || (aguardandoQuadro && !q.data)),
    );

  return {
    stageData,
    stageCounts,
    isLoading,
    isLoadingCounts,
    organizationId,
    /** Recorte ativo — quem busca a etapa inteira (selecionar todos) reusa o MESMO. */
    filterParams,
  };
}

export type FunilFilterParams = ReturnType<typeof sharedRpcFilterParams>;

/** Teto do "Selecionar todos desta etapa": acima disso a barra age sobre os primeiros. */
export const SELECT_ALL_STAGE_CAP = 5_000;
/** Linhas por ida — o PostgREST corta resposta de RPC em 1.000 (db-max-rows). */
const SELECT_ALL_PAGE_SIZE = 1_000;

export interface StageEntryRef {
  entryId: string;
  leadId: string;
}

/**
 * Todos os negócios de UMA etapa dentro do recorte ativo, inclusive os que a
 * coluna ainda não carregou. Pagina `get_pipeline_page` pelo mesmo cursor
 * composto `(created_at, id)` que a coluna usa, com os mesmos filtros — o que
 * se seleciona é exatamente o que a coluna mostraria rolando até o fim,
 * inclusive negócios empatados no mesmo `created_at` na borda da página.
 */
export async function fetchStageEntryRefs({
  pipelineId,
  stageKey,
  filterParams,
  cap = SELECT_ALL_STAGE_CAP,
  pageSize = SELECT_ALL_PAGE_SIZE,
}: {
  pipelineId: string;
  stageKey: string;
  filterParams: FunilFilterParams;
  cap?: number;
  pageSize?: number;
}): Promise<{ refs: StageEntryRef[]; truncated: boolean }> {
  const refs: StageEntryRef[] = [];
  let cursor: PipelinePageCursor | null = null;
  for (;;) {
    const { data, error } = await supabase.rpc(
      "get_pipeline_page",
      rpcArgs({
        ...filterParams,
        p_pipeline_id: pipelineId,
        p_stage_id: stageKey,
        p_page_size: pageSize,
        ...pipelinePageCursorArgs(cursor),
      }),
    );
    if (error) throw error;
    const rows = (data ?? []) as Array<{ id: string; lead_id: string | null; created_at: string }>;
    for (const row of rows) {
      if (!row.lead_id) continue;
      if (refs.length >= cap) return { refs, truncated: true };
      refs.push({ entryId: row.id, leadId: row.lead_id });
    }
    const next = nextPipelinePageCursor(rows, pageSize);
    if (!next) return { refs, truncated: false };
    cursor = next;
  }
}

/** Variáveis do move na página unificada. */
export interface MoverCardNoFunilVars {
  entryId: string;
  /** `pipeline_stages.id` (uuid) — o caminho custom move por ele. */
  stageId: string;
  /**
   * `pipeline_stages.stage_key` — o caminho system escreve a key e o espelho
   * `trg_pe_stage_mirror` resolve o `stage_id` (types.ts gerado de prod ainda
   * não conhece a coluna `stage_id`; escrever a key é o caminho tipado E o que
   * os gatilhos de métrica já escutam). Também é a coluna de destino no cache.
   */
  stageKey: string;
  /**
   * O chamador já aplicou o otimismo (`aplicarMoveOtimista`) e é dono do
   * rollback — caso do `completarMove`, que move o card ANTES de gravar o
   * metadata do desfecho. Aqui o hook não aplica nem reverte; só reconcilia.
   */
  otimistaDoChamador?: MoveOtimista;
}

interface MoverCardContext {
  /** Otimismo aplicado por ESTE hook (rollback é dele). */
  move: MoveOtimista | null;
  fromStage: string | null;
  /** Recusado antes de escrever (sem permissão): nada mudou no banco. */
  negado?: boolean;
}

/**
 * Move de card na página unificada — um destino, dois caminhos:
 *
 *   custom  → `executarMoveCustom` (a MESMA escrita de
 *             `useMoveLeadInCustomPipe`: auto-transition de etapa final,
 *             gatilhos de workflow, integração carteira) — sem o `onSuccess`
 *             de invalidação ampla daquele hook;
 *   system  → UPDATE direto em `pipeline_entries` (fonte única, SCRUM-621): a
 *             MESMA linha que as views `pipe_*` escrevem, então os gatilhos de
 *             métrica/venda disparam idêntico.
 *
 * Cache (`lib/funil-move-cache`):
 *   onMutate  → card muda de coluna na hora (otimismo) + eco registrado;
 *   onError   → rollback fiel do snapshot;
 *   onSettled → UMA reconciliação: colunas de origem e destino + contagem
 *               deste funil; o resto só marcado como velho.
 */
export function useMoverCardNoFunil(pipeline: { id: string; type: "system" | "custom" } | null | undefined) {
  const queryClient = useQueryClient();
  const movePermission = useCanDo("move_pipe_record");
  const { data: teamMember } = useCurrentTeamMember();

  return useMutation<{ lead_id?: string | null } | null, Error, MoverCardNoFunilVars, MoverCardContext>({
    onMutate: async ({ entryId, stageKey, otimistaDoChamador }) => {
      if (!pipeline) return { move: null, fromStage: null };
      if (otimistaDoChamador) {
        return { move: null, fromStage: otimistaDoChamador.snapshot.fromStage };
      }
      // Sem permissão o mutationFn recusa — não pisca o card à toa.
      if (!movePermission.allowed) return { move: null, fromStage: null, negado: true };
      const origem = colunaDoCardNoCache(queryClient, pipeline.id, entryId);
      await cancelarFetchDoMove(queryClient, { pipelineId: pipeline.id, stages: [origem, stageKey], entryId });
      const move = aplicarMoveOtimista(queryClient, { pipelineId: pipeline.id, entryId, toStage: stageKey });
      return { move, fromStage: move.snapshot.fromStage ?? origem };
    },
    mutationFn: async ({ entryId, stageId, stageKey }) => {
      if (!pipeline) throw new Error("Funil não carregado");

      if (!movePermission.allowed) {
        throw new Error(
          movePermission.isLoading
            ? "Permissões ainda carregando — tente novamente"
            : "Sem permissão para mover registros no pipe",
        );
      }

      if (pipeline.type === "custom") {
        if (!teamMember?.organization_id) throw new Error("Organização não encontrada");
        return executarMoveCustom(
          { entry_id: entryId, pipeline_id: pipeline.id, stage_id: stageId },
          teamMember.organization_id,
        );
      }

      const { data, error } = await supabase
        .from("pipeline_entries")
        .update({ stage_key: stageKey, stage_changed_at: new Date().toISOString() })
        .eq("id", entryId)
        .select()
        .single();

      if (error) throw error;
      return data;
    },
    onSuccess: (_data, _vars, context) => {
      if (context?.move) concluirMoveOtimista(queryClient, context.move);
    },
    onError: (_err, _vars, context) => {
      if (context?.move) reverterMoveOtimista(queryClient, context.move);
    },
    onSettled: (data, _err, vars, context) => {
      // Negado por permissão: nenhuma escrita, nada a reconciliar.
      if (!pipeline || context?.negado) return;
      reconciliarMoveNoFunil(queryClient, {
        pipelineId: pipeline.id,
        entryId: vars.entryId,
        leadId: data?.lead_id ?? null,
        fromStage: context?.fromStage ?? null,
        toStage: vars.stageKey,
      });
    },
  });
}
