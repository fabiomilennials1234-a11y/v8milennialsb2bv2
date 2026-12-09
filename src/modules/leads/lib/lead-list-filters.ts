/**
 * Fonte única da semântica de filtro da lista de leads.
 *
 * Módulo PURO — sem dependência de React/Supabase-client. Recebe um query
 * builder do Supabase (postgrest) já escopado por tenant e aplica os filtros
 * visíveis ao usuário (busca, origem, UF, qualificação). Reutilizado por:
 *   - `useLeads` / `useLeadsCount` (lista + contagem, via `applyLeadsFilters`)
 *   - `useExportLeads` (exportação espelha o que está na tela)
 *
 * Manter aqui — e só aqui — evita drift entre a lista e a exportação.
 */

/** Valor da aba "Lista fria" no seletor de gaveta. Não é uma classificação do lead. */
export const ABA_LISTA_FRIA = "lista_fria";

/** Os filtros que a aba de filtros da Ficha do Parceiro acrescenta. Viajam juntos. */
export type FiltrosFicha = Pick<
  LeadListFilterValues,
  "filterSituacao" | "filterCidades" | "filterTagIds" | "filterNegocios" | "filterTelefone"
>;

/** Recortes de negócios da aba de filtros. */
export type NegociosFiltro = "all" | "aberto" | "sem-aberto" | "varios" | "nenhum";

/** Situações que o ERP devolve; `"-"` é "não informada". Fora disso não entra na query. */
const SITUACOES_VALIDAS = new Set(["0", "1", "2", "3", "-"]);

/**
 * Cidade vem de um seletor, mas também de visão salva/localStorage. Dentro de um
 * `in.(...)` do PostgREST, aspas e barras têm significado. Nome de cidade real
 * não as tem, então são removidas; vírgula e parêntese o cliente supabase-js já
 * cita sozinho.
 */
