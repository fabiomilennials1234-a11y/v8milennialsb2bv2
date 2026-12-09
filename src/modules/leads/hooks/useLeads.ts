import { useQuery, useMutation, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type { Tables, TablesInsert, TablesUpdate } from "@/integrations/supabase/types";
import { useOrganization } from "@/modules/identity";
import { track } from "@/lib/analytics";
import { useCanDo } from "@/modules/identity";
import { normalizePhone } from "@/lib/normalizePhone";
import { useIdentity } from "@/modules/identity";
import { OptimisticLockConflictError, isPostgrestNoRows } from "@/modules/platform/lib/optimistic-lock";
import { applyLeadListFilters, type FiltrosFicha } from "../lib/lead-list-filters";
import { fonteDeLeads } from "../lib/leads-fonte";
import { PAGINA_IDS, lerTodosOsIds, type OpcoesLeituraDeIds } from "../lib/selecao-do-filtro";
import { applyLeadListSort, DEFAULT_LEAD_SORT, type LeadListSort } from "../lib/lead-list-sort";
import type { LeadRelacao } from "../lib/lead-relacao-situacao";
import { leadsKeys } from "../lib/leads-query-keys";
import { prepareLeadForCreate } from "../lib/lead-create-payload";
import { EMPTY_COUNT, runCappedCount, type CappedCount } from "../lib/capped-count";
import { useLeadsRealtime } from "./useLeadsRealtime";
import { buscarLeadIdsPorTelefoneSecundario } from "./useLeadPhones";
import { buscarLeadIdsPorDocumento } from "./useLeadDocument";

/**
 * Leads achados pelo que NÃO é coluna de `leads`: telefone secundário
 * (`lead_phones`) e CPF/CNPJ (`lead_documents`, principal e extras). Entram no
 * mesmo `or()` da busca. As duas consultas vão em paralelo.
 */
async function buscarLeadIdsSecundarios(
  queryClient: QueryClient,
  organizationId: string,
  search: string | null | undefined,
): Promise<string[]> {
  const [telefones, documentos] = await Promise.all([
    buscarLeadIdsPorTelefoneSecundario(queryClient, organizationId, search),
    buscarLeadIdsPorDocumento(queryClient, organizationId, search),
  ]);
  return [...new Set([...telefones, ...documentos])];
}
import { coDonosDoFiltro } from "./useLeadOwners";
import { comEmbedDosDonos } from "../lib/lead-owners";

export type Lead = Tables<"leads">;
export type LeadInsert = TablesInsert<"leads">;
export type LeadUpdate = TablesUpdate<"leads">;

const LEADS_PAGE_SIZE = 50;

export interface LeadsFilterParams {
  page?: number;
  searchQuery?: string;
  filterOrigin?: string;
  filterQualification?: string;
  /** Gaveta: lead | cliente | perdido | indefinido, ou "all". Recorta no BANCO. */
  filterClassificacao?: string;
  /** A org classifica por ERP? Decide a FONTE do recorte Lead x Cliente. */
  usaLeiDoErp?: boolean;
  /** Piloto da página da Café Jurerê, habilitado por flag da organização. */
  usaCadastroErpCafeJurere?: boolean;
  /** A org tem a Lista fria (flag)? Só então a lista separa a seção. */
  usaListaFria?: boolean;
  filterUf?: string;
  /** `"com"` / `"sem"` agenda (coluna `tem_agenda`); ver `lead-list-filters`. */
  filterAgenda?: "all" | "com" | "sem";
  /** Instante ISO (inclusive) — limite inferior de `created_at`. */
  createdFrom?: string;
  /** Instante ISO (inclusive) — limite superior de `created_at`. */
  createdTo?: string;
  /**
   * Ordenação da lista (ADR-0024 decisão 2). Catálogo fechado e regra de
   * desempate em `../lib/lead-list-sort`. Ausente = a ordem de sempre.
   *
   * Só `useLeads` usa. `useLeadsCount` não recebe de propósito: contagem não
   * depende de ordem, e incluí-la lá invalidaria o cache do total a cada
   * clique no cabeçalho — três `count(*)` a mais por clique, de graça.
   */
  sort?: LeadListSort;
  /** `"unassigned"` recorta leads sem responsável nas quatro colunas. */
  filterAssignment?: "all" | "unassigned";
  /**
   * Dono da conta: id de `team_member`, `"all"` (sem filtro) ou `"none"` (sem
   * dono). Semântica — e a razão de não ser o mesmo que `filterAssignment` —
   * em `../lib/lead-list-filters`.
   */
  filterResponsible?: string;
  /**
   * Org com N donos por lead (flag `lead_owners_n_donos`, Chamado 793f4b05):
   * a lista traz os donos (embed `lead_owners`) e o filtro de dono casa
   * qualquer um. Ausente/false = a lista de sempre, sem leitura extra.
   */
  donosMultiplos?: boolean;
  /** Filtros da aba de filtros da Ficha do Parceiro (situação, cidade, etiquetas, negócios, telefone). */
  ficha?: FiltrosFicha;
}

/**
 * Apply shared filters (tenancy + list filters) to a Supabase query builder.
 * Used by both useLeads and useLeadsCount to ensure consistency.
 *
 * A semântica dos filtros visíveis vive em `applyLeadListFilters`
 * (`../lib/lead-list-filters`) — fonte única compartilhada com a exportação.
 */
function applyLeadsFilters(
  query: any,
  organizationId: string,
  filters: Omit<LeadsFilterParams, "page">,
  secondaryPhoneLeadIds?: string[],
  coOwnedLeadIds?: string[],
) {
  query = query
    .eq("organization_id", organizationId)
    .or("is_shadow.is.null,is_shadow.eq.false");
  const { ficha, ...resto } = filters;
  return applyLeadListFilters(query, { ...resto, ...ficha, secondaryPhoneLeadIds, coOwnedLeadIds });
}

/**
 * Fetch leads filtered by current user's organization — COM PAGINAÇÃO E FILTROS SERVER-SIDE
 * SECURITY: Always filters by organization_id to ensure data isolation
 * Retorna até LEADS_PAGE_SIZE leads por página.
 */
export function useLeads(params: LeadsFilterParams = {}, options: { enabled?: boolean } = {}) {
  const { page = 0, searchQuery, filterOrigin, filterQualification, filterClassificacao, usaLeiDoErp, usaCadastroErpCafeJurere, usaListaFria, filterUf, filterAgenda, createdFrom, createdTo, filterAssignment, filterResponsible, donosMultiplos, ficha, sort = DEFAULT_LEAD_SORT } = params;
  const { organizationId, isReady } = useOrganization();
  const queryClient = useQueryClient();
  const enabled = isReady && options.enabled !== false;
  const filters = { searchQuery, filterOrigin, filterQualification, filterClassificacao, usaLeiDoErp, usaCadastroErpCafeJurere, usaListaFria, filterUf, filterAgenda, createdFrom, createdTo, filterAssignment, filterResponsible, ...(donosMultiplos ? { donosMultiplos } : {}), ...(ficha ? { ficha } : {}) };
  const queryKey = leadsKeys.list(organizationId, page, filters, sort);

  // UM canal (em `leads`), classificado por evento — ver `useLeadsRealtime`.
  // Sem org resolvida não há canal (sem org não há filtro de org). Com a lista
  // desligada (aba Clientes) o canal fica: as contagens das abas e os cards
  // continuam na tela; só o alvo da lista sai.
  useLeadsRealtime({
    organizationId,
    listKey: queryKey,
    pageSize: LEADS_PAGE_SIZE,
    sort,
    mode: usaCadastroErpCafeJurere ? "cafe" : usaLeiDoErp ? "erp" : "relacao",
    enabled: isReady && !!organizationId,
    listEnabled: enabled,
  });

  return useQuery({
    queryKey,
    queryFn: async () => {
      if (!organizationId) {
        console.warn("[useLeads] No organization_id available - returning empty array");
        return [];
      }

      const from = page * LEADS_PAGE_SIZE;
      const to = from + LEADS_PAGE_SIZE - 1;

      let query = fonteDeLeads(supabase, comEmbedDosDonos(`
          *,
          responsible:team_members!leads_responsible_id_fkey(id, name),
          sdr:team_members!leads_sdr_id_fkey(id, name),
          closer:team_members!leads_closer_id_fkey(id, name),
          pre_sale_responsible:team_members!leads_pre_sale_responsible_id_fkey(id, name),
          sale_responsible:team_members!leads_sale_responsible_id_fkey(id, name),
          lead_tags(
            tag:tags(id, name, color)
          )
        `, !!donosMultiplos), ficha);

      // Telefone secundário (lead_phones) — Chamado 82c50502.
      const [secundarios, coDonos] = await Promise.all([
        buscarLeadIdsSecundarios(queryClient, organizationId, searchQuery),
        coDonosDoFiltro(organizationId, filters),
      ]);
      query = applyLeadsFilters(query, organizationId, filters, secundarios, coDonos);

      // Sempre com desempate por `id` — ver `lib/lead-list-sort`. Sem ele a
      // paginação por OFFSET repete linha entre páginas dentro de um empate,
      // e em prod há um grupo de 643 leads com o mesmo `created_at`.
      const { data, error } = await applyLeadListSort(query, sort).range(from, to);

      if (error) throw error;

      // A Relação da página:
      //   - lei da Relação: `relacao_negocios` é COLUNA (gravada por trigger) e
      //     já vem no `*` — nenhuma consulta extra;
      //   - lei do ERP: a coluna não vale; a página deriva do ERP (`undefined`);
      //   - Café Jurerê: a gaveta é CALCULADA na leitura e não vem no `*` —
      //     consulta estreita só para os ids da página.
      // A coluna ainda não está nos tipos gerados; por isso o cast estreito.
      if (!usaCadastroErpCafeJurere) {
        return data.map((lead) => ({
          ...lead,
          relacao_negocios: usaLeiDoErp ? undefined : (lead as { relacao_negocios?: LeadRelacao }).relacao_negocios,
        }));
      }
      const relacoes = new Map<string, LeadRelacao>();
      if (data.length > 0) {
        const { data: rows, error: relationError } = await supabase
          .from("leads")
          .select("id, classificacao_cafe_jurere")
          .eq("organization_id", organizationId)
          .in("id", data.map((lead) => lead.id))
          .returns<Array<{ id: string; classificacao_cafe_jurere?: LeadRelacao }>>();
        if (relationError) throw relationError;
        for (const row of rows ?? []) {
          if (row.classificacao_cafe_jurere) relacoes.set(row.id, row.classificacao_cafe_jurere);
        }
      }
      return data.map((lead) => ({ ...lead, relacao_negocios: relacoes.get(lead.id) }));
    },
    enabled,
    staleTime: 5 * 60 * 1000, // 5 minutos
  });
}

/**
 * Quantos leads casam com o recorte (para paginação e abas) — COM OS MESMOS
 * FILTROS da lista, e com TETO: acima de `LEADS_COUNT_CAP` devolve
 * `{ capped: true }` em vez do total. Ver `lib/capped-count`.
 */
export function useLeadsCount(filters: Omit<LeadsFilterParams, "page"> = {}, options: { enabled?: boolean } = {}) {
  const { searchQuery, filterOrigin, filterQualification, filterClassificacao, usaLeiDoErp, usaCadastroErpCafeJurere, usaListaFria, filterUf, filterAgenda, createdFrom, createdTo, filterAssignment, filterResponsible, donosMultiplos, ficha } = filters;
  const { organizationId, isReady } = useOrganization();
  const queryClient = useQueryClient();
  const recorte = { searchQuery, filterOrigin, filterQualification, filterClassificacao, usaLeiDoErp, usaCadastroErpCafeJurere, usaListaFria, filterUf, filterAgenda, createdFrom, createdTo, filterAssignment, filterResponsible, ...(donosMultiplos ? { donosMultiplos } : {}), ...(ficha ? { ficha } : {}) };

  return useQuery<CappedCount>({
    queryKey: leadsKeys.count(organizationId, recorte),
    queryFn: async () => {
      if (!organizationId) return EMPTY_COUNT;
      const [secundarios, coDonos] = await Promise.all([
        buscarLeadIdsSecundarios(queryClient, organizationId, searchQuery),
        coDonosDoFiltro(organizationId, recorte),
      ]);
      const query = applyLeadsFilters(fonteDeLeads(supabase, "id", ficha), organizationId, recorte, secundarios, coDonos);
      return runCappedCount(query);
    },
    enabled: isReady && options.enabled !== false,
    staleTime: 60000, // 1 minuto
  });
}

/**
 * TODOS os ids que o recorte da lista pega — para "Selecionar todos os que
 * batem com os filtros". Monta a query PELA MESMA `applyLeadsFilters` da lista
 * (busca por telefone secundário e co-donos inclusos), então o conjunto é o que
 * a tela mostra, não uma aproximação. Cursor por `id`; ver `lib/selecao-do-filtro`.
 */
export async function buscarTodosOsIdsDoFiltro(
  queryClient: QueryClient,
  organizationId: string,
  filters: Omit<LeadsFilterParams, "page" | "sort">,
  opcoes: OpcoesLeituraDeIds = {},
) {
  const [secundarios, coDonos] = await Promise.all([
    buscarLeadIdsSecundarios(queryClient, organizationId, filters.searchQuery),
    coDonosDoFiltro(organizationId, filters),
  ]);
  return lerTodosOsIds((depoisDe) => {
    let q = applyLeadsFilters(fonteDeLeads(supabase, "id", filters.ficha), organizationId, filters, secundarios, coDonos);
    if (depoisDe) q = q.gt("id", depoisDe);
    return q.order("id", { ascending: true }).limit(PAGINA_IDS);
  }, opcoes);
}

export { LEADS_PAGE_SIZE };

/**
 * Busca UM lead pelo id, com os mesmos joins que `useLeadByPhone` traz.
 *
 * POR QUE EXISTE. O painel de contexto do chat sempre resolveu o lead a partir
 * do TELEFONE (`useLeadByPhone`) — o que bastava enquanto todo canal do inbox
 * era WhatsApp. Uma conversa de Instagram não tem telefone e mesmo assim pode
 * ter lead: o vínculo vive em `lead_social_identities` e chega ao front já
 * resolvido como `lead_id`. Sem este hook o painel teria o id e nenhuma forma
 * de carregar a ficha.
 *
 * O shape devolvido é DELIBERADAMENTE o mesmo de `useLeadByPhone`, porque os
 * dois alimentam exatamente os mesmos consumidores (`ContextPanelTabInfo`,
 * header do painel). Dois shapes para o mesmo painel seria a próxima
 * divergência.
 *
 * SECURITY: filtra por `organization_id` — id de lead é adivinhável o bastante
 * para não ser credencial. `deleted_at` fora: lead na lixeira não é lead.
 */
export function useLeadById(leadId: string | null) {
  const { organizationId, isReady } = useOrganization();

  return useQuery({
    queryKey: ["lead_by_id", leadId, organizationId],
    queryFn: async () => {
      if (!leadId || !organizationId) return null;

      const { data, error } = await supabase
        .from("leads")
        .select(`
          *,
          responsible:team_members!leads_responsible_id_fkey(id, name),
          sdr:team_members!leads_sdr_id_fkey(id, name),
          closer:team_members!leads_closer_id_fkey(id, name),
          lead_tags(tag:tags(id, name, color))
        `)
        .eq("id", leadId)
        .eq("organization_id", organizationId)
        .is("deleted_at", null)
        .maybeSingle();

      if (error) {
        console.error("Erro ao buscar lead por id:", error);
        return null;
      }

      return data;
    },
    enabled: !!leadId && !!organizationId && isReady,
  });
}

/**
 * Create a new lead
 * SECURITY: Automatically sets organization_id from current user's context
 * Never trust organization_id from client input
 */
export function useCreateLead() {
  const queryClient = useQueryClient();
  const { organizationId } = useOrganization();
  const createPermission = useCanDo("create_lead");
  const identity = useIdentity();

  return useMutation({
    mutationFn: async (lead: LeadInsert) => {
      if (!organizationId) {
        throw new Error("Cannot create lead: No organization context");
      }
      if (!createPermission.allowed) {
        throw new Error(createPermission.isLoading
          ? "Permissões ainda carregando — tente novamente"
          : "Sem permissão para criar leads");
      }
      
      // SECURITY: Always override organization_id with current user's org
      // Never trust the organization_id from the input
      // Dono e id nascem aqui; sem RETURNING — ver `lead-create-payload`.
      const securedLead = prepareLeadForCreate(
        {
          ...lead,
          organization_id: organizationId, // Force organization_id
        },
        { teamMemberId: identity.teamMemberId, isAdmin: identity.isAdmin },
      );

      const { error } = await supabase.from("leads").insert(securedLead);

      if (error) throw error;
      return securedLead;
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["leads"] });
      track({ event: "lead_created", organizationId: organizationId!, entityType: "lead", entityId: data.id });
    },
  });
}

