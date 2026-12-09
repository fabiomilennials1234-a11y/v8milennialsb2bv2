import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
  Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle,
} from "@/components/ui/sheet";
import { FilterChip } from "@/shared/components/FilterChip";
import { cn } from "@/lib/utils";
import { useCidadesErp } from "../../hooks/useCidadesErp";
import { LEAD_LIST_ORIGIN_LABELS } from "../../lib/lead-list-origins";
import {
  NEGOCIOS_OPCOES, PAINEL_VAZIO, SITUACAO_OPCOES, UFS, contarFiltrosAtivos,
  type PainelFiltros,
} from "../../lib/leads-filtros-painel";
import { QUALIFICATION_TIER_CONFIG } from "../lead-detail/modal/qualification-config";
import { QUALIFICATION_TIERS } from "../lead-detail/modal/types";

/** Quantas cidades a lista mostra de uma vez; o resto aparece ao digitar. */
const CIDADES_VISIVEIS = 60;

export interface LeadsFiltersSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** O que está aplicado agora; o painel abre com isso como rascunho. */
  valor: PainelFiltros;
  onAplicar: (painel: PainelFiltros) => void;
  membros: Array<{ id: string; name: string }>;
  tags: Array<{ id: string; name: string; color: string | null }>;
  /** Org com ERP: só ela tem situação e cidade para filtrar. */
  mostrarErp: boolean;
  /** Visão "Meus" já decidiu o dono: o filtro some para não mentir. */
  donoForcado: boolean;
}

function Secao({ titulo, ajuda, children }: { titulo: string; ajuda?: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2.5 border-b border-border/60 py-4 first:pt-0 last:border-b-0">
      <div className="flex flex-col gap-0.5">
        <h3 className="text-[13px] font-semibold tracking-[-0.01em] text-foreground">{titulo}</h3>
        {ajuda && <p className="text-[11px] leading-snug text-muted-foreground">{ajuda}</p>}
      </div>
      {children}
    </section>
  );
}

/** Escolha única: tocar de novo no valor ligado desliga. */
function Unica<T extends string>({
  valor, opcoes, onChange, neutro,
}: {
  valor: T;
  opcoes: ReadonlyArray<{ value: T; label: string }>;
  onChange: (v: T) => void;
  neutro: T;
}) {
  return (
    <div role="radiogroup" className="flex flex-wrap gap-1.5">
      {opcoes.map((o) => (
        <FilterChip
          key={o.value}
          role="radio"
          aria-checked={valor === o.value}
          active={valor === o.value}
          onClick={() => onChange(valor === o.value ? neutro : o.value)}
        >
          {o.label}
        </FilterChip>
      ))}
    </div>
  );
}

/** Escolha múltipla: o lead entra se casar com QUALQUER uma. */
function Multipla({
  valor, opcoes, onChange,
}: {
  valor: string[];
  opcoes: ReadonlyArray<{ value: string; label: string; swatch?: string | null }>;
  onChange: (v: string[]) => void;
}) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {opcoes.map((o) => {
        const ligado = valor.includes(o.value);
        return (
          <FilterChip
            key={o.value}
            aria-pressed={ligado}
            active={ligado}
            swatch={o.swatch}
            onClick={() => onChange(ligado ? valor.filter((v) => v !== o.value) : [...valor, o.value])}
          >
            {o.label}
          </FilterChip>
        );
      })}
    </div>
  );
}

