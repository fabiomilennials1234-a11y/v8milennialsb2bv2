import { useState, useMemo, useCallback, useEffect } from "react";
import { usePersistedState } from "@/shared/hooks/usePersistedState";
import { useDebounce } from "@/shared/hooks/useDebounce";
import { useViewport } from "@/shared/hooks/use-viewport";
import { motion } from "framer-motion";
import {
  Search,
  UserX,
  Calendar,
  MoreHorizontal,
  Plus,
  X,
  Edit2,
  FileDown,
  FileUp,
  History,
  CircleDashed,
  Tag,
  CalendarCheck,
  CalendarX,
  SlidersHorizontal,
} from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { PageHeader } from "@/components/ui/page-header";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  LeadListRow,
  LeadListHeader,
  LEAD_LIST_MIN_WIDTH,
  type LeadListItem,
} from "../components/leads/LeadListRow";
import { LeadListRowV2, LeadListHeaderV2 } from "../components/leads/LeadListRowV2";
import { LeadsStatsV2 } from "../components/leads/LeadsStatsV2";
import { LeadsPageSegments } from "../components/leads/LeadsPageSegments";
import { EMPTY_COUNT, cappedPagination, formatCappedCount, formatShownTotal } from "../lib/capped-count";
import { useLeadsCarteiraMetrics } from "../hooks/useLeadsCarteiraMetrics";
import { mergeDataMetrics } from "../lib/data-metrics";
import {
  DEFAULT_LEAD_SORT,
  normalizeLeadSort,
  toggleLeadSort,
  type LeadSortKey,
} from "../lib/lead-list-sort";
import { deriveLeadStandings } from "../lib/lead-relacao-situacao";
import { useLeadsStats, monthStartInTz } from "../hooks/useLeadsStats";
import { useLeadsSalesMetrics } from "../hooks/useLeadsSalesMetrics";
import { useLeadsDeals } from "../hooks/useLeadsDeals";
import { useLeadsReorderCycle } from "../hooks/useLeadsReorderCycle";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { useLeads, useLeadsCount, useCreateLead, useUpdateLead, useDeleteLead, LEADS_PAGE_SIZE, type Lead } from "../hooks/useLeads";
import { LeadMobileCard, type LeadMobileCardLead } from "../components/leads/LeadMobileCard";
import { LeadMobileSortBar } from "../components/leads/LeadMobileSortBar";
import { ExportLeadsModal } from "../components/leads/ExportLeadsModal";
import { ImportLeadsModal } from "../components/leads/ImportLeadsModal";
import { ImportHistoryPanel } from "../components/leads/ImportHistoryPanel";
import { QUALIFICATION_TIER_CONFIG } from "../components/lead-detail/modal/qualification-config";
import { QUALIFICATION_TIERS, type QualificationTier } from "../components/lead-detail/modal/types";
import { LeadPanelProvider, useLeadSheet } from "../components/lead-detail";
import { LeadCardPanel } from "../components/lead-card/LeadCardPanel";
import { DealPanelProvider } from "../components/deal-detail/DealPanelProvider";
import { DealCardPanel } from "../components/deal-card/DealCardPanel";
import { LeadPanelLayout } from "@/modules/platform/components/layout/LeadPanelLayout";
import { useLeadsLabel } from "@/modules/platform/hooks/useLeadsLabel";
import { useFeatureFlag } from "@/modules/platform/hooks/useFeatureFlag";
import { useVisaoMeuTodos } from "@/modules/platform/hooks/useVisaoMeuTodos";
import { VisaoMeuTodosToggle } from "@/modules/platform/components/VisaoMeuTodosToggle";
import { useCanDo } from "@/modules/identity";
import { useFeaturePermission } from "@/modules/identity";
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
import { Trash2 } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { useBulkSelection } from "@/shared/hooks/useBulkSelection";
import { BulkActionBar } from "@/modules/leads/components/bulk-actions/BulkActionBar";
import { SavedViewsDropdown } from "@/modules/platform/components/saved-views/SavedViewsDropdown";
import { FilterChip } from "@/shared/components/FilterChip";
import {
  CLASSIFICACAO_TODAS,
  leadsPageTabOptions,
  LEAD_CLASSIFICACOES,
  LEAD_CLASSIFICACAO_CONFIG,
  type LeadClassificacao,
} from "../lib/lead-classificacao";
import { useLeadClassificacao } from "../hooks/useLeadClassificacao";
import { useClassificacaoCafeJurere } from "../hooks/useClassificacaoCafeJurere";
import { useLeadOwnersEnabled } from "../hooks/useLeadOwners";
import { normalizarAbaCafeJurere } from "../lib/cafe-jurere-classificacao";
import { useOrgUsaLeiDoErp } from "../hooks/useOrgUsaLeiDoErp";
import { useSearchParams } from "react-router-dom";
import { BuscasCard, NovaBuscaDialog, useListaFriaAcesso, useSaldos } from "@/modules/lista-fria";
import { ABA_LISTA_FRIA } from "../lib/lead-list-filters";
import { useCurrentTeamMember, useResponsibleMembers } from "@/modules/identity";
import { usePipeOps } from "../pipe-ops";
import { destinosDeSistema } from "@/contracts/pipe";
import { ETAPA_DE_PERDA_INDISPONIVEL, isEtapaDePerda } from "@/contracts/pipe/perda";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { useOrganization } from "@/modules/identity";
import { trackModuleVisit } from "@/lib/analytics";
import { notifyError } from "@/shared/errors";
import { LEAD_LIST_ORIGIN_LABELS } from "../lib/lead-list-origins";
import { LeadsFiltersSheet } from "../components/filtros/LeadsFiltersSheet";
import { LeadsSelecaoFaixa } from "../components/bulk-actions/LeadsSelecaoFaixa";
import { useSelecionarTodosDoFiltro } from "../hooks/useSelecionarTodosDoFiltro";
import { MAX_SELECAO_FILTRO } from "../lib/selecao-do-filtro";
import { useTags } from "../hooks/useTags";
import {
  PAINEL_VAZIO, chipsDoPainel, contarFiltrosAtivos, fichaDoPainel, painelDe, type PainelFiltros,
} from "../lib/leads-filtros-painel";
import type { FiltrosFicha } from "../lib/lead-list-filters";
import { useRedirecionaAbaClientes } from "../hooks/useRedirecionaAbaClientes";

/**
 * Tinta de cada origem — só tokens (V5). A paleta crua de antes (`green-600`,
 * `blue-600`…) era afinada para o claro e reprovava contraste no escuro. A
 * origem sempre vem escrita ao lado da cor, então dois canais com o mesmo
 * matiz (WhatsApp e Indicação; Meta Ads e Site) não perdem identidade. Texto
 * sempre no par `-strong`: o verde de preenchimento dava 2,3:1 sobre o cartão
 * claro, e a cor de série de gráfico (`chart-5`) não é cor de texto.
 */
const originColors: Record<string, string> = {
  whatsapp: "bg-success/10 text-success-strong border-success/25",
  meta_ads: "bg-insights/10 text-insights border-insights/25",
  outro: "bg-muted text-muted-foreground border-border",
  site: "bg-insights/10 text-insights border-insights/25",
  remarketing: "bg-warning/15 text-warning-strong border-warning/30",
  google_ads: "bg-destructive/10 text-destructive border-destructive/25",
  cal: "bg-primary-soft text-primary-soft-foreground border-primary/30",
  indicacao: "bg-success/10 text-success-strong border-success/25",
};

interface LeadFormData {
  name: string;
  company: string;
  email: string;
  phone: string;
  origin: string;
  segment: string;
  faturamento: string;
  urgency: string;
  notes: string;
  responsible_id: string | null;
  pre_sale_responsible_id: string | null;
  sale_responsible_id: string | null;
  compromisso_date: string;
}

const initialFormData: LeadFormData = {
  name: "",
  company: "",
  email: "",
  phone: "",
  origin: "outro",
  segment: "",
  faturamento: "",
  urgency: "",
  notes: "",
  responsible_id: null,
  pre_sale_responsible_id: null,
  sale_responsible_id: null,
  compromisso_date: "",
};


// ---------------------------------------------------------------------------
// Persisted filter state — scoped per org + user, TTL 24 h
// ---------------------------------------------------------------------------
type LeadsFilterState = {
  searchQuery: string;
  filterOrigin: string;
  filterQualification: string;
  /** Dono da conta: id de `team_member`, `"all"` ou `"none"` (sem dono). */
  filterResponsible: string;
  /**
   * Gaveta: `"lead" | "perdido" | "indefinido"` ou `"all"`. `"cliente"` ainda
   * chega de estado persistido e de visão salva antigos — a carteira saiu para
   * `/carteira` (CTO 2026-10-16) e esse valor vira redirect, ver
   * `useRedirecionaAbaClientes`.
   */
  filterClassificacao?: string;
  /**
   * Filtros da aba de filtros da Ficha do Parceiro (situação, cidade, etiquetas,
   * negócios, telefone). Opcional: visão salva antiga não traz a chave, e org
   * sem a flag nunca a lê.
   */
  ficha?: FiltrosFicha;
};