/**
 * Chave-raiz de `useLeadResponsibleMap` (communication). String literal de
 * propósito: importar de `modules/communication` criaria dependência
 * leads→communication que o dependency-cruiser barra.
 */
export const LEAD_RESPONSIBLE_MAP_KEY = "lead-responsible-map";

/** Campos de `leads` que o mapa de responsáveis do inbox lê. */
const RESPONSAVEL_FIELDS = ["responsible_id", "sale_responsible_id", "pre_sale_responsible_id"] as const;

/** O patch escreve algum campo de responsável? Decide se o inbox precisa reler. */
export function patchTocaResponsavel(patch: object): boolean {
  return RESPONSAVEL_FIELDS.some((field) => field in patch);
}

/**
 * Update an existing lead
 * SECURITY: Filters by organization_id to prevent cross-tenant updates
 */
export function useUpdateLead() {
  const queryClient = useQueryClient();
  const { organizationId } = useOrganization();
  
  return useMutation({
    mutationFn: async ({
      id,
      expectedUpdatedAt,
      ...updates
    }: LeadUpdate & { id: string; expectedUpdatedAt?: string }) => {
      if (!organizationId) {
        throw new Error("Cannot update lead: No organization context");
      }

      // SECURITY: Remove organization_id from updates to prevent tampering
      const { organization_id: _, ...safeUpdates } = updates as LeadUpdate & { organization_id?: string };

      // Optimistic lock (#307): when caller passes the original
      // updated_at, the UPDATE is conditional on it still matching —
      // a concurrent write nullifies the row count and PostgREST
      // returns PGRST116 from .single().
      let query = supabase
        .from("leads")
        .update(safeUpdates)
        .eq("id", id)
        // SECURITY: Ensure lead belongs to user's organization
        .eq("organization_id", organizationId);
      if (expectedUpdatedAt) {
        query = query.eq("updated_at", expectedUpdatedAt);
      }
      const { data, error } = await query.select().single();

      if (error) {
        if (expectedUpdatedAt && isPostgrestNoRows(error)) {
          throw new OptimisticLockConflictError();
        }
        throw error;
      }

      // Responsáveis e compromisso são projetados nas entries por triggers de
      // `leads`, na mesma transação deste UPDATE. O cliente não faz segunda
      // escrita: evita sucesso parcial e elimina as views do caminho.

      return data;
    },
    onSuccess: (_data, variables) => {
      // refetchType: 'active' — só refaz queries atualmente renderizadas (evita cascata de refetch em todas as páginas)
      queryClient.invalidateQueries({ queryKey: ["leads"], refetchType: 'active' });
      queryClient.invalidateQueries({ queryKey: ["pipeline_entries"], refetchType: 'active' });
      /**
       * As três chaves abaixo são as que a tela realmente lê, e nenhuma delas
       * casa com as duas de cima:
       *
       * - `["lead-detail", id]` é o que a COLUNA DO LEAD do painel lê
       *   (`useLeadDetail`). Sem esta linha o campo editado grava no banco e
       *   volta ao valor antigo na própria linha, porque `useInlineEdit` repõe
       *   o dado do servidor ao sair da edição — e o usuário conclui que a
       *   gravação falhou.
       * - `["pipeline-page"]` é a RPC `get_pipeline_page` de que os boards
       *   vivem (`usePaginatedPipeline`). Sem ela o card atrás do painel fica
       *   com o valor velho até um F5 — e o mesmo vale para a edição inline
       *   nos três boards, que chama este hook direto.
       *
       * Strings literais de propósito: importar as chaves de `modules/pipelines`
       * reabriria o ciclo leads↔pipelines que o dependency-cruiser barra.
       */
      queryClient.invalidateQueries({ queryKey: ["lead-detail", variables.id], refetchType: 'active' });
      // The chat context panel uses separate lookup caches from the lead drawer.
      queryClient.invalidateQueries({ queryKey: ["lead_by_phone"], refetchType: 'active' });
      queryClient.invalidateQueries({ queryKey: ["lead_by_id", variables.id], refetchType: 'active' });
      if ("pre_sale_responsible_id" in variables || "sale_responsible_id" in variables) {
        queryClient.invalidateQueries({ queryKey: ["lead-responsibles", variables.id], refetchType: 'active' });
      }
      if (patchTocaResponsavel(variables)) {
        // A linha do inbox desenha o dono a partir de `useLeadResponsibleMap`
        // (staleTime 60 s). Sem esta linha, trocar o responsável no painel do
        // chat grava no banco e a lista ao lado segue mostrando o antigo.
        queryClient.invalidateQueries({ queryKey: [LEAD_RESPONSIBLE_MAP_KEY], refetchType: 'active' });
      }
      queryClient.invalidateQueries({ queryKey: ["pipeline-page"], refetchType: 'active' });
      queryClient.invalidateQueries({ queryKey: ["pipeline-stage-counts"], refetchType: 'active' });
    },
  });
}