function SeletorCidades({
  valor, onChange, aberto,
}: { valor: string[]; onChange: (v: string[]) => void; aberto: boolean }) {
  const { data: cidades = [], isLoading, isError } = useCidadesErp(aberto);
  const [busca, setBusca] = useState("");

  const visiveis = useMemo(() => {
    const termo = busca.trim().toUpperCase();
    const base = termo ? cidades.filter((c) => c.cidade.includes(termo)) : cidades;
    return base.slice(0, CIDADES_VISIVEIS);
  }, [cidades, busca]);

  const alternar = (c: string) =>
    onChange(valor.includes(c) ? valor.filter((v) => v !== c) : [...valor, c]);

  return (
    <div className="flex flex-col gap-2">
      {valor.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {valor.map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => alternar(c)}
              aria-label={`Remover cidade ${c}`}
              className="inline-flex items-center gap-1 rounded-md bg-muted px-2 py-1 text-[11px] font-medium text-foreground hover:bg-muted/70"
            >
              {c}
              <X className="size-3 text-muted-foreground" aria-hidden />
            </button>
          ))}
        </div>
      )}
      <div className="relative">
        <Search aria-hidden className="absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={busca}
          onChange={(e) => setBusca(e.target.value)}
          placeholder="Buscar cidade…"
          aria-label="Buscar cidade"
          className="h-9 pl-9 text-sm"
        />
      </div>
      <div className="max-h-48 overflow-y-auto rounded-lg border border-border/60 scrollbar-rail">
        {isLoading ? (
          <p className="px-3 py-4 text-center text-xs text-muted-foreground">Carregando cidades…</p>
        ) : isError ? (
          <p className="px-3 py-4 text-center text-xs text-destructive">Não foi possível carregar as cidades.</p>
        ) : visiveis.length === 0 ? (
          <p className="px-3 py-4 text-center text-xs text-muted-foreground">Nenhuma cidade encontrada.</p>
        ) : (
          visiveis.map((c) => (
            <label
              key={c.cidade}
              className="flex cursor-pointer items-center gap-2.5 px-3 py-1.5 text-[13px] hover:bg-muted/60"
            >
              <Checkbox checked={valor.includes(c.cidade)} onCheckedChange={() => alternar(c.cidade)} />
              <span className="min-w-0 flex-1 truncate">{c.cidade}</span>
              <span className="tabular-nums text-[11px] text-muted-foreground">{c.total.toLocaleString("pt-BR")}</span>
            </label>
          ))
        )}
      </div>
      {!busca && cidades.length > CIDADES_VISIVEIS && (
        <p className="text-[11px] text-muted-foreground">
          Mostrando {CIDADES_VISIVEIS} de {cidades.length.toLocaleString("pt-BR")} cidades — digite para achar as demais.
        </p>
      )}
    </div>
  );
}

/**
 * Painel de filtros da Ficha do Parceiro.
 *
 * Trabalha num RASCUNHO e só aplica no botão: filtrar por cinco coisas é uma
 * ida ao banco, não cinco. Fechar sem aplicar descarta. O que está aplicado
 * continua visível na tela como chips removíveis (ver `chipsDoPainel`).
 */
