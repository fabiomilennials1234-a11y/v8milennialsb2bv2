/**
 * Painel de filtros da Ficha do Parceiro — regras puras, sem React.
 *
 * O painel é um RASCUNHO: o usuário mexe em vários filtros e aplica de uma vez
 * (um refetch, não um por clique). Este módulo define o formato do rascunho, o
 * que conta como "filtro ligado" e os chips removíveis que ficam na tela depois
 * de aplicar. A semântica de cada filtro no banco vive em `lead-list-filters`.
 */
import { LEAD_LIST_ORIGIN_LABELS } from "./lead-list-origins";
import type { FiltrosFicha, NegociosFiltro } from "./lead-list-filters";

export type AgendaFiltro = "all" | "com" | "sem";
export type TelefoneFiltro = "all" | "com" | "sem";

export interface PainelFiltros {
  /** `"all"` ou a chave de origem. */
  origem: string;
  /** `"all"`, `"none"` ou um tier. */
  qualificacao: string;
  /** `"all"`, `"none"` ou id de `team_member`. */
  dono: string;
  agenda: AgendaFiltro;
  /** Sigla da UF ou `""`. */
  uf: string;
  situacoes: string[];
  cidades: string[];
  tagIds: string[];
  negocios: NegociosFiltro;
  telefone: TelefoneFiltro;
}

export const PAINEL_VAZIO: PainelFiltros = {
  origem: "all",
  qualificacao: "all",
  dono: "all",
  agenda: "all",
  uf: "",
  situacoes: [],
  cidades: [],
  tagIds: [],
  negocios: "all",
  telefone: "all",
};

/** Situação no ERP, na língua da tela. `"-"` é "não informada" (ver a migration). */
export const SITUACAO_OPCOES: ReadonlyArray<{ value: string; label: string }> = [
  { value: "0", label: "Ativo" },
  { value: "1", label: "Inativo" },
  { value: "2", label: "Bloqueado" },
  { value: "3", label: "Inconsistente" },
  { value: "-", label: "Não informada" },
];

export const NEGOCIOS_OPCOES: ReadonlyArray<{ value: NegociosFiltro; label: string; ajuda: string }> = [
  { value: "all", label: "Todos", ajuda: "Sem recorte por negócios." },
  { value: "aberto", label: "Com negócio aberto", ajuda: "Tem ao menos um card em andamento num funil." },
  { value: "sem-aberto", label: "Sem negócio aberto", ajuda: "Nenhum card em andamento (pode ter ganho, perdido ou nenhum)." },
  { value: "varios", label: "Mais de um negócio", ajuda: "Dois ou mais cards em funis, abertos ou não." },
  { value: "nenhum", label: "Nunca teve negócio", ajuda: "Nenhum card em nenhum funil." },
];

export const UFS = [
  "AC", "AL", "AP", "AM", "BA", "CE", "DF", "ES", "GO", "MA", "MT", "MS", "MG", "PA",
  "PB", "PR", "PE", "PI", "RJ", "RN", "RS", "RO", "RR", "SC", "SP", "SE", "TO",
] as const;

/**
 * Rascunho → filtros da query. Valor vazio some (`undefined`): a chave não entra
 * no `queryKey` nem na query, e org/tela sem a aba continua idêntica a hoje.
 */
export function fichaDoPainel(p: PainelFiltros): FiltrosFicha | undefined {
  const f: FiltrosFicha = {};
  if (p.situacoes.length) f.filterSituacao = p.situacoes;
  if (p.cidades.length) f.filterCidades = p.cidades;
  if (p.tagIds.length) f.filterTagIds = p.tagIds;
  if (p.negocios !== "all") f.filterNegocios = p.negocios;
  if (p.telefone !== "all") f.filterTelefone = p.telefone;
  return Object.keys(f).length ? f : undefined;
}

/** Filtros persistidos → rascunho. Tolera estado antigo/adulterado (localStorage, visão salva). */
export function painelDe(
  base: { origem: string; qualificacao: string; dono: string; agenda: AgendaFiltro; uf: string },
  ficha: FiltrosFicha | undefined,
): PainelFiltros {
  const lista = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  const negocios = NEGOCIOS_OPCOES.some((o) => o.value === ficha?.filterNegocios) ? ficha!.filterNegocios! : "all";
  const telefone = ficha?.filterTelefone === "com" || ficha?.filterTelefone === "sem" ? ficha.filterTelefone : "all";
  return {
    ...base,
    situacoes: lista(ficha?.filterSituacao),
    cidades: lista(ficha?.filterCidades),
    tagIds: lista(ficha?.filterTagIds),
    negocios,
    telefone,
  };
}