/**
 * Delete a lead and all related records
 * SECURITY: Verifies lead belongs to user's organization before deletion
 */
export function useDeleteLead() {
  const queryClient = useQueryClient();
  const { organizationId } = useOrganization();
  const { isAdmin, isMaster } = useIdentity();

  return useMutation({
    mutationFn: async (id: string) => {
      if (!organizationId) {
        throw new Error("Cannot delete lead: No organization context");
      }

      if (!isMaster && !isAdmin) {
        const { data: canDelete } = await supabase.rpc("user_has_org_permission", {
          p_permission_key: "can_delete_leads",
        });
        if (canDelete !== true) {
          throw new Error("Você não tem permissão para excluir leads");
        }
      }

      // SECURITY: First verify the lead belongs to current organization
      const { data: lead, error: verifyError } = await supabase
        .from("leads")
        .select("id")
        .eq("id", id)
        .eq("organization_id", organizationId)
        .single();
      
      if (verifyError || !lead) {
        throw new Error("Lead not found or access denied");
      }
      
      // Soft-delete (move to trash) via the same RPC the bulk paths use.
      // Sets deleted_at + deleted_by (recoverable + records WHO deleted) and clears
      // pipeline entries so the kanban is clean, while PRESERVING the lead and its
      // conversation/history/meetings so it can be restored from the trash page.
      // Previously this hard-deleted the row + all dependents (irreversible, untracked).
      const { error } = await supabase.rpc("bulk_delete_leads", { p_lead_ids: [id] });

      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["leads"] });
      queryClient.invalidateQueries({ queryKey: ["pipeline_entries"] });
      queryClient.invalidateQueries({ queryKey: ["follow_ups"] });
      queryClient.invalidateQueries({ queryKey: ["upsell_clients"] });
      queryClient.invalidateQueries({ queryKey: ["campanha_leads"] });
      queryClient.invalidateQueries({ queryKey: ["acoes_do_dia"] });
      queryClient.invalidateQueries({ queryKey: ["custom_pipe_entries"] });
    },
  });
}