const DEFAULT_LEADS_FILTERS: LeadsFilterState = {
  searchQuery: "",
  filterOrigin: "all",
  filterQualification: "all",
  filterResponsible: "all",
  filterClassificacao: CLASSIFICACAO_TODAS,
};

/** Espera do termo de busca antes de ir ao banco (perf onda 1, F2). */
const SEARCH_DEBOUNCE_MS = 300;

/**
 * Normaliza um instante vindo da query string (`?from=`/`?to=`). Devolve
 * `undefined` se ausente ou não-parseável — URL adulterada não pode virar um
 * `gte("created_at", "lixo")` que derruba a listagem inteira.
 */
function parseInstantParam(raw: string | null): string | undefined {
  if (!raw) return undefined;
  const ms = Date.parse(raw);
  return Number.isNaN(ms) ? undefined : new Date(ms).toISOString();
}

/**
 * Formata um instante no fuso da org (`organizations.timezone`), não no do
 * browser. Sem isso a lista rotula um lead de 21:30 BRT com a data do dia
 * seguinte pra quem acessa de outro fuso, e o número da lista deixa de bater
 * com o do card do Comando — que corta o dia no fuso da org (ver `zoned-day.ts`).
 */
function formatDayInTz(value: string | Date, timeZone?: string | null): string {
  const date = typeof value === "string" ? new Date(value) : value;
  try {
    return date.toLocaleDateString("pt-BR", timeZone ? { timeZone } : undefined);
  } catch {
    // IANA que o Intl do runtime rejeita (mesma divergência Postgres/ICU tratada
    // em zoned-day.ts) — degrada pro fuso do browser em vez de quebrar a página.
    return date.toLocaleDateString("pt-BR");
  }
}

