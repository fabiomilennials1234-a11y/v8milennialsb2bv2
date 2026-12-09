/**
 * De onde a consulta de leads parte: `leads`, ou `leads_ficha(...)`.
 *
 * Situação no ERP, cidade, etiquetas e negócios NÃO são colunas de `leads`: são
 * regras que cruzam outras tabelas. Como filtro por coluna calculada, cada uma
 * era uma função por lead e levava de 3 a 25 s sob RLS em 13 mil leads (migration
 * `20280213000000`). Como FONTE da consulta, `leads_ficha` é inlinada pelo
 * Postgres e o filtro vira junção — ~1,5 s.
 *
 * `supabase.rpc('leads_ficha', args).select(cols)` aceita os mesmos filtros,
 * ordenação, paginação e embeds de `from('leads')`, então o resto da consulta
 * (`applyLeadListFilters`, `order`, `range`) não muda. Só nasce na fonte nova
 * quando HÁ recorte: lista/tela sem esses filtros continua em `from('leads')`,
 * e não referencia a função (front novo, banco velho continua funcionando).
 */
import type { FiltrosFicha } from "./lead-list-filters";
import { cidadeSegura, SITUACOES_VALIDAS, NEGOCIOS_VALIDOS } from "./lead-list-filters";

/** Argumentos de `leads_ficha`; NULL = sem recorte. Só o que está ligado entra. */
export interface LeadsFichaArgs {
  p_situacoes?: string[];
  p_cidades?: string[];
  p_tag_ids?: string[];
  p_negocios?: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Filtros da aba → argumentos da RPC, ou `null` se nenhum precisa da função.
 * Valores vêm de visão salva/localStorage: validados aqui (situação e negócios
 * por lista fechada, cidade sem aspas/barras, etiquetas só UUID). Lista que
 * ficou vazia depois de validar é descartada: "sem filtro", não "lista vazia".
 */
export function fichaRpcArgs(f: FiltrosFicha | undefined): LeadsFichaArgs | null {
  if (!f) return null;
  const args: LeadsFichaArgs = {};

  const situacoes = (f.filterSituacao ?? []).filter((x) => SITUACOES_VALIDAS.has(x));
  if (situacoes.length > 0) args.p_situacoes = situacoes;

  const cidades = (f.filterCidades ?? []).map(cidadeSegura).filter((x): x is string => x !== null);
  if (cidades.length > 0) args.p_cidades = cidades;

  const tags = (f.filterTagIds ?? []).filter((id) => UUID_RE.test(id));
  if (tags.length > 0) args.p_tag_ids = tags;

  if (f.filterNegocios && NEGOCIOS_VALIDOS.has(f.filterNegocios) && f.filterNegocios !== "all") {
    args.p_negocios = f.filterNegocios;
  }

  return Object.keys(args).length > 0 ? args : null;
}

/** O cliente supabase tipado do app. Só o TIPO entra aqui; a lib continua sem rede. */
type Cliente = typeof import("@/integrations/supabase/client").supabase;

/**
 * O que `from("leads").select(cols)` devolve — INCLUSIVE o tipo das linhas, que o
 * supabase-js deriva do texto literal de `cols` (`comEmbedDosDonos` devolve o
 * literal exato por isso). A fonte devolve ESTE tipo, genérico no `select`: um
 * `any` ou um `string` solto aqui apagava o tipo de `data` e estourava os
 * `.map((lead) => ...)` a jusante.
 *
 * `moldeDoSelect` só existe para o `typeof ...<S>` abaixo extrair o tipo; nunca roda.
 */
function moldeDoSelect<S extends string>(c: Cliente, cols: S) {
  return c.from("leads").select(cols);
}
export type FonteDeLeads<S extends string> = ReturnType<typeof moldeDoSelect<S>>;

/**
 * O pedaço do cliente que a fonte usa. O cliente tipado não conhece `leads_ficha`
 * (types gerados), então o cast fica aqui, num lugar só, e não em cada consulta.
 */
interface ClienteLeads {
  from: (tabela: "leads") => { select: (cols: string) => unknown };
  rpc: (fn: "leads_ficha", args: LeadsFichaArgs) => { select: (cols: string) => unknown };
}

/**
 * Cria a consulta de leads com as colunas `select`, partindo de `leads_ficha`
 * quando há filtro da aba que a exige. Aceita os mesmos filtros, ordenação,
 * paginação e embeds depois; o resto da consulta não muda.
 */
export function fonteDeLeads<S extends string>(cliente: Cliente, select: S, ficha: FiltrosFicha | undefined): FonteDeLeads<S> {
  const sb = cliente as unknown as ClienteLeads;
  const args = fichaRpcArgs(ficha);
  return (args ? sb.rpc("leads_ficha", args).select(select) : sb.from("leads").select(select)) as FonteDeLeads<S>;
}