const FETCH_PAGE_SIZE = 1000;

/**
 * Fetch all lead ids for the organization, including:
 * - leads.organization_id = org (base de leads)
 * - lead_id presente nos três funis de sistema da organização
 * Uses pagination so no row limit (e.g. 30/1000) cuts the list.
 * SECURITY: Only returns ids for the given organization_id.
 */
async function fetchAllLeadIdsForOrganization(
  organizationId: string
): Promise<string[]> {
  const idSet = new Set<string>();

  const fetchLeadsPage = async (): Promise<void> => {
    let offset = 0;
    while (true) {
      const { data, error } = await supabase
        .from("leads")
        .select("id")
        .eq("organization_id", organizationId)
        .order("id", { ascending: true })
        .range(offset, offset + FETCH_PAGE_SIZE - 1);
      if (error) throw error;
      const list = (data ?? []).map((r: { id: string }) => r.id);
      list.forEach((id) => idSet.add(id));
      if (list.length < FETCH_PAGE_SIZE) break;
      offset += FETCH_PAGE_SIZE;
    }
  };

  const fetchSystemPipelineLeads = async (): Promise<void> => {
    let offset = 0;
    while (true) {
      const { data, error } = await supabase
        .from("negocio_projetado")
        .select("lead_id")
        .eq("organization_id", organizationId)
        .in("funil_sistema", ["whatsapp", "confirmacao", "propostas"])
        .order("lead_id", { ascending: true })
        .range(offset, offset + FETCH_PAGE_SIZE - 1);
      if (error) throw error;
      const list = (data ?? [])
        .map((row: { lead_id: string | null }) => row.lead_id)
        .filter((id): id is string => !!id);
      list.forEach((id) => idSet.add(id));
      if ((data ?? []).length < FETCH_PAGE_SIZE) break;
      offset += FETCH_PAGE_SIZE;
    }
  };

  await Promise.all([fetchLeadsPage(), fetchSystemPipelineLeads()]);

  return Array.from(idSet);
}

