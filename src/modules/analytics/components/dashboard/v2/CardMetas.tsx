import { Target } from "lucide-react";
import { useIndividualGoals } from "@/modules/engagement";
import { useFeaturePermission, useOrganization } from "@/modules/identity";
import { useComandoScope } from "@/modules/analytics/hooks/useComandoScope";
import { mesDeReferencia } from "@/modules/analytics/lib/metrics-studio-mes-referencia";
import { formatBRL } from "@/lib/format";
import { cn } from "@/lib/utils";
import { ComandoCard } from "./ComandoCard";

interface MetaDoVendedor {
  titulo: string;
  current: number;
  goal: number;
  percentage: number;
  formatar: (valor: number) => string;
}

interface VendedorComMetas {
  id: string;
  nome: string;
  metas: MetaDoVendedor[];
}

export function CardMetas() {
  const { timezone } = useOrganization();
  const { month, year } = mesDeReferencia(new Date(), timezone ?? undefined);
  const { data, isLoading, isError, refetch } = useIndividualGoals(month, year);
  const { allowed } = useFeaturePermission("performance.view");
  const { escopo, meuTeamMemberId, isReady } = useComandoScope();
  const podeVerEquipe = escopo === "tudo";
  const grupos = [
    { titulo: "Vendas", metas: data?.salesGoals ?? [], formatar: formatBRL },
    { titulo: "Reuniões", metas: data?.meetingsGoals ?? [], formatar: (valor: number) => valor.toLocaleString("pt-BR") },
  ];
  const porVendedor = new Map<string, VendedorComMetas>();
  for (const { titulo, metas, formatar } of grupos) {
    for (const { id, name, current, goal, percentage } of metas) {
      if (goal <= 0 || (!podeVerEquipe && id !== meuTeamMemberId)) continue;
      const vendedor: VendedorComMetas = porVendedor.get(id) ?? { id, nome: name, metas: [] };
      vendedor.metas.push({ titulo, current, goal, percentage, formatar });
      porVendedor.set(id, vendedor);
    }
  }
  const vendedores = [...porVendedor.values()].sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));

  return (
    <ComandoCard
      icon={Target}
      title={podeVerEquipe ? "Metas por vendedor" : "Minhas metas"}
      action={allowed ? { label: "Gerir metas", to: "/performance" } : undefined}
      isLoading={!isReady || isLoading}
      isError={isError}
      onRetry={() => void refetch()}
      isEmpty={vendedores.length === 0}
      emptyTitle={podeVerEquipe ? "Nenhuma meta individual neste mês" : "Você ainda não tem metas neste mês"}
    >
      <ul className="grid gap-3 px-5 pb-5 md:grid-cols-[repeat(auto-fit,minmax(240px,1fr))]">
        {vendedores.map(({ id, nome, metas }) => (
          <li key={id} className="min-w-0 rounded-lg border border-border/60 p-3">
            <h4 className="break-words text-[13px] font-semibold">{nome}</h4>
            <div className="mt-2 space-y-3">
              {metas.map(({ titulo, current, goal, percentage, formatar }) => {
                const progresso = Math.min(100, Math.max(0, percentage));
                return (
                  <div key={titulo}>
                    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                      <span className="text-xs font-medium">{titulo}</span>
                      <span className="text-xs tabular-nums text-muted-foreground">
                        {formatar(current)} de {formatar(goal)}
                      </span>
                    </div>
                    <div className="mt-1 flex items-center gap-2">
                      <div
                        className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted"
                        role="progressbar"
                        aria-label={`${titulo} de ${nome}`}
                        aria-valuenow={progresso}
                        aria-valuetext={`${percentage}% da meta`}
                      >
                        <div className="h-full rounded-full bg-primary" style={{ width: `${progresso}%` }} />
                      </div>
                      <span className={cn("text-xs font-bold tabular-nums", percentage >= 100 && "text-success-strong")}>
                        {percentage}%
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </li>
        ))}
      </ul>
    </ComandoCard>
  );
}