/** Quantos filtros estão ligados — o número do botão "Filtros". */
export function contarFiltrosAtivos(p: PainelFiltros, opts: { donoForcado?: boolean } = {}): number {
  let n = 0;
  if (p.origem !== "all") n++;
  if (p.qualificacao !== "all") n++;
  if (p.dono !== "all" && !opts.donoForcado) n++;
  if (p.agenda !== "all") n++;
  if (p.uf) n++;
  if (p.situacoes.length) n++;
  if (p.cidades.length) n++;
  if (p.tagIds.length) n++;
  if (p.negocios !== "all") n++;
  if (p.telefone !== "all") n++;
  return n;
}

export interface ChipFiltro {
  id: string;
  label: string;
  /** O rascunho sem este filtro. */
  remover: (p: PainelFiltros) => PainelFiltros;
}

export interface ContextoChips {
  tagNomes: Record<string, string>;
  membroNomes: Record<string, string>;
  qualificacaoLabel: (tier: string) => string;
  donoForcado?: boolean;
}

const resumir = (itens: string[]): string =>
  itens.length <= 2 ? itens.join(", ") : `${itens.slice(0, 2).join(", ")} +${itens.length - 2}`;

/** Chips removíveis dos filtros ligados, na ordem da tela. */
export function chipsDoPainel(p: PainelFiltros, ctx: ContextoChips): ChipFiltro[] {
  const chips: ChipFiltro[] = [];
  if (p.origem !== "all") {
    chips.push({ id: "origem", label: `Origem: ${LEAD_LIST_ORIGIN_LABELS[p.origem] ?? p.origem}`, remover: (x) => ({ ...x, origem: "all" }) });
  }
  if (p.qualificacao !== "all") {
    chips.push({
      id: "qualificacao",
      label: p.qualificacao === "none" ? "Sem qualificação" : `Qualificação: ${ctx.qualificacaoLabel(p.qualificacao)}`,
      remover: (x) => ({ ...x, qualificacao: "all" }),
    });
  }
  if (p.dono !== "all" && !ctx.donoForcado) {
    chips.push({
      id: "dono",
      label: p.dono === "none" ? "Sem dono" : `Dono: ${ctx.membroNomes[p.dono] ?? "—"}`,
      remover: (x) => ({ ...x, dono: "all" }),
    });
  }
  if (p.agenda !== "all") {
    chips.push({ id: "agenda", label: p.agenda === "com" ? "Agendados" : "Não agendados", remover: (x) => ({ ...x, agenda: "all" }) });
  }
  if (p.situacoes.length) {
    const nomes = p.situacoes.map((v) => SITUACAO_OPCOES.find((o) => o.value === v)?.label ?? v);
    chips.push({ id: "situacao", label: `Situação: ${resumir(nomes)}`, remover: (x) => ({ ...x, situacoes: [] }) });
  }
  if (p.cidades.length) {
    chips.push({ id: "cidade", label: `Cidade: ${resumir(p.cidades)}`, remover: (x) => ({ ...x, cidades: [] }) });
  }
  if (p.uf) {
    chips.push({ id: "uf", label: `UF: ${p.uf}`, remover: (x) => ({ ...x, uf: "" }) });
  }
  if (p.tagIds.length) {
    const nomes = p.tagIds.map((id) => ctx.tagNomes[id] ?? "…");
    chips.push({ id: "tags", label: `Etiquetas: ${resumir(nomes)}`, remover: (x) => ({ ...x, tagIds: [] }) });
  }
  if (p.negocios !== "all") {
    chips.push({
      id: "negocios",
      label: NEGOCIOS_OPCOES.find((o) => o.value === p.negocios)?.label ?? "Negócios",
      remover: (x) => ({ ...x, negocios: "all" }),
    });
  }
  if (p.telefone !== "all") {
    chips.push({ id: "telefone", label: p.telefone === "com" ? "Com telefone" : "Sem telefone", remover: (x) => ({ ...x, telefone: "all" }) });
  }
  return chips;
}