export type PipeTypeForDelete = "whatsapp" | "propostas" | "confirmacao";

/**
 * Fetch all lead_ids that are in a given pipe for the organization.
 * When stageId is provided, only returns leads in that specific stage (status).
 * SECURITY: Only returns ids for the given organization_id; uses pagination.
 */
async function fetchAllLeadIdsInPipe(
  organizationId: string,
  pipeType: PipeTypeForDelete,
  stageId?: string
): Promise<string[]> {
  const idSet = new Set<string>();
  let offset = 0;
  while (true) {
    let query = supabase
      .from("negocio_projetado")
      .select("lead_id")
      .eq("organization_id", organizationId)
      .eq("funil_sistema", pipeType);
    if (stageId) {
      query = query.eq("stage_key", stageId);
    }
    const { data, error } = await query
      .order("lead_id", { ascending: true })
      .range(offset, offset + FETCH_PAGE_SIZE - 1);
    if (error) throw error;
    const list = (data ?? []).map((r: { lead_id: string }) => r.lead_id).filter(Boolean);
    list.forEach((id) => idSet.add(id));
    if (list.length < FETCH_PAGE_SIZE) break;
    offset += FETCH_PAGE_SIZE;
  }
  return Array.from(idSet);
}

/**
 * Soft-delete leads in a specific stage of this pipe (moves to trash).
 * Leads can be restored from the trash page or permanently purged.
 * SECURITY: Only deletes leads for current organization_id; permission check enforced.
 */
export function useDeleteAllLeadsInPipe(pipeType: PipeTypeForDelete) {
  const queryClient = useQueryClient();
  const { organizationId } = useOrganization();
  const { isAdmin, isMaster } = useIdentity();

  return useMutation({
    mutationFn: async ({ stageId }: { stageId: string }) => {
      if (!organizationId) {
        throw new Error("Cannot delete leads: No organization context");
      }

      if (!stageId) {
        throw new Error("Cannot delete leads: No stage specified");
      }

      if (!isMaster && !isAdmin) {
        const { data: canDelete } = await supabase.rpc("user_has_org_permission", {
          p_permission_key: "can_delete_leads",
        });
        if (canDelete !== true) {
          throw new Error("Você não tem permissão para excluir leads");
        }
      }

      const ids = await fetchAllLeadIdsInPipe(organizationId, pipeType, stageId);
      if (ids.length === 0) return { deleted: 0 };

      const { data, error } = await supabase.rpc("bulk_delete_leads" as any, {
        p_lead_ids: ids,
      });
      if (error) throw error;
      return { deleted: (data as number) ?? ids.length };
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["leads"] });
      queryClient.invalidateQueries({ queryKey: ["pipeline_entries"] });
      queryClient.invalidateQueries({ queryKey: ["trash_leads"] });
      queryClient.invalidateQueries({ queryKey: ["follow_ups"] });
      queryClient.invalidateQueries({ queryKey: ["campanha_leads"] });
      queryClient.invalidateQueries({ queryKey: ["acoes_do_dia"] });
      queryClient.invalidateQueries({ queryKey: ["upsell_clients"] });
      queryClient.invalidateQueries({ queryKey: ["custom_pipe_entries"] });
    },
  });
}