export function LeadsFiltersSheet({
  open, onOpenChange, valor, onAplicar, membros, tags, mostrarErp, donoForcado,
}: LeadsFiltersSheetProps) {
  const [rascunho, setRascunho] = useState<PainelFiltros>(valor);

  // Cada abertura parte do que está aplicado — rascunho abandonado não volta.
  useEffect(() => {
    if (open) setRascunho(valor);
  }, [open, valor]);

  const set = <K extends keyof PainelFiltros>(k: K, v: PainelFiltros[K]) => setRascunho((r) => ({ ...r, [k]: v }));
  const ativos = contarFiltrosAtivos(rascunho, { donoForcado });

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="flex flex-col gap-0 overflow-hidden p-0 sm:max-w-md"
        aria-describedby="leads-filtros-desc"
      >
        <SheetHeader className="space-y-1 border-b border-border/60 px-5 py-4 text-left">
          <SheetTitle className="text-base tracking-[-0.015em]">Filtros</SheetTitle>
          <SheetDescription id="leads-filtros-desc" className="text-xs">
            Combine à vontade: o cliente precisa casar com todos os grupos. Dentro de um grupo,
            basta casar com qualquer opção.
          </SheetDescription>
        </SheetHeader>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 scrollbar-rail">
          <Secao titulo="Agenda" ajuda="Reunião aberta, próximo contato ou mensagem por sair.">
            <Unica
              valor={rascunho.agenda}
              neutro="all"
              onChange={(v) => set("agenda", v)}
              opcoes={[{ value: "com", label: "Agendados" }, { value: "sem", label: "Não agendados" }]}
            />
          </Secao>

          <Secao titulo="Negócios" ajuda="Conta os cards do cliente nos funis ativos.">
            <Unica
              valor={rascunho.negocios}
              neutro="all"
              onChange={(v) => set("negocios", v)}
              opcoes={NEGOCIOS_OPCOES.filter((o) => o.value !== "all")}
            />
          </Secao>

          {mostrarErp && (
            <Secao titulo="Situação no ERP">
              <Multipla valor={rascunho.situacoes} opcoes={SITUACAO_OPCOES} onChange={(v) => set("situacoes", v)} />
            </Secao>
          )}

          {mostrarErp && (
            <Secao titulo="Cidade" ajuda="Cidade do cadastro no ERP.">
              <SeletorCidades valor={rascunho.cidades} onChange={(v) => set("cidades", v)} aberto={open} />
            </Secao>
          )}

          <Secao titulo="Estado (UF)">
            <div className="flex flex-wrap gap-1">
              {UFS.map((uf) => (
                <button
                  key={uf}
                  type="button"
                  aria-pressed={rascunho.uf === uf}
                  onClick={() => set("uf", rascunho.uf === uf ? "" : uf)}
                  className={cn(
                    "h-7 min-w-9 rounded-md border px-2 text-[11px] font-semibold transition-colors",
                    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    rascunho.uf === uf
                      ? "border-tinta bg-tinta text-tinta-foreground dark:border-foreground dark:bg-foreground dark:text-background"
                      : "border-input bg-card text-foreground/80 hover:border-foreground/20",
                  )}
                >
                  {uf}
                </button>
              ))}
            </div>
          </Secao>

          {tags.length > 0 && (
            <Secao titulo="Etiquetas" ajuda="O cliente entra se tiver qualquer uma das marcadas.">
              <Multipla
                valor={rascunho.tagIds}
                onChange={(v) => set("tagIds", v)}
                opcoes={tags.map((t) => ({ value: t.id, label: t.name, swatch: t.color }))}
              />
            </Secao>
          )}

          <Secao titulo="Qualificação">
            <div className="flex flex-wrap gap-1.5">
              {QUALIFICATION_TIERS.map((tier) => {
                const cfg = QUALIFICATION_TIER_CONFIG[tier];
                return (
                  <FilterChip
                    key={tier}
                    aria-pressed={rascunho.qualificacao === tier}
                    active={rascunho.qualificacao === tier}
                    icon={cfg.icon}
                    onClick={() => set("qualificacao", rascunho.qualificacao === tier ? "all" : tier)}
                  >
                    {cfg.label}
                  </FilterChip>
                );
              })}
              <FilterChip
                aria-pressed={rascunho.qualificacao === "none"}
                active={rascunho.qualificacao === "none"}
                onClick={() => set("qualificacao", rascunho.qualificacao === "none" ? "all" : "none")}
              >
                Sem qualificação
              </FilterChip>
            </div>
          </Secao>

          <Secao titulo="Origem">
            <Unica
              valor={rascunho.origem}
              neutro="all"
              onChange={(v) => set("origem", v)}
              opcoes={Object.entries(LEAD_LIST_ORIGIN_LABELS).map(([value, label]) => ({ value, label }))}
            />
          </Secao>

          {!donoForcado && (
            <Secao titulo="Dono da conta">
              <Unica
                valor={rascunho.dono}
                neutro="all"
                onChange={(v) => set("dono", v)}
                opcoes={[{ value: "none", label: "Sem dono" }, ...membros.map((m) => ({ value: m.id, label: m.name }))]}
              />
            </Secao>
          )}

          <Secao titulo="Telefone">
            <Unica
              valor={rascunho.telefone}
              neutro="all"
              onChange={(v) => set("telefone", v)}
              opcoes={[{ value: "com", label: "Com telefone" }, { value: "sem", label: "Sem telefone" }]}
            />
          </Secao>
        </div>

        <div className="flex items-center justify-between gap-3 border-t border-border/60 bg-background px-5 py-3">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={ativos === 0}
            onClick={() => setRascunho({ ...PAINEL_VAZIO, dono: donoForcado ? rascunho.dono : "all" })}
          >
            Limpar tudo
          </Button>
          <Button
            type="button"
            onClick={() => {
              onAplicar(rascunho);
              onOpenChange(false);
            }}
          >
            Aplicar{ativos > 0 ? ` (${ativos})` : ""}
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}