function LeadsInner() {
  const { openLead } = useLeadSheet();
  const [filterState, setFilterState] = usePersistedState(
    "leads",
    DEFAULT_LEADS_FILTERS
  );

  const { searchQuery: searchInput, filterOrigin } = filterState;
  // O input responde na hora (`searchInput`); o que vai às queries é o termo
  // assentado. Sem isso, cada tecla disparava a lista, quatro contagens e as
  // estatísticas — e cada uma, a pré-consulta de telefone secundário.
  const searchQuery = useDebounce(searchInput, SEARCH_DEBOUNCE_MS);
  const filterQualification = filterState.filterQualification ?? "all";
  // Visão salva gravada antes deste filtro existir não traz a chave — o `??`
  // é o que impede o Select de virar não-controlado no meio do uso.
  const filterResponsibleEscolhido = filterState.filterResponsible ?? "all";
  // Visão Meus · Todos (flag `visao_meu_todos`, só admin): "Meus" força o dono
  // = o próprio membro em TUDO que recorta a lista — lista, contagens das abas,
  // estatísticas e exportação leem `filterResponsible`, então leem o efetivo.
  // O filtro escolhido fica guardado e volta ao trocar para "Todos".
  const visaoLeads = useVisaoMeuTodos("leads");
  const filterResponsible = visaoLeads.donoForcado ?? filterResponsibleEscolhido;
  // Visão salva gravada antes desta gaveta existir não traz a chave — sem o
  // `??` o Select vira não-controlado no meio do uso.
  const usaCadastroErpCafeJurere = useClassificacaoCafeJurere();
  // N donos por lead (Chamado 793f4b05): lista traz todos os donos e o filtro
  // casa qualquer um. Org sem a flag: `false`, a tela de sempre.
  const donosMultiplos = useLeadOwnersEnabled();
  // Lista fria (ADR-0042): seção separada, só em org com a flag. `usaListaFria`
  // (flag) separa os leads da seção das demais abas; a aba só aparece para quem
  // tem `lista_fria.view`.
  const { habilitada: usaListaFria, podeVer: podeVerListaFria, podeEditar: podeEditarListaFria, carregando: carregandoListaFria } = useListaFriaAcesso();
  const { data: saldosListaFria } = useSaldos({ enabled: podeVerListaFria });
  const [novaBuscaAberta, setNovaBuscaAberta] = useState(false);
  const abaSalvaBruta = filterState.filterClassificacao ?? CLASSIFICACAO_TODAS;
  // Aba salva de quando a flag estava ligada (ou link antigo): sem acesso, volta para Todos.
  const abaSalva = abaSalvaBruta === ABA_LISTA_FRIA && !podeVerListaFria ? CLASSIFICACAO_TODAS : abaSalvaBruta;
  const filterClassificacao = usaCadastroErpCafeJurere ? normalizarAbaCafeJurere(abaSalva) : abaSalva;
  const naAbaListaFria = filterClassificacao === ABA_LISTA_FRIA;
  // A aba Clientes saiu de `/leads` (CTO 2026-10-16): `"cliente"` vindo de
  // estado persistido ou visão salva vira redirect para `/carteira`.
  const redirecionarParaCarteira = useRedirecionaAbaClientes(filterClassificacao, filterState, setFilterState);
  // Hotfix Café Jurerê: título "Ficha do Parceiro" só com a flag da org.
  const leadsLabel = useLeadsLabel();
  const setFilterClassificacao = (v: string) =>
    setFilterState((f) => ({ ...f, filterClassificacao: v }));
  // De onde vem a verdade sobre "é cliente?" nesta org: cadastro no ERP, para
  // quem tem a integração, ou a lei da Relação para todo o resto.
  const { usaLeiDoErp } = useOrgUsaLeiDoErp();
  const { mutate: mudarClassificacao } = useLeadClassificacao();

  const setSearchQuery = useCallback(
    (v: string) => setFilterState((f) => ({ ...f, searchQuery: v })),
    [setFilterState]
  );
  const setFilterOrigin = useCallback(
    (v: string) => setFilterState((f) => ({ ...f, filterOrigin: v })),
    [setFilterState]
  );
  const setFilterQualification = useCallback(
    (v: string) => setFilterState((f) => ({ ...f, filterQualification: v })),
    [setFilterState]
  );
  const setFilterResponsible = useCallback(
    (v: string) => setFilterState((f) => ({ ...f, filterResponsible: v })),
    [setFilterState]
  );

  const [searchParams, setSearchParams] = useSearchParams();
  // `?aba=lista_fria` (voltar da revisão da busca): abre a aba e limpa o parâmetro.
  // Espera o acesso carregar — sem isso o parâmetro some antes de a permissão chegar.
  useEffect(() => {
    if (searchParams.get("aba") !== ABA_LISTA_FRIA || carregandoListaFria) return;
    if (podeVerListaFria) setFilterState((f) => ({ ...f, filterClassificacao: ABA_LISTA_FRIA }));
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete("aba");
      return next;
    }, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, carregandoListaFria, podeVerListaFria]);
  const [activeViewId, setActiveViewId] = useState<string | null>(searchParams.get("view"));
  const handleActiveViewChange = useCallback((viewId: string | null) => {
    setActiveViewId(viewId);
    setSearchParams(viewId ? { view: viewId } : {}, { replace: true });
  }, [setSearchParams]);
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [isExportModalOpen, setIsExportModalOpen] = useState(false);
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const [isImportHistoryOpen, setIsImportHistoryOpen] = useState(false);
  const { allowed: canExport } = useCanDo("export_leads");
  const { allowed: canImport } = useCanDo("import_leads");
  const { allowed: canCreateLead } = useCanDo("create_lead");
  const [editingLead, setEditingLead] = useState<Lead | null>(null);
  const [formData, setFormData] = useState<LeadFormData>(initialFormData);
  const { organizationId, timezone: orgTimezone } = useOrganization();
  useEffect(() => { trackModuleVisit("leads", organizationId); }, []);

  // #313 — deep link via mention notification:
  // /leads?lead=<id>&comment=<id> opens the modal automatically. The
  // `comment` param is consumed inside ActivityFeed (highlight + scroll).
  // Only fires once per lead-id transition to avoid reopening on hot-reload.
  const deepLinkLeadId = searchParams.get("lead");
  useEffect(() => {
    if (deepLinkLeadId && !redirecionarParaCarteira) openLead(deepLinkLeadId);
  }, [deepLinkLeadId, openLead, redirecionarParaCarteira]);

  const [page, setPage] = useState(0);
  // Filtro por estado (?uf=) — deep-link vindo da aba Mapa do Comando
  const ufFilter = searchParams.get("uf")?.toUpperCase() || undefined;
  // Agenda do cliente (?agenda=com|sem) — Agendados / Não agendados da Ficha do
  // Parceiro. Só vale com a flag: o filtro lê a coluna `tem_agenda`, que nasce na
  // migration 20280206000000, e org sem a flag nunca a referencia.
  const { enabled: fichaDoParceiro } = useFeatureFlag("ficha_do_parceiro");
  const agendaParam = searchParams.get("agenda");
  const filterAgenda: "all" | "com" | "sem" =
    fichaDoParceiro && (agendaParam === "com" || agendaParam === "sem") ? agendaParam : "all";
  const setFilterAgenda = useCallback((v: string) => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      if (v === "com" || v === "sem") next.set("agenda", v);
      else next.delete("agenda");
      return next;
    }, { replace: true });
  }, [setSearchParams]);
  // Agenda e UF moram na URL. O painel aplica as duas de uma vez: duas chamadas
  // funcionais a `setSearchParams` no mesmo tick partem do mesmo `prev` e a
  // segunda apagaria a primeira.
  const setAgendaEUf = useCallback((agenda: string, uf: string) => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      if (agenda === "com" || agenda === "sem") next.set("agenda", agenda);
      else next.delete("agenda");
      if (uf) next.set("uf", uf);
      else next.delete("uf");
      return next;
    }, { replace: true });
  }, [setSearchParams]);
  // Filtros da aba de filtros (situação, cidade, etiquetas, negócios, telefone).
  // Só valem com a flag; sem ela o objeto é `undefined` e nenhuma coluna nova é
  // referenciada. Normalizado: estado persistido adulterado cai no neutro.
  const ficha = useMemo(
    () => (fichaDoParceiro
      ? fichaDoPainel(painelDe({ origem: "all", qualificacao: "all", dono: "all", agenda: "all", uf: "" }, filterState.ficha))
      : undefined),
    [fichaDoParceiro, filterState.ficha],
  );
  // Janela de criação (?from=&to=) — deep-link do card "Leads" do Comando.
  // Os limites já vêm cortados na fronteira de dia do fuso da org por
  // `computePeriodRange`, então a lista reproduz exatamente a contagem do card.
  const createdFrom = parseInstantParam(searchParams.get("from"));
  const createdTo = parseInstantParam(searchParams.get("to"));
  const hasCreatedRange = !!createdFrom || !!createdTo;
  const clearCreatedRange = useCallback(() => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete("from");
      next.delete("to");
      return next;
    }, { replace: true });
  }, [setSearchParams]);
  /**
   * ADR-0024 decisão 2 — a ordenação chega pelo clique no cabeçalho.
   *
   * Guardada FORA de `filterState` de propósito. `filterState` é o payload das
   * visões salvas (`SavedViewsDropdown`), e enfiar ordenação ali mudaria o
   * formato do que já está gravado na conta de quem usa. A separação também é
   * conceitual: a visão salva descreve QUAIS leads aparecem; ordem é
   * apresentação, não recorte.
   *
   * `normalizeLeadSort` fecha o caminho de volta: o valor vem de localStorage,
   * então nunca é repassado cru ao `.order()`.
   */
  const [persistedSort, setPersistedSort] = usePersistedState("leads-sort", DEFAULT_LEAD_SORT);
  const sort = useMemo(() => normalizeLeadSort(persistedSort), [persistedSort]);
  const handleSortChange = useCallback(
    (key: LeadSortKey) => setPersistedSort((atual) => toggleLeadSort(normalizeLeadSort(atual), key)),
    [setPersistedSort],
  );

  // Recorte por atribuição (?atribuicao=sem-responsavel) — deep-link do
  // diálogo da política de isolamento em Pilotos. Leva o admin direto ao que
  // ele precisa arrumar antes de ligar a política.
  const assignmentParam = searchParams.get("atribuicao");
  const filterAssignment: "all" | "unassigned" =
    assignmentParam === "sem-responsavel" ? "unassigned" : "all";
  const hasAssignmentFilter = filterAssignment === "unassigned";
  const clearAssignmentFilter = useCallback(() => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete("atribuicao");
      return next;
    }, { replace: true });
  }, [setSearchParams]);

  const filterParams = { page, searchQuery, filterOrigin, filterQualification, filterClassificacao, usaLeiDoErp, usaCadastroErpCafeJurere, usaListaFria, filterUf: ufFilter, filterAgenda, createdFrom, createdTo, filterAssignment, filterResponsible, donosMultiplos, ficha, sort };
  const leadsQuery = useLeads(filterParams, { enabled: !redirecionarParaCarteira });
  const { data: loadedLeads = [], isLoading } = leadsQuery;
  const leads = useMemo(() => redirecionarParaCarteira ? [] : loadedLeads, [redirecionarParaCarteira, loadedLeads]);
  const { data: totalLeads } = useLeadsCount({ searchQuery, filterOrigin, filterQualification, filterClassificacao, usaLeiDoErp, usaCadastroErpCafeJurere, usaListaFria, filterUf: ufFilter, filterAgenda, createdFrom, createdTo, filterAssignment, filterResponsible, donosMultiplos, ficha });
  const tabFilters = { searchQuery, filterOrigin, filterQualification, usaLeiDoErp, usaCadastroErpCafeJurere, usaListaFria, filterUf: ufFilter, filterAgenda, createdFrom, createdTo, filterAssignment, filterResponsible, donosMultiplos, ficha };
  const { data: allTabCount } = useLeadsCount({ ...tabFilters, filterClassificacao: "all" });
  const { data: leadTabCount } = useLeadsCount({ ...tabFilters, filterClassificacao: "lead" });
  const finalTab = usaLeiDoErp && !usaCadastroErpCafeJurere ? "indefinido" : "perdido";
  const { data: finalTabCount } = useLeadsCount({ ...tabFilters, filterClassificacao: finalTab });
  const { data: listaFriaTabCount } = useLeadsCount({ ...tabFilters, filterClassificacao: ABA_LISTA_FRIA }, { enabled: podeVerListaFria });
  const tabCounts = { all: allTabCount, lead: leadTabCount, [finalTab]: finalTabCount, [ABA_LISTA_FRIA]: listaFriaTabCount };
  // Sem `cliente`: esse recorte é a Carteira, em rota própria.
  const tabOptions = leadsPageTabOptions(usaLeiDoErp, usaCadastroErpCafeJurere, podeVerListaFria);
  // Paginação sobre contagem COM TETO — ver `cappedPagination`.
  const { lastPage, hasNext: hasNextPage } = cappedPagination(totalLeads, page, LEADS_PAGE_SIZE, leads.length);
  const { data: currentTeamMember, isLoading: isLoadingTeamMember, isFetching: isFetchingTeamMember } = useCurrentTeamMember();
  const createLead = useCreateLead();
  const updateLead = useUpdateLead();
  const deleteLead = useDeleteLead();
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [leadToDelete, setLeadToDelete] = useState<Lead | null>(null);
  const { allowed: canDeleteLead } = useFeaturePermission("leads.delete");

  const responsibleMembers = useResponsibleMembers();
  const bulk = useBulkSelection();
  const allLeadIds = useMemo(() => leads.map((l: Lead) => l.id), [leads]);

  // ── Painel de filtros (flag `ficha_do_parceiro`) ──────────────────────────
  const [filtrosAberto, setFiltrosAberto] = useState(false);
  const { data: todasTags = [] } = useTags();
  const painelAplicado = useMemo<PainelFiltros>(
    () => painelDe(
      {
        origem: filterOrigin,
        qualificacao: filterQualification,
        dono: filterResponsibleEscolhido,
        agenda: filterAgenda,
        uf: ufFilter ?? "",
      },
      ficha,
    ),
    [filterOrigin, filterQualification, filterResponsibleEscolhido, filterAgenda, ufFilter, ficha],
  );
  const aplicarPainel = useCallback((p: PainelFiltros) => {
    setFilterState((f) => ({
      ...f,
      filterOrigin: p.origem,
      filterQualification: p.qualificacao,
      filterResponsible: p.dono,
      ficha: fichaDoPainel(p),
    }));
    setAgendaEUf(p.agenda, p.uf);
  }, [setFilterState, setAgendaEUf]);
  const filtrosAtivos = contarFiltrosAtivos(painelAplicado, { donoForcado: !!visaoLeads.donoForcado });
  const chipsFiltros = useMemo(
    () => chipsDoPainel(painelAplicado, {
      tagNomes: Object.fromEntries(todasTags.map((t) => [t.id, t.name])),
      membroNomes: Object.fromEntries(responsibleMembers.map((m) => [m.id, m.name])),
      qualificacaoLabel: (t) => QUALIFICATION_TIER_CONFIG[t as QualificationTier]?.label ?? t,
      donoForcado: !!visaoLeads.donoForcado,
    }),
    [painelAplicado, todasTags, responsibleMembers, visaoLeads.donoForcado],
  );

  // ── Seleção que atravessa páginas (flag `ficha_do_parceiro`) ──────────────
  // O recorte da lista, sem página nem ordem: é o que define "todos os que batem
  // com os filtros". Mesmos campos da contagem — a seleção é o que a lista mostra.
  const recorteLista = useMemo(() => ({
    searchQuery, filterOrigin, filterQualification, filterClassificacao, usaLeiDoErp,
    usaCadastroErpCafeJurere, usaListaFria, filterUf: ufFilter, filterAgenda, createdFrom,
    createdTo, filterAssignment, filterResponsible, donosMultiplos, ficha,
  }), [searchQuery, filterOrigin, filterQualification, filterClassificacao, usaLeiDoErp,
    usaCadastroErpCafeJurere, usaListaFria, ufFilter, filterAgenda, createdFrom, createdTo,
    filterAssignment, filterResponsible, donosMultiplos, ficha]);
  const { estado: leituraIds, selecionar: lerIdsDoFiltro, cancelar: cancelarLeitura } = useSelecionarTodosDoFiltro();
  const [filtroInteiro, setFiltroInteiro] = useState<{ n: number; truncado: boolean } | null>(null);
  const { clearSelection: limparSelecao, addMany: marcarVarios } = bulk;

  // Mudou o filtro: a seleção velha deixa de descrever o que a lista mostra, e
  // ids marcados que a tela não exibe mais virariam alvo invisível de exclusão.
  // Trocar de PÁGINA não entra aqui — é justamente o que a seleção atravessa.
  const assinaturaFiltro = JSON.stringify(recorteLista);
  useEffect(() => {
    if (!fichaDoParceiro) return;
    limparSelecao();
    setFiltroInteiro(null);
    cancelarLeitura();
  }, [fichaDoParceiro, assinaturaFiltro, limparSelecao, cancelarLeitura]);

  const paginaInteiraMarcada = allLeadIds.length > 0 && allLeadIds.every((id) => bulk.isSelected(id));
  // "Todos do filtro" só vale enquanto a seleção continua sendo exatamente ela:
  // desmarcar um cliente desfaz a afirmação da faixa.
  const filtroInteiroValido = filtroInteiro && bulk.count === filtroInteiro.n ? filtroInteiro : null;

  const selecionarTodosDoFiltro = useCallback(async () => {
    const r = await lerIdsDoFiltro(recorteLista);
    if (!r) return;
    limparSelecao();
    marcarVarios(r.ids);
    setFiltroInteiro({ n: r.ids.length, truncado: r.truncado });
  }, [lerIdsDoFiltro, recorteLista, limparSelecao, marcarVarios]);

  const selecionarPagina = fichaDoParceiro
    ? () => bulk.togglePage(allLeadIds)
    : () => bulk.selectAll(allLeadIds);

  // Cluster "Dados" da lista — números de carteira (upsell_clients) em lote.
  const carteiraMetricsQuery = useLeadsCarteiraMetrics(allLeadIds);
  const { data: carteiraMetrics } = carteiraMetricsQuery;
  // Vendas ganhas no funil, de `sale_events` (ADR-0017). Ver `useLeadsSalesMetrics`.
  const salesMetricsQuery = useLeadsSalesMetrics(allLeadIds);
  const { data: salesMetrics } = salesMetricsQuery;
  // Coluna "Negócios" — card de funil é o negócio (D1). Ver `useLeadsDeals`.
  const leadDealsQuery = useLeadsDeals(allLeadIds);
  const { data: leadDeals } = leadDealsQuery;
  /**
   * Coluna "Recompra" — média de dias entre compras, unindo as DATAS de
   * `sale_events` e dos pedidos aprovados da carteira. Consulta própria porque
   * `salesMetrics.cycleDays` e `carteiraMetrics.reorderCycleDays` são médias já
   * agregadas, cada uma sobre metade do histórico. Ver `useLeadsReorderCycle`.
   */
  const reorderCyclesQuery = useLeadsReorderCycle(allLeadIds);
  const { data: reorderCycles } = reorderCyclesQuery;

  /**
   * Cluster "Dados" — a regra de precedência mora em `lib/data-metrics.ts`.
   *
   * ADR-0024 decisão 1 tirou o cluster da LISTA e o levou para o drawer, então
   * o drawer passou a precisar do mesmo número. A regra saiu daqui para uma
   * função pura em vez de ser copiada — duas cópias divergem no primeiro ajuste.
   *
   * A lista ainda consome isto porque o `segment` (ouro/prata/novo/resgate)
   * continua sendo mostrado como selo na linha.
   */
  const dataMetrics = useMemo(() => {
    return mergeDataMetrics(carteiraMetrics, salesMetrics);
  }, [carteiraMetrics, salesMetrics]);

  /**
   * Relação + Situação (ADR-0023 decisão 6). A regra mora em
   * `lib/lead-relacao-situacao`; aqui só junta as três fontes que a página já
   * carregou em lote — nenhuma query nova entra por causa destas colunas.
   *
   * Relação lê `salesMetrics` (ledger `sale_events`) e o contador de pedidos da
   * carteira, nunca a posição do card: com a decisão 4, avançar move o card
   * para fora da etapa onde ganhou, e 119 dos 342 clientes de prod já estão
   * nessa situação.
   */
  const standings = useMemo(
    () =>
      deriveLeadStandings(allLeadIds, {
        usaLeiDoErp,
        relacoes: Object.fromEntries(leads.map((lead) => [lead.id, lead.relacao_negocios])),
        deals: leadDeals,
        vendas: salesMetrics,
        carteira: carteiraMetrics,
      }),
    [allLeadIds, leadDeals, salesMetrics, carteiraMetrics, usaLeiDoErp, leads],
  );
  const { isMobile } = useViewport();

  // ── Pipe/funnel selection for new leads ──
  const {
    useCustomPipelines,
    useCustomPipelineStages,
    useAddLeadToCustomPipe,
    useAllPipelineStageOptions,
    useCreatePipeWhatsapp,
    useCreatePipeConfirmacao,
    useCreatePipeProposta,
    useSystemPipes,
  } = usePipeOps();
  const [selectedPipe, setSelectedPipe] = useState("");
  const [selectedStage, setSelectedStage] = useState("");
  const { data: customPipelines = [] } = useCustomPipelines();
  const { data: systemPipes } = useSystemPipes();
  const customPipelineId = selectedPipe.startsWith("custom:") ? selectedPipe.slice(7) : undefined;
  const { data: customStages = [] } = useCustomPipelineStages(customPipelineId);
  const { stagesByPipe } = useAllPipelineStageOptions();
  const createPipeWhatsapp = useCreatePipeWhatsapp();
  const createPipeConfirmacao = useCreatePipeConfirmacao();
  const createPipeProposta = useCreatePipeProposta();
  const addLeadToCustomPipe = useAddLeadToCustomPipe();

  // Funis de sistema REAIS da org, com o nome que ELA usa (SCRUM-608/641):
  // org sem o funil (linha de display ausente) ou com ele oculto não recebe a
  // opção — oferecer criaria negócio num funil que ela não tem, sem erro.
  const pipeOptions = useMemo(() => {
    const standard = destinosDeSistema(systemPipes).map(d => ({
      value: `std:${d.pipeType}`,
      label: d.label,
    }));
    const custom = customPipelines.map(p => ({ value: `custom:${p.id}`, label: p.name }));
    return [...standard, ...custom];
  }, [systemPipes, customPipelines]);

  const stageOptions = useMemo(() => {
    if (selectedPipe.startsWith("std:")) {
      const pipeType = selectedPipe.slice(4);
      return (stagesByPipe[pipeType] || []).map(s => ({ value: s.value, label: s.label, isLoss: s.isLoss === true }));
    }
    if (selectedPipe.startsWith("custom:") && customStages.length > 0) {
      return customStages.map(s => ({ value: s.id, label: s.name, isLoss: isEtapaDePerda(s) }));
    }
    return [];
  }, [selectedPipe, stagesByPipe, customStages]);

  useEffect(() => {
    if (selectedPipe && stageOptions.length > 0 && !selectedStage) {
      // Default nunca cai na etapa de perda: nascer perdido gravaria a perda sem motivo.
      const primeira = stageOptions.find((o) => !o.isLoss);
      if (primeira) setSelectedStage(primeira.value);
    }
  }, [selectedPipe, stageOptions, selectedStage]);
  const etapaSelecionadaEhPerda = stageOptions.find((o) => o.value === selectedStage)?.isLoss === true;

  // Reset para página 0 quando filtros ou ordenação mudam. A ordenação entra
  // aqui pelo mesmo motivo dos filtros: a página 5 da ordem anterior não é a
  // página 5 da nova, e ficar nela devolve um pedaço arbitrário da lista.
  useEffect(() => {
    setPage(0);
  }, [searchQuery, filterOrigin, filterQualification, filterClassificacao, usaLeiDoErp, usaCadastroErpCafeJurere, filterResponsible, filterAgenda, ufFilter, ficha, createdFrom, createdTo, sort.key, sort.direction]);

  // Com a contagem no teto, "Próxima" vale enquanto a página vem cheia — então
  // num recorte de exatamente N×50 leads a página seguinte chega vazia (e um
  // lead apagado pode esvaziar a última). Página vazia depois da primeira não
  // é estado útil: volta uma.
  const leadsLoaded = leadsQuery.isSuccess && !leadsQuery.isFetching;
  useEffect(() => {
    if (!redirecionarParaCarteira && page > 0 && leadsLoaded && loadedLeads.length === 0) {
      setPage((p) => Math.max(0, p - 1));
    }
  }, [redirecionarParaCarteira, page, leadsLoaded, loadedLeads.length]);

  /**
   * ADR-0024 decisão 2 — os quatro cards contam a ORGANIZAÇÃO.
   *
   * Antes, três deles filtravam o array `leads`, que é **a página atual** (25
   * linhas), e ficavam encostados num "Total" que vinha de `useLeadsCount` e
   * contava a org. Três números de página ao lado de um total de organização,
   * sem nada na tela marcando a diferença — numa org com 2.987 leads, "deste
   * mês" reportava o que coubesse numa página.
   *
   * O corte de "deste mês" também mudou de fuso: era o do navegador, virou o da
   * org, que é o que o resto do produto usa.
   */
  const { data: orgStats, isLoading: isLoadingStats } = useLeadsStats({
    searchQuery, filterOrigin, filterQualification, filterClassificacao, usaLeiDoErp, usaCadastroErpCafeJurere, usaListaFria, filterResponsible,
    filterUf: ufFilter, filterAgenda, createdFrom, createdTo, donosMultiplos, ficha,
  });

  // Redesign aprovado pelo CTO em 2026-09-11 — a tela é a versão nova.
  // O ramo antigo (isV2=false) fica dormente e sai por inteiro no ship.
  const isV2 = true;

  // Busca em foco: o input cresce e a contagem à direita sai de cena.
  const [searchFocused, setSearchFocused] = useState(false);

  const stats = useMemo(() => ({
    total: totalLeads ?? { value: leads.length, capped: false },
    thisMonth: orgStats?.thisMonth ?? EMPTY_COUNT,
    withSDR: orgStats?.withOwner ?? EMPTY_COUNT,
  }), [totalLeads, leads.length, orgStats]);

  const handleOpenDialog = (lead?: any) => {
    if (lead) {
      setEditingLead(lead);
      setFormData({
        name: lead.name || "",
        company: lead.company || "",
        email: lead.email || "",
        phone: lead.phone || "",
        origin: lead.origin || "outro",
        segment: lead.segment || "",
        faturamento: lead.faturamento,
        urgency: lead.urgency || "",
        notes: lead.notes || "",
        responsible_id: lead.responsible_id,
        pre_sale_responsible_id: lead.pre_sale_responsible_id,
        sale_responsible_id: lead.sale_responsible_id,
        compromisso_date: lead.compromisso_date ? lead.compromisso_date.slice(0, 16) : "",
      });
    } else {
      setEditingLead(null);
      setFormData(initialFormData);
      setSelectedPipe("");
      setSelectedStage("");
    }
    setIsDialogOpen(true);
  };

  const handleSubmit = async () => {
    if (!formData.name.trim()) {
      toast.error("Nome é obrigatório");
      return;
    }

    // Verificar se ainda está carregando
    if (isLoadingTeamMember || isFetchingTeamMember) {
      toast.info("Carregando informações da organização...");
      return;
    }

    // Verificar se tem organization_id
    if (!currentTeamMember?.organization_id) {
      toast.error(
        "Você precisa estar vinculado a uma organização. Execute o script SQL 'SOLUCAO_DEFINITIVA_RLS.sql' no Supabase Dashboard e recarregue a página.",
        { duration: 10000 }
      );
      console.error("❌ Team member sem organization_id:", {
        currentTeamMember,
        hasTeamMember: !!currentTeamMember,
        organizationId: currentTeamMember?.organization_id,
        isLoading: isLoadingTeamMember,
        isFetching: isFetchingTeamMember,
      });
      return;
    }

    try {
      const payload = {
        ...formData,
        origin: formData.origin as any,
        faturamento: formData.faturamento || null,
        responsible_id: formData.responsible_id || null,
        pre_sale_responsible_id: formData.pre_sale_responsible_id || null,
        sale_responsible_id: formData.sale_responsible_id || null,
        compromisso_date: formData.compromisso_date ? new Date(formData.compromisso_date).toISOString() : null,
        organization_id: currentTeamMember.organization_id,
      };

      if (editingLead) {
        await updateLead.mutateAsync({ id: editingLead.id, ...payload });
        toast.success("Lead atualizado!");
      } else {
        const newLead = await createLead.mutateAsync(payload);

        // Insert lead into selected funnel/stage
        let pipeInserted = false;
        if (newLead?.id && selectedPipe && selectedStage && !etapaSelecionadaEhPerda) {
          try {
            if (selectedPipe === "std:whatsapp") {
              await createPipeWhatsapp.mutateAsync({ lead_id: newLead.id, status: selectedStage, organization_id: currentTeamMember!.organization_id });
            } else if (selectedPipe === "std:confirmacao") {
              await createPipeConfirmacao.mutateAsync({ lead_id: newLead.id, status: selectedStage, organization_id: currentTeamMember!.organization_id });
            } else if (selectedPipe === "std:propostas") {
              await createPipeProposta.mutateAsync({ lead_id: newLead.id, status: selectedStage, organization_id: currentTeamMember!.organization_id });
            } else if (selectedPipe.startsWith("custom:")) {
              await addLeadToCustomPipe.mutateAsync({ pipeline_id: selectedPipe.slice(7), lead_id: newLead.id, stage_id: selectedStage });
            }
            pipeInserted = true;
          } catch (pipeError: any) {
            console.error("Erro ao inserir lead no funil:", pipeError);
            toast.error("Lead criado, mas houve erro ao inseri-lo no funil.");
          }
        }

        const pipeName = pipeInserted ? pipeOptions.find(p => p.value === selectedPipe)?.label : null;
        toast.success(pipeName ? `Lead criado e adicionado ao funil ${pipeName}!` : "Lead criado!");
      }
      setIsDialogOpen(false);
      setFormData(initialFormData);
      setEditingLead(null);
    } catch (error: any) {
      console.error("❌ Erro ao salvar lead:", {
        message: error?.message,
        details: error?.details,
        hint: error?.hint,
        code: error?.code,
        fullError: error,
      });
      
      if (error?.code === '42501' || error?.message?.includes('permission denied')) {
        toast.error("Erro de permissão. Verifique as políticas RLS no Supabase.");
      } else if (error?.code === '23503' || error?.message?.includes('foreign key')) {
        toast.error("Erro: organização não encontrada. Execute o script SQL de vinculação.");
      } else {
        notifyError(error, { fallback: "Não foi possível salvar lead." });
      }
    }
  };

  /**
   * Menu "···" da linha — extraído pra ser o MESMO nas duas versões da lista
   * (Antes/Depois). Comportamento idêntico ao inline anterior.
   */
  const leadActionsMenu = (lead: Lead) => (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="h-8 w-8"
          aria-label={`Ações de ${lead.name}`}
        >
          <MoreHorizontal className="w-4 h-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onClick={() => handleOpenDialog(lead)}>
          <Edit2 className="w-4 h-4 mr-2" />
          Editar
        </DropdownMenuItem>
        {/* Gaveta do lead. Radio e não itens soltos porque as três são
            mutuamente exclusivas — o usuário precisa ver em qual está antes de
            mover. Mover aqui marca `classificacao_manual`, e a lei do ERP deixa
            de tocar neste lead: é o que impede a escolha de sumir na
            sincronização das 06:00. */}
        {usaLeiDoErp && !usaCadastroErpCafeJurere && <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <Tag className="w-4 h-4 mr-2" />
            Classificação
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            <DropdownMenuRadioGroup
              // Mesma razão do cast em `useLeadClassificacao`: a coluna existe
              // em prod, o `types.ts` commitado é que está atrasado. Regenerar
              // expõe 15 erros de outras frentes.
              value={(lead as { classificacao?: string }).classificacao ?? "lead"}
              onValueChange={(v) =>
                mudarClassificacao({
                  leadId: lead.id,
                  classificacao: v as LeadClassificacao,
                })
              }
            >
              {LEAD_CLASSIFICACOES.map((c) => (
                <DropdownMenuRadioItem key={c} value={c}>
                  {LEAD_CLASSIFICACAO_CONFIG[c].label}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuSubContent>
        </DropdownMenuSub>}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onClick={() => {
            setLeadToDelete(lead);
            setDeleteConfirmOpen(true);
          }}
          className="text-destructive focus:text-destructive"
          disabled={!canDeleteLead}
        >
          <Trash2 className="w-4 h-4 mr-2" />
          Excluir
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );

  // O redirect sai em `useRedirecionaAbaClientes`; até lá a página não pinta
  // uma aba que não existe mais.
  if (redirecionarParaCarteira) return null;

  return (
    <div className="space-y-5">
      <PageHeader
        title={leadsLabel}
        subtitle="Da primeira conversa à próxima compra."
        secondaryActions={[
          { label: "Importações", icon: History, onSelect: () => setIsImportHistoryOpen(true) },
          { label: "Importar", icon: FileUp, onSelect: () => setIsImportModalOpen(true), disabled: !canImport },
        ]}
        secondaryActionsLabel="Mais ações de leads"
        actions={<>
          {/* Exportar é ícone (mockup): a ação é rara e o rótulo vai no title. */}
          <Button
            variant="outline"
            size="icon"
            aria-label="Exportar"
            title="Exportar leads"
            onClick={() => setIsExportModalOpen(true)}
            disabled={!canExport}
          >
            <FileDown />
          </Button>
          {naAbaListaFria ? (
            <Button onClick={() => setNovaBuscaAberta(true)} disabled={!podeEditarListaFria}>
              <Plus />
              Nova busca
            </Button>
          ) : (
            <Button onClick={() => handleOpenDialog()} disabled={!canCreateLead}>
              <Plus />
              Novo lead
            </Button>
          )}
        </>}
        tabs={
          /* A gaveta recorta a lista — pílula escura, mesmos valores. Clientes
             saiu daqui: a carteira é a página `/carteira` (CTO 2026-10-16). */
          <Tabs value={filterClassificacao} onValueChange={setFilterClassificacao}>
            <TabsList variant="pill" aria-label="Classificação dos leads">
              {tabOptions.map(option => (
                <TabsTrigger key={option.value} value={option.value}>
                  {{ lead: "Leads", perdido: "Inativos" }[option.value] ?? option.label}
                  <span className="text-[11px] font-bold tabular-nums opacity-70">
                    {formatCappedCount(tabCounts[option.value])}
                  </span>
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        }
      />
      {/* Lista fria: as buscas (em andamento e a revisar) moram no topo da aba. */}
      {naAbaListaFria && <BuscasCard podeEditar={podeEditarListaFria} />}

      {/* Stats */}
      {isV2 ? (
        <LeadsStatsV2
          total={stats.total}
          thisMonth={stats.thisMonth}
          withOwner={stats.withSDR}
          isLoading={isLoadingStats}
          filters={{
            thisMonth: {
              active: hasCreatedRange,
              toggle: () => {
                if (hasCreatedRange) return clearCreatedRange();
                setSearchParams((prev) => {
                  const next = new URLSearchParams(prev);
                  next.set("from", monthStartInTz(orgTimezone || "America/Sao_Paulo").toISOString());
                  next.delete("to");
                  return next;
                }, { replace: true });
              },
            },
            unassigned: {
              active: filterResponsible === "none",
              toggle: () => {
                // "Sem dono" e "Meus" se excluem: pedir os sem dono é sair do "Meus".
                if (visaoLeads.donoForcado) {
                  visaoLeads.setVisao("todos");
                  return setFilterResponsible("none");
                }
                setFilterResponsible(filterResponsible === "none" ? "all" : "none");
              },
            },
          }}
        />
      ) : (
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          className="stat-card"
        >
          <p className="stat-card-label">Total de Leads</p>
          <p className="text-xl font-bold">{formatCappedCount(stats.total)}</p>
        </motion.div>
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.1 }}
          className="stat-card"
        >
          <p className="stat-card-label">Este Mês</p>
          <p className="text-xl font-bold text-primary">{formatCappedCount(stats.thisMonth)}</p>
        </motion.div>
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.15 }}
          className="stat-card"
        >
          <p className="stat-card-label">Com Responsável</p>
          <p className="text-xl font-bold text-success">{formatCappedCount(stats.withSDR)}</p>
        </motion.div>
      </div>
      )}

      {/* Filtros — uma linha de chips (mockup V5). Cada chip abre a mesma
          lista que o Select abria; ligado, vira tinta e diz o valor. */}
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
        {visaoLeads.disponivel && (
          <VisaoMeuTodosToggle
            rotulo="Visão dos leads"
            visao={visaoLeads.visao}
            onChange={visaoLeads.setVisao}
            className="self-start sm:self-auto"
          />
        )}
        {/* A busca respira no foco: cresce de 360 px até ~36 rem. */}
        <div
          className={cn(
            "relative w-full transition-[max-width] duration-300 ease-standard",
            searchFocused ? "sm:max-w-xl" : "sm:max-w-[360px]",
          )}
        >
          <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
          <Input
            placeholder="Buscar por nome, empresa, e-mail ou telefone…"
            value={searchInput}
            onChange={(e) => setSearchQuery(e.target.value)}
            onFocus={() => setSearchFocused(true)}
            onBlur={() => setSearchFocused(false)}
            className="h-[38px] rounded-full pl-10 shadow-relevo"
          />
        </div>
        {/* No celular os chips viram uma faixa que rola; no desktop o invólucro
            some (`sm:contents`) e eles voltam a ser itens da linha. */}
        <div className="-mx-4 flex items-center gap-2 overflow-x-auto px-4 pb-1 scrollbar-hide sm:contents">
          {/* Com a Ficha do Parceiro, origem, qualificação, dono e agenda moram
              no painel de filtros (um botão só); os chips soltos ficam para as
              demais organizações. */}
          {fichaDoParceiro && (
            <FilterChip
              icon={SlidersHorizontal}
              active={filtrosAtivos > 0}
              count={filtrosAtivos > 0 ? filtrosAtivos : undefined}
              aria-haspopup="dialog"
              onClick={() => setFiltrosAberto(true)}
            >
              Filtros
            </FilterChip>
          )}
          {!fichaDoParceiro && (<>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <FilterChip caret active={filterOrigin !== "all"}>
                {filterOrigin !== "all" ? `Origem: ${LEAD_LIST_ORIGIN_LABELS[filterOrigin] ?? filterOrigin}` : "Origem"}
              </FilterChip>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-52">
              <DropdownMenuRadioGroup value={filterOrigin} onValueChange={setFilterOrigin}>
                <DropdownMenuRadioItem value="all">Todas as origens</DropdownMenuRadioItem>
                <DropdownMenuSeparator />
                {Object.entries(LEAD_LIST_ORIGIN_LABELS).map(([key, label]) => (
                  <DropdownMenuRadioItem key={key} value={key}>{label}</DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <FilterChip
                caret
                active={filterQualification !== "all"}
                icon={filterQualification !== "all" && filterQualification !== "none"
                  ? QUALIFICATION_TIER_CONFIG[filterQualification as QualificationTier]?.icon
                  : undefined}
              >
                {filterQualification === "all"
                  ? "Qualificação"
                  : filterQualification === "none"
                    ? "Sem qualificação"
                    : `Qualificação: ${QUALIFICATION_TIER_CONFIG[filterQualification as QualificationTier]?.label ?? filterQualification}`}
              </FilterChip>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-56">
              <DropdownMenuRadioGroup value={filterQualification} onValueChange={setFilterQualification}>
                <DropdownMenuRadioItem value="all">Todas as qualificações</DropdownMenuRadioItem>
                <DropdownMenuSeparator />
                {QUALIFICATION_TIERS.map((tier) => {
                  const cfg = QUALIFICATION_TIER_CONFIG[tier];
                  const Icon = cfg.icon;
                  return (
                    <DropdownMenuRadioItem key={tier} value={tier}>
                      <Icon className={cn("mr-2 h-3.5 w-3.5", cfg.colorClass)} />
                      {cfg.label}
                    </DropdownMenuRadioItem>
                  );
                })}
                <DropdownMenuRadioItem value="none">
                  <CircleDashed className="mr-2 h-3.5 w-3.5 text-muted-foreground" />
                  Sem qualificação
                </DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
          {/* Dono da conta — casa exatamente o que a coluna homônima da lista
              mostra (`sale ?? pre_sale ?? responsible`, ver lead-list-filters).
              Em "Meus" o dono já está decidido: o chip sai para não mentir. */}
          {!visaoLeads.donoForcado && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <FilterChip caret active={filterResponsible !== "all"} icon={filterResponsible === "none" ? UserX : undefined}>
                {filterResponsible === "all"
                  ? "Dono da conta"
                  : filterResponsible === "none"
                    ? "Sem dono"
                    : `Dono: ${responsibleMembers.find((m) => m.id === filterResponsible)?.name ?? "—"}`}
              </FilterChip>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="max-h-80 w-56 overflow-y-auto">
              <DropdownMenuRadioGroup value={filterResponsible} onValueChange={setFilterResponsible}>
                <DropdownMenuRadioItem value="all">Todos os donos</DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="none">
                  <UserX className="mr-2 h-3.5 w-3.5 text-muted-foreground" />
                  Sem dono
                </DropdownMenuRadioItem>
                {responsibleMembers.length > 0 && <DropdownMenuSeparator />}
                {responsibleMembers.map((m) => (
                  <DropdownMenuRadioItem key={m.id} value={m.id}>{m.name}</DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
          )}
          {/* Agenda do cliente — reunião aberta, próximo contato ou mensagem por
              sair (`tem_agenda`, ver lead-list-filters). Só na Ficha do Parceiro. */}
          {fichaDoParceiro && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <FilterChip
                caret
                active={filterAgenda !== "all"}
                icon={filterAgenda === "sem" ? CalendarX : filterAgenda === "com" ? CalendarCheck : undefined}
              >
                {filterAgenda === "com" ? "Agendados" : filterAgenda === "sem" ? "Não agendados" : "Agenda"}
              </FilterChip>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-48">
              <DropdownMenuRadioGroup value={filterAgenda} onValueChange={setFilterAgenda}>
                <DropdownMenuRadioItem value="all">Todos</DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="com">
                  <CalendarCheck className="mr-2 h-3.5 w-3.5 text-muted-foreground" />
                  Agendados
                </DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="sem">
                  <CalendarX className="mr-2 h-3.5 w-3.5 text-muted-foreground" />
                  Não agendados
                </DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
          )}
          </>)}
          <span className="hidden flex-1 sm:block" />
          <SavedViewsDropdown
            entityType="leads"
            currentFilters={filterState}
            defaultFilters={DEFAULT_LEADS_FILTERS}
            onApplyFilters={(f) => setFilterState(() => f)}
            activeViewId={activeViewId}
            onActiveViewChange={handleActiveViewChange}
          />
        </div>
      </div>

      {fichaDoParceiro && chipsFiltros.length > 0 && (
        <div className="flex flex-wrap items-center gap-2" aria-label="Filtros aplicados">
          {chipsFiltros.map((c) => (
            <Badge key={c.id} variant="soft" className="gap-1.5 py-1 pl-2.5 pr-1.5 font-medium">
              {c.label}
              <button
                type="button"
                onClick={() => aplicarPainel(c.remover(painelAplicado))}
                aria-label={`Remover filtro: ${c.label}`}
                className="ml-0.5 rounded-full p-0.5 transition-colors hover:bg-card"
              >
                <X className="h-3 w-3" />
              </button>
            </Badge>
          ))}
          <button
            type="button"
            onClick={() => aplicarPainel({ ...PAINEL_VAZIO, dono: visaoLeads.donoForcado ? painelAplicado.dono : "all" })}
            className="text-xs font-medium text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
          >
            Limpar filtros
          </button>
        </div>
      )}
      {fichaDoParceiro && (
        <LeadsFiltersSheet
          open={filtrosAberto}
          onOpenChange={setFiltrosAberto}
          valor={painelAplicado}
          onAplicar={aplicarPainel}
          membros={responsibleMembers}
          tags={todasTags}
          mostrarErp={usaLeiDoErp || usaCadastroErpCafeJurere}
          donoForcado={!!visaoLeads.donoForcado}
        />
      )}

      {/* Chip da janela de criação — sem isso o deep-link do Comando filtra a
          lista silenciosamente e o usuário lê "sumiram leads". */}

      {hasCreatedRange && (
        <div className="flex items-center gap-2">
          <Badge variant="soft" className="gap-1.5 py-1 pl-2.5 pr-1.5 font-medium">
            <Calendar className="h-3.5 w-3.5" />
            {createdFrom && createdTo
              ? formatDayInTz(createdFrom, orgTimezone) === formatDayInTz(createdTo, orgTimezone)
                ? `Criados em ${formatDayInTz(createdFrom, orgTimezone)}`
                : `Criados entre ${formatDayInTz(createdFrom, orgTimezone)} e ${formatDayInTz(createdTo, orgTimezone)}`
              : createdFrom
                ? `Criados a partir de ${formatDayInTz(createdFrom, orgTimezone)}`
                : `Criados até ${formatDayInTz(createdTo!, orgTimezone)}`}
            <button
              type="button"
              onClick={clearCreatedRange}
              aria-label="Remover filtro de período"
              className="ml-0.5 rounded-full p-0.5 transition-colors hover:bg-card"
            >
              <X className="h-3 w-3" />
            </button>
          </Badge>
        </div>
      )}

      {/* Chip do recorte de atribuição — pela mesma razão do chip acima: sem
          ele o deep-link filtra a lista em silêncio e o admin lê "sumiram leads". */}
      {hasAssignmentFilter && (
        <div className="flex items-center gap-2">
          <Badge variant="soft" className="gap-1.5 py-1 pl-2.5 pr-1.5 font-medium">
            <UserX className="h-3.5 w-3.5" />
            Sem responsável
            <button
              type="button"
              onClick={clearAssignmentFilter}
              aria-label="Remover filtro de atribuição"
              className="ml-0.5 rounded-full p-0.5 transition-colors hover:bg-card"
            >
              <X className="h-3 w-3" />
            </button>
          </Badge>
        </div>
      )}

      {fichaDoParceiro && (
        <LeadsSelecaoFaixa
          naPagina={allLeadIds.length}
          paginaInteiraMarcada={paginaInteiraMarcada}
          podeHaverMais={hasNextPage || page > 0}
          totalSelecionado={bulk.count}
          filtroInteiro={filtroInteiroValido ? { truncado: filtroInteiroValido.truncado, max: MAX_SELECAO_FILTRO } : null}
          leitura={leituraIds}
          onSelecionarTodos={selecionarTodosDoFiltro}
          onCancelar={cancelarLeitura}
          onLimpar={() => { limparSelecao(); setFiltroInteiro(null); }}
        />
      )}

      {/* Table (desktop) / Card list (mobile) */}
      <div className={cn(!isMobile && "overflow-hidden rounded-card border border-card-border bg-card shadow-relevo")}>
        {isMobile ? (
          <div className="space-y-2.5 py-0.5">
            {/* Ordenação do celular: no desktop quem ordena é o cabeçalho da
                tabela, que aqui não existe — sem esta faixa o telefone ficava
                preso na ordem padrão (inv:H5-22).

                `setPersistedSort` e NÃO `handleSortChange`: os dois contratos
                são diferentes de propósito. O cabeçalho do desktop entrega a
                COLUNA clicada e quem resolve a direção é o `handleSortChange`;
                a faixa do celular já resolve com `toggleLeadSort` e entrega a
                ordenação PRONTA. Ligar um no outro aplicava o toggle duas
                vezes — e `LEAD_SORT_COLUMNS[{objeto}]` é `undefined`, então
                tocar num chip derrubava a lista com TypeError. */}
            <LeadMobileSortBar sort={sort} onSortChange={setPersistedSort} />
            {isLoading ? (
              Array.from({ length: 5 }).map((_, i) => (
                <Skeleton key={i} className="h-24 w-full rounded-card" />
              ))
            ) : leads.length === 0 ? (
              <div className="rounded-card border border-card-border bg-card py-10 text-center text-sm text-muted-foreground shadow-relevo">
                Nenhum lead encontrado
              </div>
            ) : (
              leads.map((lead: Lead) => (
                <LeadMobileCard
                  key={lead.id}
                  lead={lead as LeadMobileCardLead}
                  standing={standings[lead.id]}
                  ciclo={reorderCycles?.[lead.id]}
                  selecionado={bulk.isSelected(lead.id)}
                  onOpen={() => openLead(lead.id)}
                  originLabel={LEAD_LIST_ORIGIN_LABELS[lead.origin ?? "outro"] || lead.origin || "outro"}
                  originClassName={originColors[lead.origin ?? "outro"] || originColors.outro}
                  createdLabel={formatDayInTz(lead.created_at, orgTimezone)}
                />
              ))
            )}
          </div>
        ) : (
          // V2 cabe na viewport por desenho (grade compressível + truncate):
          // sem min-width e sem rolagem lateral. A V1 mantém as suas.
          <div className={cn(!isV2 && "overflow-x-auto pb-1")}>
            <div className={isV2 ? "w-full" : LEAD_LIST_MIN_WIDTH}>
              {isV2 ? (
                <LeadListHeaderV2
                  sort={sort}
                  onSortChange={handleSortChange}
                  selectAll={
                    <Checkbox
                      checked={paginaInteiraMarcada}
                      onCheckedChange={selecionarPagina}
                      aria-label="Selecionar todos os leads da página"
                    />
                  }
                />
              ) : (
              <LeadListHeader
                sort={sort}
                onSortChange={handleSortChange}
                selectAll={
                  <Checkbox
                    checked={paginaInteiraMarcada}
                    onCheckedChange={selecionarPagina}
                    aria-label="Selecionar todos os leads da página"
                  />
                }
              />
              )}
              {isLoading ? (
                isV2 ? (
                  <div className="divide-y divide-border">
                    {Array.from({ length: 6 }).map((_, i) => (
                      <div key={i} className="flex h-14 items-center gap-4 px-4">
                        <Skeleton className="size-4 rounded" />
                        <Skeleton className="size-8 rounded-full" />
                        <Skeleton className="h-3.5 w-40" />
                        <Skeleton className="ml-auto h-3.5 w-24" />
                      </div>
                    ))}
                  </div>
                ) : (
                <div className="space-y-2.5">
                  {Array.from({ length: 5 }).map((_, i) => (
                    <Skeleton key={i} className="h-[70px] w-full rounded-lg" />
                  ))}
                </div>
                )
              ) : leads.length === 0 ? (
                <div className={cn(
                  "py-10 text-center text-sm text-muted-foreground",
                  isV2 ? "px-4" : "rounded-lg border border-dashed border-border bg-card",
                )}>
                  Nenhum lead encontrado
                </div>
              ) : isV2 ? (
                leads.map((lead: Lead) => (
                  <LeadListRowV2
                    key={lead.id}
                    lead={lead as LeadListItem}
                    metrics={dataMetrics[lead.id]}
                    deals={leadDeals?.[lead.id]}
                    standing={standings[lead.id]}
                    relacaoPorCadastroErp={usaCadastroErpCafeJurere}
                    ciclo={reorderCycles?.[lead.id]}
                    selected={bulk.isSelected(lead.id)}
                    onToggleSelect={() => bulk.toggle(lead.id)}
                    onOpen={() => openLead(lead.id)}
                    createdLabel={formatDayInTz(lead.created_at, orgTimezone)}
                    originLabel={LEAD_LIST_ORIGIN_LABELS[lead.origin ?? "outro"] || lead.origin || "Outros"}
                    originClassName={originColors[lead.origin ?? "outro"] || originColors.outro}
                    actions={leadActionsMenu(lead)}
                  />
                ))
              ) : (
                leads.map((lead: Lead) => (
                  <LeadListRow
                    key={lead.id}
                    lead={lead as LeadListItem}
                    metrics={dataMetrics[lead.id]}
                    deals={leadDeals?.[lead.id]}
                    standing={standings[lead.id]}
                    relacaoPorCadastroErp={usaCadastroErpCafeJurere}
                    ciclo={reorderCycles?.[lead.id]}
                    selected={bulk.isSelected(lead.id)}
                    onToggleSelect={() => bulk.toggle(lead.id)}
                    onOpen={() => openLead(lead.id)}
                    createdLabel={formatDayInTz(lead.created_at, orgTimezone)}
                    originLabel={LEAD_LIST_ORIGIN_LABELS[lead.origin ?? "outro"] || lead.origin || "Outros"}
                    originClassName={originColors[lead.origin ?? "outro"] || originColors.outro}
                    actions={leadActionsMenu(lead)}
                  />
                ))
              )}
            </div>
          </div>
        )}

        {/* Rodapé — quanto da lista está na tela + páginas (mockup V5). */}
        {!isLoading && leads.length > 0 && totalLeads !== undefined && (
          <div className={cn("flex flex-wrap items-center justify-between gap-3 py-3", !isMobile && "border-t border-border px-4")}>
            <span className="text-[13px] tabular-nums text-muted-foreground">
              {formatShownTotal(totalLeads, page, LEADS_PAGE_SIZE, leads.length)}
            </span>
            {(page > 0 || hasNextPage) && (
              <LeadsPageSegments page={page} lastPage={lastPage} hasNext={hasNextPage} onChange={setPage} />
            )}
          </div>
        )}
      </div>


      <ImportLeadsModal open={isImportModalOpen} onOpenChange={setIsImportModalOpen} />

      <NovaBuscaDialog aberto={novaBuscaAberta} onFechar={() => setNovaBuscaAberta(false)} saldos={saldosListaFria} />

      <ExportLeadsModal
        open={isExportModalOpen}
        onOpenChange={setIsExportModalOpen}
        listFilters={{ searchQuery, filterOrigin, filterQualification, filterClassificacao, usaLeiDoErp, usaCadastroErpCafeJurere, usaListaFria, filterResponsible, filterUf: ufFilter, filterAgenda, createdFrom, createdTo, donosMultiplos, ...ficha }}
      />

      <Dialog open={isImportHistoryOpen} onOpenChange={setIsImportHistoryOpen}>
        <DialogContent className="sm:max-w-[600px] max-h-[80vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Histórico de importações</DialogTitle>
          </DialogHeader>
          <ImportHistoryPanel />
        </DialogContent>
      </Dialog>

      {/* Lead Dialog */}
      <Dialog open={isDialogOpen} onOpenChange={(open) => { setIsDialogOpen(open); if (!open) { setSelectedPipe(""); setSelectedStage(""); } }}>
        <DialogContent className="sm:max-w-[600px] max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {editingLead ? "Editar lead" : "Novo lead"}
            </DialogTitle>
          </DialogHeader>
          <div className="grid gap-4 py-2">
            <div className="grid grid-cols-2 gap-4">
              <div className="grid gap-2">
                <Label htmlFor="name">Nome *</Label>
                <Input
                  id="name"
                  value={formData.name}
                  onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                  placeholder="Nome do lead"
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="company">Empresa</Label>
                <Input
                  id="company"
                  value={formData.company}
                  onChange={(e) => setFormData({ ...formData, company: e.target.value })}
                  placeholder="Nome da empresa"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div className="grid gap-2">
                <Label htmlFor="email">E-mail</Label>
                <Input
                  id="email"
                  type="email"
                  value={formData.email}
                  onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                  placeholder="email@empresa.com"
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="phone">Telefone</Label>
                <Input
                  id="phone"
                  value={formData.phone}
                  onChange={(e) => setFormData({ ...formData, phone: e.target.value })}
                  placeholder="(11) 99999-9999"
                />
              </div>
            </div>

            <div className="grid gap-2">
              <Label htmlFor="origin">Origem</Label>
              <Select
                value={formData.origin}
                onValueChange={(v) => setFormData({ ...formData, origin: v })}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Object.entries(LEAD_LIST_ORIGIN_LABELS).map(([key, label]) => (
                    <SelectItem key={key} value={key}>{label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* FUNIL — only visible when creating a new lead */}
            {!editingLead && (
              <div className="grid grid-cols-2 gap-4">
                <div className="grid gap-2">
                  <Label>Adicionar ao funil</Label>
                  <Select
                    value={selectedPipe}
                    onValueChange={(v) => { setSelectedPipe(v); setSelectedStage(""); }}
                  >
                    <SelectTrigger>
                      <SelectValue placeholder="Nenhum (opcional)" />
                    </SelectTrigger>
                    <SelectContent>
                      {pipeOptions.map((opt) => (
                        <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                {selectedPipe && stageOptions.length > 0 && (
                  <div className="grid gap-2">
                    <Label>Etapa inicial</Label>
                    <Select value={selectedStage} onValueChange={setSelectedStage}>
                      <SelectTrigger>
                        <SelectValue placeholder="Selecione…" />
                      </SelectTrigger>
                      <SelectContent>
                        {stageOptions.map((opt) => (
                          <SelectItem
                            key={opt.value}
                            value={opt.value}
                            disabled={opt.isLoss}
                            title={opt.isLoss ? ETAPA_DE_PERDA_INDISPONIVEL : undefined}
                          >
                            {opt.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                )}
              </div>
            )}

            <div className="grid grid-cols-2 gap-4">
              <div className="grid gap-2">
                <Label htmlFor="segment">Segmento</Label>
                <Input
                  id="segment"
                  value={formData.segment}
                  onChange={(e) => setFormData({ ...formData, segment: e.target.value })}
                  placeholder="Ex.: Tecnologia, Varejo…"
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="faturamento">Faturamento</Label>
                <Input
                  id="faturamento"
                  value={formData.faturamento}
                  onChange={(e) => setFormData({ ...formData, faturamento: e.target.value })}
                  placeholder="Ex.: R$ 100.000, acima de 1 mi…"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div className="grid gap-2">
                <Label>Resp. Pré-Venda</Label>
                <Select
                  value={formData.pre_sale_responsible_id || "none"}
                  onValueChange={(v) => setFormData({ ...formData, pre_sale_responsible_id: v === "none" ? null : v })}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="Selecionar" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">Nenhum</SelectItem>
                    {responsibleMembers.map(member => (
                      <SelectItem key={member.id} value={member.id}>{member.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="grid gap-2">
                <Label>Resp. Venda</Label>
                <Select
                  value={formData.sale_responsible_id || "none"}
                  onValueChange={(v) => setFormData({ ...formData, sale_responsible_id: v === "none" ? null : v })}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="Selecionar" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">Nenhum</SelectItem>
                    {responsibleMembers.map(member => (
                      <SelectItem key={member.id} value={member.id}>{member.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div className="grid gap-2">
                <Label htmlFor="compromisso_date">Compromisso marcado</Label>
                <Input
                  id="compromisso_date"
                  type="datetime-local"
                  value={formData.compromisso_date}
                  onChange={(e) => setFormData({ ...formData, compromisso_date: e.target.value })}
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="urgency">Urgência</Label>
                <Input
                  id="urgency"
                  value={formData.urgency}
                  onChange={(e) => setFormData({ ...formData, urgency: e.target.value })}
                  placeholder="Ex.: Alta, Média, Baixa…"
                />
              </div>
            </div>

            <div className="grid gap-2">
              <Label htmlFor="notes">Observações</Label>
              <Textarea
                id="notes"
                value={formData.notes}
                onChange={(e) => setFormData({ ...formData, notes: e.target.value })}
                placeholder="Anotações sobre o lead…"
                rows={3}
              />
            </div>
          </div>

          <div className="flex justify-end gap-2 border-t border-border pt-4">
            <Button variant="outline" onClick={() => setIsDialogOpen(false)}>
              Cancelar
            </Button>
            <Button onClick={handleSubmit} disabled={createLead.isPending || updateLead.isPending}>
              {editingLead ? "Salvar" : "Criar lead"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Bulk Action Bar */}
      <BulkActionBar
        selectedIds={bulk.selectedIds}
        onClear={() => { bulk.clearSelection(); setFiltroInteiro(null); }}
        leadIds={allLeadIds}
        agirSobreTodaASelecao={fichaDoParceiro}
      />

      {/* Delete Confirmation Dialog */}
      <AlertDialog open={deleteConfirmOpen} onOpenChange={setDeleteConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Excluir lead</AlertDialogTitle>
            <AlertDialogDescription>
              Tem certeza que deseja excluir o lead "{leadToDelete?.name}"? Esta ação irá remover também todas as reuniões, propostas e follow-ups associados.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              onClick={async () => {
                if (leadToDelete) {
                  try {
                    await deleteLead.mutateAsync(leadToDelete.id);
                    toast.success("Lead excluído com sucesso!");
                    setLeadToDelete(null);
                  } catch (error) {
                    toast.error("Erro ao excluir lead");
                  }
                }
              }}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              Excluir
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/**
 * O painel da aba de Leads passa a ser o **Card do Lead** novo.
 *
 * `DealPanelProvider` entra junto porque clicar num negócio dentro do card abre
 * o card do Negócio por cima. É o que permite tirar etapa, reunião e orçamento
 * do card do Lead sem tirar a função de ninguém.
 *
 * SCRUM-124: o segundo painel era o `DealDetailDialog` legado. Passou a ser o
 * `DealCardPanel`, o mesmo que os quatro funis montam. Antes, abrir o MESMO
 * negócio pela aba de Leads e pelo funil dava duas telas diferentes, e nada na
 * interface explicava por quê — a diferença era a porta de entrada, que é
 * exatamente o tipo de coisa que o usuário não tem como deduzir.
 */
export default function Leads() {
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
          <LeadsInner />
        </LeadPanelLayout>
      </DealPanelProvider>
    </LeadPanelProvider>
  );
}