/**
 * Soft-delete ALL leads of the current organization (moves to trash).
 * SECURITY: Only deletes leads for current organization_id; uses pagination.
 */
export function useDeleteAllLeads() {
  const queryClient = useQueryClient();
  const { organizationId } = useOrganization();
  const { isAdmin, isMaster } = useIdentity();

  return useMutation({
    mutationFn: async () => {
      if (!organizationId) {
        throw new Error("Cannot delete leads: No organization context");
      }

      if (!isMaster && !isAdmin) {
        const { data: canDelete } = await supabase.rpc("user_has_org_permission", {
          p_permission_key: "can_delete_leads",
        });
        if (canDelete !== true) {
          throw new Error("Você não tem permissão para excluir leads");
        }
      }

      const ids = await fetchAllLeadIdsForOrganization(organizationId);
      if (ids.length === 0) return { deleted: 0 };

      const { data, error } = await supabase.rpc("bulk_delete_leads" as any, {
        p_lead_ids: ids,
      });
      if (error) throw error;
      return { deleted: (data as number) ?? ids.length };
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["leads"] });
      queryClient.invalidateQueries({ queryKey: ["pipeline_entries"] });
      queryClient.invalidateQueries({ queryKey: ["trash_leads"] });
      queryClient.invalidateQueries({ queryKey: ["follow_ups"] });
      queryClient.invalidateQueries({ queryKey: ["campanha_leads"] });
      queryClient.invalidateQueries({ queryKey: ["acoes_do_dia"] });
      queryClient.invalidateQueries({ queryKey: ["upsell_clients"] });
      queryClient.invalidateQueries({ queryKey: ["custom_pipe_entries"] });
    },
  });
}

/**
 * Read ai_disabled status for a lead via SECURITY DEFINER RPC.
 * Bypasses RLS — always returns the real DB value regardless of
 * whether the user has SELECT permission on the lead via RLS.
 */
export function useLeadAiStatus(leadId: string | undefined) {
  return useQuery({
    queryKey: ["lead_ai_status", leadId],
    queryFn: async () => {
      if (!leadId) return { ai_disabled: false };
      const { data, error } = await supabase.rpc("get_lead_ai_status", {
        p_lead_id: leadId,
      });
      if (error) {
        console.error("[useLeadAiStatus] RPC error:", error);
        return { ai_disabled: false };
      }
      const parsed = typeof data === 'string' ? JSON.parse(data) : data;
      return { ai_disabled: parsed?.ai_disabled ?? false };
    },
    enabled: !!leadId,
    staleTime: 30_000, // 30s — evita refetch excessivo
  });
}

/**
 * Toggle AI disabled status for a lead
 * When disabled, the Copilot agent will not respond to messages from this lead
 *
 * H4 2026-04-26: rota Master Admin (cross-org) → master_set_copilot_disabled.
 * Member normal → toggle_lead_ai (valida membership na org do lead, H1 fix).
 */