export function cidadeSegura(cidade: string): string | null {
  const c = cidade.replace(/["\\]/g, "").trim();
  return c.length > 0 && c.length <= 80 ? c : null;
}

/** Valores dos filtros da lista de leads aplicáveis a uma query. Todos opcionais;
 * o sentinel `"all"` (e vazio/undefined) significa "sem filtro". */
export interface LeadListFilterValues {
  /** Busca livre — casa contra nome, empresa, e-mail e telefone. */
  searchQuery?: string;
  /**
   * Leads cujo telefone SECUNDÁRIO (`lead_phones`) casa com os dígitos da busca
   * (Chamado 82c50502). Resolvido antes, por `buscarLeadIdsPorTelefoneSecundario`
   * — este módulo é puro e não consulta o banco. Entra no MESMO `or()` da busca:
   * achar pelo celular do "José Luiz - Compras" é achar o cliente.
   */
  secondaryPhoneLeadIds?: string[];
  filterOrigin?: string;
  /** Tier de qualificação, ou os sentinels `"all"` (sem filtro) e `"none"`
   * (leads sem tier — `qualification_tier IS NULL`, ≠ do tier "desqualificado"). */
  filterQualification?: string;
  /**
   * Gaveta do lead: `"lead" | "cliente" | "perdido" | "indefinido"`, ou `"all"` (sem
   * recorte). Filtra no BANCO, não na página carregada — a lista é paginada, e
   * filtrar no cliente mostraria "3 de 12.686" em vez dos 3 de verdade.
   */
  filterClassificacao?: string;
  /**
   * De onde vem a verdade sobre "é cliente?" para ESTA organização.
   *
   * `true` — a org tem integração de ERP, e a gaveta é `leads.classificacao`.
   * `false` (padrão) — ganho prevalece; somente perdas = Perdido; demais = Lead.
   *
   * Vem de `useOrgUsaLeiDoErp`. Ausente = `false`, que é a queda segura: a lei
   * da Relação deriva de dado que toda org tem.
   */
  usaLeiDoErp?: boolean;
  /** Piloto exclusivo da Café Jurerê: cadastro ERP > perda sem ganho > lead. */
  usaCadastroErpCafeJurere?: boolean;
  /**
   * A org tem a Lista fria (flag `lista_fria`)? Então a lista SEPARA a seção:
   * a aba `lista_fria` mostra só os leads de `lista_fria_busca_id`, e todas as
   * outras abas (e a exportação) os escondem. Ausente/false: a lista de sempre,
   * sem tocar na coluna — org sem a flag nem sabe que ela existe.
   */
  usaListaFria?: boolean;
  filterUf?: string;
  /**
   * Agenda do cliente: `"com"` = tem agenda (reunião aberta, próximo contato ou
   * mensagem por sair), `"sem"` = não tem, `"all"`/ausente = sem recorte.
   *
   * Filtra no BANCO pela coluna computada `tem_agenda` (migration
   * `20280206000000`). 🔴 EXIGE essa migration APLICADA antes do front: sem ela o
   * PostgREST devolve 400 e a lista inteira some, não só o filtro.
   */
  filterAgenda?: "all" | "com" | "sem";
  /**
   * Filtros da aba de filtros da Ficha do Parceiro. Todos opcionais e vazios =
   * sem recorte: org/tela sem a aba nunca referencia as colunas computadas
   * (migration `20280212000000`). 🔴 Com valor, EXIGEM essa migration APLICADA
   * antes do front: sem ela o PostgREST devolve 400 e a lista inteira some.
   */
  /** Situação no ERP: códigos `"0".."3"` e/ou `"-"` (não informada). Qualquer uma. */
  filterSituacao?: string[];
  /** Cidades do cadastro do ERP, em maiúsculas. Qualquer uma. */
  filterCidades?: string[];
  /** Etiquetas (ids). O lead com QUALQUER uma entra. */
  filterTagIds?: string[];
  /** Negócios: `"aberto"`, `"sem-aberto"`, `"varios"` (mais de um), `"nenhum"`. */
  filterNegocios?: NegociosFiltro;
  /** Telefone: `"com"` ou `"sem"`. */
  filterTelefone?: "all" | "com" | "sem";
  /** Instante ISO (inclusive) — limite inferior de `created_at`. */
  createdFrom?: string;
  /** Instante ISO (inclusive) — limite superior de `created_at`. */
  createdTo?: string;
  /**
   * Recorte por atribuição. `"unassigned"` = lead sem responsável em NENHUMA
   * das quatro colunas.
   *
   * As quatro, não duas: o RLS de leads e o predicado do chat consideram
   * pre_sale, sale, sdr e closer, e elas divergem entre si em milhares de
   * registros. Um recorte com duas listaria como "sem responsável" lead que o
   * produto considera atribuído — e o admin atribuiria por cima do dono real.
   */
  filterAssignment?: "all" | "unassigned";
  /**
   * Recorte pelo **Dono da conta** — a coluna que a lista exibe. Aceita o id de
   * um `team_member`, ou os sentinels `"all"` (sem filtro) e `"none"` (leads sem
   * dono).
   *
   * Distinto de `filterAssignment`, e de propósito: `filterAssignment` responde
   * "quem enxerga este lead?" (as quatro colunas que o RLS e o chat consideram —
   * pre_sale, sale, sdr, closer) e serve ao deep-link da política de isolamento.
   * Este responde "de quem é este lead na tela?", que é a precedência
   * `sale ?? pre_sale ?? responsible` renderizada em `LeadListRow`. Unificar os
   * dois faria um dos lados mentir: filtrar por Fulano devolveria linha cuja
   * célula diz outro nome, ou "sem dono" esconderia linha que a tela mostra
   * vazia.
   */
  filterResponsible?: string;
  /**
   * A org tem N donos por lead (flag `lead_owners_n_donos`, Chamado 793f4b05)?
   * Então a célula mostra TODOS os donos, e o filtro por dono casa qualquer um
   * deles: principal de venda, principal de pré-venda, co-dono, e o
   * `responsible_id` legado só quando não há principal (é quando ele aparece).
   * Ausente/false: a semântica de sempre, por precedência.
   */
  donosMultiplos?: boolean;
  /**
   * Leads em que o dono filtrado é CO-dono (`lead_owners.role = 'co'`).
   * Resolvido antes, por `buscarLeadIdsCoDono` — este módulo é puro. Os
   * principais já estão nas colunas; só os co-donos precisam da lista.
   */
  coOwnedLeadIds?: string[];
}

/**
 * Colunas do "Dono da conta", na MESMA ordem de precedência que a lista pinta
 * (`LeadListRow`: `sale_responsible ?? pre_sale_responsible ?? responsible`).
 *
 * Mudou a precedência lá? Muda aqui junto — senão o filtro passa a devolver
 * linha cujo nome na célula é outro.
 */
const OWNER_COLUMNS = [
  "sale_responsible_id",
  "pre_sale_responsible_id",
  "responsible_id",
] as const;

/** Sentinel do filtro de dono: leads sem nenhuma das colunas de `OWNER_COLUMNS`. */
const OWNER_NONE = "none";

/**
 * Um id de `team_member` só entra no `or()` do PostgREST depois de provado
 * UUID. O valor vem de um Select nosso, mas também de localStorage (visão
 * salva persistida) — e ali é texto que o usuário pode editar. Sem esta
 * checagem, uma vírgula ou parêntese no valor reescreve a árvore de filtros.
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Predicado PostgREST que casa EXATAMENTE as linhas cuja célula "Dono da conta"
 * mostra `memberId` — não basta `col.eq.X` nas três, porque um lead com
 * `sale_responsible = A` e `responsible = B` exibe "A" e não pode aparecer ao
 * filtrar por B. Por isso cada nível carrega o `is.null` dos anteriores.
 */
function buildOwnerMatch(memberId: string): string {
  return OWNER_COLUMNS.map((col, i) => {
    const anteriores = OWNER_COLUMNS.slice(0, i).map((c) => `${c}.is.null`);
    const igual = `${col}.eq.${memberId}`;
    return anteriores.length ? `and(${[...anteriores, igual].join(",")})` : igual;
  }).join(",");
}

/**
 * Predicado "o membro está entre os donos" (org com N donos). A célula dessa
 * org mostra todos os donos, então qualquer um deles casa: os dois principais
 * pelas colunas, o `responsible_id` legado só onde ele aparece (sem principal),
 * e os co-donos pela lista de ids resolvida antes.
 */
function buildAnyOwnerMatch(memberId: string, coOwnedLeadIds: string[]): string {
  const clauses = [
    `sale_responsible_id.eq.${memberId}`,
    `pre_sale_responsible_id.eq.${memberId}`,
    `and(sale_responsible_id.is.null,pre_sale_responsible_id.is.null,responsible_id.eq.${memberId})`,
  ];
  const co = coOwnedLeadIds.filter((id) => UUID_RE.test(id));
  if (co.length > 0) clauses.push(`id.in.(${co.join(",")})`);
  return clauses.join(",");
}

/**
 * Mínimo de dígitos para o termo ser tratado como busca de telefone. Abaixo
 * disso ("21", "9") o `ilike` casaria com praticamente toda a base e a busca
 * por nome com número no meio ("Loja 21") viraria ruído.
 */
const MIN_PHONE_SEARCH_DIGITS = 4;

/**
 * Extrai a sequência de dígitos de um termo de busca, ou `null` quando o termo
 * não parece um telefone. Só os dígitos entram na query — o que também os torna
 * seguros de interpolar no `or()` do PostgREST (nenhum caractere estrutural).
 */
export function extractSearchDigits(search: string): string | null {
  const digits = search.replace(/\D/g, "");
  return digits.length >= MIN_PHONE_SEARCH_DIGITS ? digits : null;
}

/**
 * Aplica os filtros da lista a um query builder do Supabase.
 *
 * NÃO adiciona `organization_id` nem o guard `is_shadow` — tenancy é
 * responsabilidade de quem chama (a lista via `applyLeadsFilters`, a exportação
 * via `.eq("organization_id", …)` própria). O builder é mutado por
 * encadeamento e retornado para permitir `query = applyLeadListFilters(query, …)`.
 */
/** Colunas que o produto considera "responsável" por um lead. */
const RESPONSIBLE_COLUMNS = [
  "pre_sale_responsible_id",
  "sale_responsible_id",
  "sdr_id",
  "closer_id",
] as const;

export function applyLeadListFilters<Q>(query: Q, filters: LeadListFilterValues): Q {
  // O tipo do postgrest builder é encadeável mas difícil de anotar
  // genericamente; tratamos como `any` internamente, preservando `Q` na saída.
  let q = query as any;

  // Vale também em Todos, contagem e exportação; antes da paginação.
  if (filters.usaCadastroErpCafeJurere) {
    q = q.eq("visivel_lista_cafe_jurere", true);
  }

  if (filters.filterAssignment === "unassigned") {
    for (const col of RESPONSIBLE_COLUMNS) q = q.is(col, null);
  }

  const owner = filters.filterResponsible;
  if (owner && owner !== "all") {
    if (owner === OWNER_NONE) {
      for (const col of OWNER_COLUMNS) q = q.is(col, null);
    } else if (UUID_RE.test(owner)) {
      q = q.or(
        filters.donosMultiplos
          ? buildAnyOwnerMatch(owner, filters.coOwnedLeadIds ?? [])
          : buildOwnerMatch(owner),
      );
    }
    // Valor fora do contrato (visão salva adulterada): ignorado — mesma escolha
    // de `parseInstantParam` na página. Não vira predicado cru.
  }

  const search = filters.searchQuery?.trim();
  if (search) {
    const pattern = `%${search}%`;
    const clauses = [
      `name.ilike.${pattern}`,
      `company.ilike.${pattern}`,
      `email.ilike.${pattern}`,
      `phone.ilike.${pattern}`,
      // 🔴 EXIGE a migration `20270921000010` APLICADA. A lista mostra o lead
      // como "1234 - João" e digitar o código tem que achá-lo; mas o PostgREST
      // devolve 400 para coluna inexistente, e um 400 aqui não degrada — apaga a
      // busca inteira. Aplicar a migration ANTES de mergear o frontend.
      `erp_code.ilike.${pattern}`,
    ];

    // Telefone é digitado com máscara ("(21) 99999-8888", "21 99999 8888") mas
    // gravado cru em `normalized_phone` ("5521999998888"). Comparar o texto
    // digitado contra a coluna normalizada nunca casaria, então extraímos os
    // dígitos e casamos por substring — o que também torna a busca parcial
    // (só o final do número, sem DDD) funcionar.
    const digits = extractSearchDigits(search);
    if (digits) {
      clauses.push(`normalized_phone.ilike.%${digits}%`);
    }

    // Só uuid entra: os ids vêm do banco, mas o `or()` do PostgREST é texto e
    // um valor fora do formato quebraria a busca inteira (400).
    const secundarios = (filters.secondaryPhoneLeadIds ?? []).filter((id) => UUID_RE.test(id));
    if (secundarios.length > 0) {
      clauses.push(`id.in.(${secundarios.join(",")})`);
    }

    q = q.or(clauses.join(","));
  }

  if (filters.filterOrigin && filters.filterOrigin !== "all") {
    q = q.eq("origin", filters.filterOrigin);
  }

  if (filters.filterUf) {
    q = q.eq("uf", filters.filterUf);
  }

  // Só toca na coluna quando há recorte: org/tela sem o filtro nunca a
  // referencia (front novo, banco velho continua funcionando).
  if (filters.filterAgenda === "com") q = q.eq("tem_agenda", true);
  if (filters.filterAgenda === "sem") q = q.eq("tem_agenda", false);

  // ── Aba de filtros da Ficha do Parceiro ───────────────────────────────────
  // Cada bloco só toca na coluna computada quando há recorte.
  const situacoes = (filters.filterSituacao ?? []).filter((x) => SITUACOES_VALIDAS.has(x));
  if (situacoes.length > 0) q = q.in("lead_erp_situacao", situacoes);

  const cidades = (filters.filterCidades ?? [])
    .map(cidadeSegura)
    .filter((x): x is string => x !== null);
  if (cidades.length > 0) q = q.in("lead_erp_cidade", cidades);

  // `ov` (overlap): o lead entra se tiver QUALQUER uma das etiquetas. Só uuid.
  const tags = (filters.filterTagIds ?? []).filter((id) => UUID_RE.test(id));
  if (tags.length > 0) q = q.overlaps("lead_tag_ids", tags);

  switch (filters.filterNegocios) {
    case "aberto": q = q.gt("lead_negocios_abertos", 0); break;
    case "sem-aberto": q = q.eq("lead_negocios_abertos", 0); break;
    case "varios": q = q.gt("lead_negocios_total", 1); break;
    case "nenhum": q = q.eq("lead_negocios_total", 0); break;
    default: break;
  }

  // Telefone: coluna de verdade, sem migration. Vazio ("") conta como sem.
  if (filters.filterTelefone === "com") q = q.not("phone", "is", null).neq("phone", "");
  if (filters.filterTelefone === "sem") q = q.or("phone.is.null,phone.eq.");

  // Janela de criação (deep-link do card "Leads" do Comando). Os limites chegam
  // como instantes ISO absolutos já cortados na fronteira de dia do fuso da org
  // (`computePeriodRange`/`zoned-day`), então aqui é comparação direta de
  // timestamptz — mesma semântica do `get_dashboard_metrics` (`>=` / `<=`), o que
  // faz a lista bater com o número do card.
  if (filters.createdFrom) {
    q = q.gte("created_at", filters.createdFrom);
  }
  if (filters.createdTo) {
    q = q.lte("created_at", filters.createdTo);
  }

  // ── A DIVISÃO LEAD × CLIENTE — uma decisão, duas fontes ───────────────────
  //
  // O MESMO seletor da tela governa nos dois casos; o que muda é de onde vem a
  // verdade, e isso é por organização (decisão do CTO em 2026-09-04):
  //
  //   • org COM integração de ERP → `leads.classificacao` (a lei do ERP,
  //     migration 20270922000000). Aceita as quatro gavetas, inclusive
  //     `indefinido`, que só existe nesse mundo.
  //   • org SEM integração → relacao_negocios: ganho > só perdas > lead.
  // Campo calculado evita filtrar só os 50 leads carregados no browser.
  // ── LISTA FRIA — a seção separada ─────────────────────────────────────────
  // Só com a flag: a coluna `lista_fria_busca_id` nasce na migration que liga a
  // flag, então org sem flag nunca a referencia (front novo, banco velho).
  if (filters.usaListaFria) {
    q = filters.filterClassificacao === ABA_LISTA_FRIA
      ? q.not("lista_fria_busca_id", "is", null)
      : q.is("lista_fria_busca_id", null);
  }

  if (filters.filterClassificacao && filters.filterClassificacao !== "all" && filters.filterClassificacao !== ABA_LISTA_FRIA) {
    if (filters.usaCadastroErpCafeJurere) {
      if (["lead", "cliente", "perdido"].includes(filters.filterClassificacao)) {
        q = q.eq("classificacao_cafe_jurere", filters.filterClassificacao);
      }
    } else if (filters.usaLeiDoErp) {
      q = q.eq("classificacao", filters.filterClassificacao);
    } else if (["lead", "cliente", "perdido"].includes(filters.filterClassificacao)) {
      // Campo calculado no banco: ganho prevalece; só perdas e nenhum aberto
      // = Perdido. A mesma regra serve à página, contagem e exportação.
      q = q.eq("relacao_negocios", filters.filterClassificacao);
    }
    // `indefinido` numa org sem ERP não recorta nada: a gaveta não existe
    // nesse mundo, e devolver lista vazia seria afirmar que não há ninguém.
    // A tela nem oferece a opção — isto aqui é a rede embaixo dela.
  }

  if (filters.filterQualification && filters.filterQualification !== "all") {
    // Sentinel "none" = leads sem tier (qualification_tier IS NULL). Distinto do
    // tier real "desqualificado".
    if (filters.filterQualification === "none") {
      q = q.is("qualification_tier", null);
    } else {
      q = q.eq("qualification_tier", filters.filterQualification);
    }
  }

  return q as Q;
}