export function useToggleLeadAI() {
  const queryClient = useQueryClient();
  const { organizationId } = useOrganization();
  const { isMaster } = useIdentity();

  return useMutation({
    mutationFn: async ({ leadId, disabled }: { leadId: string; disabled: boolean }) => {
      if (!organizationId && !isMaster) {
        throw new Error("Cannot update lead: No organization context");
      }

      const rpcName = isMaster ? "master_set_copilot_disabled" : "toggle_lead_ai";
      const { data, error } = await supabase.rpc(rpcName, {
        p_lead_id: leadId,
        p_disabled: disabled,
      });

      if (error) {
        console.error(`[toggleLeadAI] ${rpcName} RPC error:`, error.message, error.code, error.details);
        throw new Error(error.message || "Erro desconhecido ao alterar IA");
      }

      return data;
    },
    // Atualização otimista para feedback imediato
    onMutate: async ({ leadId, disabled }) => {
      // Cancelar queries em andamento para evitar sobrescrever a atualização otimista.
      // `["leads"]` não entra (2026-10-05): nenhum consumidor de `useLeads` lê
      // `ai_disabled` (a IA da tela vem de `lead-detail`/`lead_ai_status`), e
      // o prefixo hoje cobre lista + contagens + cards — cancelar ali jogava
      // fora a contagem em voo a cada toggle, sem nada a proteger.
      await queryClient.cancelQueries({ queryKey: ["lead-detail", leadId] });
      await queryClient.cancelQueries({ queryKey: ["pipeline_entries"] });
      await queryClient.cancelQueries({ queryKey: ["lead_by_phone"] });
      await queryClient.cancelQueries({ queryKey: ["lead_ai_status", leadId] });
      await queryClient.cancelQueries({ queryKey: ["phone_ai_status"] });

      // Snapshot do estado anterior
      const previousLeadDetail = queryClient.getQueryData(["lead-detail", leadId]);
      const previousLeads = queryClient.getQueryData(["leads", organizationId]);
      const previousPipeWhatsapp = queryClient.getQueryData(["pipe_whatsapp"]);
      const previousPipeConfirmacao = queryClient.getQueryData(["pipe_confirmacao"]);
      const previousPipePropostas = queryClient.getQueryData(["pipe_propostas"]);
      const previousLeadAiStatus = queryClient.getQueryData(["lead_ai_status", leadId]);
      
      // Snapshot de todas as queries lead_by_phone que podem conter esse lead
      const previousLeadByPhone: Record<string, any> = {};
      const queryCache = queryClient.getQueryCache();
      queryCache.findAll({ queryKey: ["lead_by_phone"] }).forEach((query) => {
        const data = queryClient.getQueryData(query.queryKey);
        if (data && typeof data === 'object' && 'id' in data && data.id === leadId) {
          previousLeadByPhone[JSON.stringify(query.queryKey)] = data;
        }
      });
      
      // Atualização otimista do lead-detail
      queryClient.setQueryData(["lead-detail", leadId], (old: any) => {
        if (!old) return old;
        return {
          ...old,
          ai_disabled: disabled,
          ai_disabled_at: disabled ? new Date().toISOString() : null,
        };
      });
      
      // Atualização otimista da lista de leads
      queryClient.setQueryData(["leads", organizationId], (old: any) => {
        if (!old) return old;
        return old.map((lead: Lead) =>
          lead.id === leadId
            ? { ...lead, ai_disabled: disabled, ai_disabled_at: disabled ? new Date().toISOString() : null }
            : lead
        );
      });
      
      // Atualização otimista dos pipes
      const updatePipeData = (old: any) => {
        if (!old) return old;
        return old.map((item: any) =>
          item.leadId === leadId || item.lead_id === leadId
            ? { ...item, ai_disabled: disabled }
            : item
        );
      };
      
      queryClient.setQueryData(["pipe_whatsapp"], updatePipeData);
      queryClient.setQueryData(["pipe_confirmacao"], updatePipeData);
      queryClient.setQueryData(["pipe_propostas"], updatePipeData);
      
      // Atualização otimista de todas as queries lead_by_phone que contêm esse lead
      queryCache.findAll({ queryKey: ["lead_by_phone"] }).forEach((query) => {
        queryClient.setQueryData(query.queryKey, (old: any) => {
          if (!old) return old;
          // Se é o lead correto, atualizar
          if (old.id === leadId) {
            return {
              ...old,
              ai_disabled: disabled,
              ai_disabled_at: disabled ? new Date().toISOString() : null,
            };
          }
          return old;
        });
      });
      
      // Atualização otimista do lead_ai_status (fonte de verdade da Switch no chat)
      queryClient.setQueryData(["lead_ai_status", leadId], {
        ai_disabled: disabled,
      });

      // Retornar contexto para rollback em caso de erro
      return {
        previousLeadDetail,
        previousLeads,
        previousPipeWhatsapp,
        previousPipeConfirmacao,
        previousPipePropostas,
        previousLeadByPhone,
        previousLeadAiStatus,
      };
    },
    onError: (err, variables, context) => {
      // Rollback em caso de erro
      if (context?.previousLeadDetail) {
        queryClient.setQueryData(["lead-detail", variables.leadId], context.previousLeadDetail);
      }
      if (context?.previousLeads) {
        queryClient.setQueryData(["leads", organizationId], context.previousLeads);
      }
      if (context?.previousPipeWhatsapp) {
        queryClient.setQueryData(["pipe_whatsapp"], context.previousPipeWhatsapp);
      }
      if (context?.previousPipeConfirmacao) {
        queryClient.setQueryData(["pipe_confirmacao"], context.previousPipeConfirmacao);
      }
      if (context?.previousPipePropostas) {
        queryClient.setQueryData(["pipe_propostas"], context.previousPipePropostas);
      }
      // Rollback das queries lead_by_phone
      if (context?.previousLeadByPhone) {
        Object.entries(context.previousLeadByPhone).forEach(([key, value]) => {
          queryClient.setQueryData(JSON.parse(key), value);
        });
      }
      // Rollback do lead_ai_status (fonte da Switch no chat)
      if (context?.previousLeadAiStatus !== undefined) {
        queryClient.setQueryData(["lead_ai_status", variables.leadId], context.previousLeadAiStatus);
      }
    },
    onSuccess: (_, variables) => {
      // Atualizar cache DIRETAMENTE com o valor confirmado pelo servidor.
      // NÃO invalidar lead_by_phone nem lead-detail: a invalidação dispara
      // um refetch que passa pelo RLS, e o RLS pode bloquear o SELECT para
      // usuários que não são responsáveis do lead — sobrescrevendo
      // o cache correto com null e fazendo o switch reverter.
      const updateAiDisabled = (old: any) => {
        if (!old) return old;
        if (old.id === variables.leadId) {
          return { ...old, ai_disabled: variables.disabled };
        }
        return old;
      };

      // Atualizar lead_by_phone (usado no WhatsAppChat)
      const queryCache = queryClient.getQueryCache();
      queryCache.findAll({ queryKey: ["lead_by_phone"] }).forEach((query) => {
        queryClient.setQueryData(query.queryKey, updateAiDisabled);
      });

      // Atualizar lead-detail (usado nos modais)
      queryClient.setQueryData(["lead-detail", variables.leadId], updateAiDisabled);

      // Atualizar lista de leads
      queryClient.setQueryData(["leads", organizationId], (old: any) => {
        if (!old) return old;
        return old.map((lead: Lead) =>
          lead.id === variables.leadId
            ? { ...lead, ai_disabled: variables.disabled }
            : lead
        );
      });

      // Atualizar pipes
      const updatePipe = (old: any) => {
        if (!old) return old;
        return old.map((item: any) =>
          (item.leadId === variables.leadId || item.lead_id === variables.leadId)
            ? { ...item, ai_disabled: variables.disabled }
            : item
        );
      };
      queryClient.setQueryData(["pipe_whatsapp"], updatePipe);
      queryClient.setQueryData(["pipe_confirmacao"], updatePipe);
      queryClient.setQueryData(["pipe_propostas"], updatePipe);

      // Atualizar lead_ai_status diretamente (fonte de verdade do switch)
      queryClient.setQueryData(["lead_ai_status", variables.leadId], {
        ai_disabled: variables.disabled,
      });

      // Invalidar APENAS queries que NÃO usam RLS de leads para refetch
      queryClient.invalidateQueries({ queryKey: ["conversation-history", variables.leadId] });
      queryClient.invalidateQueries({ queryKey: ["waiting-human-leads"], refetchType: 'active' });
    },
  });
}

/**
 * Read ai_disabled status by phone number (works without a lead).
 *
 * Priority chain:
 *   1. phone_ai_preferences (source of truth, set by toggle_phone_ai)
 *   2. leads.ai_disabled (fallback for legacy leads without preference)
 *   3. default false
 *
 * Bypasses RLS via SECURITY DEFINER RPC (get_phone_ai_status) so the
 * hook returns the real state regardless of whether the user has SELECT
 * on a specific lead.
 */
export function usePhoneAiStatus(phone: string | undefined | null) {
  const { organizationId } = useOrganization();
  const normalized = normalizePhone(phone ?? null);

  return useQuery({
    queryKey: ["phone_ai_status", organizationId, normalized],
    queryFn: async () => {
      if (!phone) return { ai_disabled: false, source: "default" as const };
      const { data, error } = await supabase.rpc("get_phone_ai_status", {
        p_phone: phone,
      });
      if (error) {
        console.error("[usePhoneAiStatus] RPC error:", error);
        return { ai_disabled: false, source: "error" as const };
      }
      const parsed = typeof data === "string" ? JSON.parse(data) : data;
      return {
        ai_disabled: parsed?.ai_disabled ?? false,
        source: (parsed?.source as string) ?? "default",
        normalized_phone: parsed?.normalized_phone ?? null,
        lead_id: parsed?.lead_id ?? null,
      };
    },
    enabled: !!phone && !!organizationId,
    staleTime: 30_000,
  });
}

/**
 * Toggle AI for a conversation by phone number.
 *
 * Persists to `phone_ai_preferences` (source of truth) via `toggle_phone_ai`
 * RPC. If leads already exist with the same normalized_phone, their
 * `ai_disabled` is synced too. Does NOT create any shadow lead — the
 * preference exists independently of a lead entity.
 *
 * When the contact later sends their first message, `getOrCreateLead`
 * reads the preference and honors it on lead creation.
 */
export function useToggleConversationAI() {
  const queryClient = useQueryClient();
  const { organizationId } = useOrganization();

  return useMutation({
    mutationFn: async ({ phone, disabled }: { phone: string; disabled: boolean }) => {
      const { data, error } = await supabase.rpc("toggle_phone_ai", {
        p_phone: phone,
        p_disabled: disabled,
      });
      if (error) {
        console.error("[useToggleConversationAI] RPC error:", error.message, error.code);
        throw new Error(error.message || "Erro ao alterar Copilot");
      }
      return data;
    },
    onMutate: async ({ phone, disabled }) => {
      const normalized = normalizePhone(phone);
      const phoneKey = ["phone_ai_status", organizationId, normalized] as const;

      await queryClient.cancelQueries({ queryKey: phoneKey });
      await queryClient.cancelQueries({ queryKey: ["lead_by_phone"] });

      const previousPhoneStatus = queryClient.getQueryData(phoneKey);

      // Snapshot lead_ai_status of any lead that might match this phone, so
      // the chat Switch reflects the new state immediately even when leadId
      // is already known. We don't know the leadId here, so we snapshot the
      // full cache shape by query key.
      const previousLeadAiStatuses: Array<{ key: readonly unknown[]; value: unknown }> = [];
      const queryCache = queryClient.getQueryCache();
      queryCache.findAll({ queryKey: ["lead_ai_status"] }).forEach((q) => {
        previousLeadAiStatuses.push({ key: q.queryKey, value: queryClient.getQueryData(q.queryKey) });
      });

      // Optimistic update on phone-keyed status
      queryClient.setQueryData(phoneKey, {
        ai_disabled: disabled,
        source: "preference" as const,
        normalized_phone: normalized,
        lead_id: null,
      });

      return { previousPhoneStatus, previousLeadAiStatuses, phoneKey };
    },
    onError: (err, _vars, context) => {
      console.error("[useToggleConversationAI] Error:", err);
      if (context?.previousPhoneStatus !== undefined) {
        queryClient.setQueryData(context.phoneKey, context.previousPhoneStatus);
      }
      if (context?.previousLeadAiStatuses) {
        for (const snap of context.previousLeadAiStatuses) {
          queryClient.setQueryData(snap.key, snap.value);
        }
      }
    },
    onSuccess: (data, { phone, disabled }) => {
      const normalized = normalizePhone(phone);
      const phoneKey = ["phone_ai_status", organizationId, normalized] as const;

      // Reaffirm optimistic value with server-confirmed data
      const leadId = data && typeof data === "object" && "lead_id" in data ? (data as { lead_id: string | null }).lead_id : null;
      queryClient.setQueryData(phoneKey, {
        ai_disabled: disabled,
        source: "preference" as const,
        normalized_phone: normalized,
        lead_id: leadId,
      });

      // If the RPC touched leads (duplicates), sync their lead_ai_status caches
      if (leadId) {
        queryClient.setQueryData(["lead_ai_status", leadId], { ai_disabled: disabled });
      }

      queryClient.invalidateQueries({ queryKey: ["lead_by_phone"], refetchType: "active" });
      queryClient.invalidateQueries({ queryKey: ["leads"], refetchType: "active" });
      queryClient.invalidateQueries({ queryKey: ["pipeline_entries"], refetchType: "active" });
      queryClient.invalidateQueries({ queryKey: ["waiting-human-leads"], refetchType: "active" });
    },
  });
}
