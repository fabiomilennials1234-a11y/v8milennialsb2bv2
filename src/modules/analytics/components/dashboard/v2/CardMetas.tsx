import { Target } from "lucide-react";
import { useIndividualGoals } from "@/modules/engagement";
import { useFeaturePermission, useOrganization } from "@/modules/identity";
import { useComandoScope } from "@/modules/analytics/hooks/useComandoScope";
import { mesDeReferencia } from "@/modules/analytics/lib/metrics-studio-mes-referencia";
import { formatBRL } from "@/lib/format";
import { cn } from "@/lib/utils";
import { ComandoCard } from "./ComandoCard";

export function CardMetas() {
  const { timezone } = useOrganization();
  const { month, year } = mesDeReferencia(new Date(), timezone ?? undefined);
  const { data, isLoading, isError, refetch } = useIndividualGoals(month, year);
  const { allowed, isLoading: permissaoCarregando } = useFeaturePermission("performance.view");
  const { escopo, meuTeamMemberId, isReady } = useComandoScope();
  const podeVerEquipe = allowed && escopo === "tudo";
  const grupos = [
    { titulo: "Vendas", metas: data?.salesGoals ?? [], formatar: formatBRL },
    { titulo: "Reuniões", metas: data?.meetingsGoals ?? [], formatar: (valor: number) => valor.toLocaleString("pt-BR") },
  ].map((grupo) => ({
    ...grupo,
    metas: grupo.metas
      .filter((meta) => meta.goal > 0 && (podeVerEquipe || meta.id === meuTeamMemberId))
      .sort((a, b) => b.percentage - a.percentage || a.name.localeCompare(b.name, "pt-BR")),
  })).filter((grupo) => grupo.metas.length > 0);

  return (
    <ComandoCard
      icon={Target}
      title={podeVerEquipe ? "Metas individuais" : "Minhas metas"}
      action={allowed ? { label: "Gerir metas", to: "/performance" } : undefined}
      isLoading={!isReady || permissaoCarregando || isLoading}
      isError={isError}
      onRetry={() => void refetch()}
      isEmpty={grupos.length === 0}
      emptyTitle={podeVerEquipe ? "Nenhuma meta individual neste mês" : "Você ainda não tem metas neste mês"}
    >
      <div className="grid gap-x-8 gap-y-5 px-5 pb-5 md:grid-cols-[repeat(auto-fit,minmax(240px,1fr))]">
        {grupos.map(({ titulo, metas, formatar }) => (
          <div key={titulo} className="min-w-0">
            <h4 className="cmd-lbl">{titulo}</h4>
            <ul className="mt-1 divide-y divide-border/60">
              {metas.map(({ id, name, current, goal, percentage }) => {
                const progresso = Math.min(100, Math.max(0, percentage));
                return (
                  <li key={id} className="py-2.5">
                    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                      <span className="min-w-0 break-words text-[13px] font-semibold">{name}</span>
                      <span className="text-xs tabular-nums text-muted-foreground">
                        {formatar(current)} de {formatar(goal)}
                      </span>
                    </div>
                    <div className="mt-1 flex items-center gap-2">
                      <div
                        className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted"
                        role="progressbar"
                        aria-label={`${titulo} de ${name}`}
                        aria-valuenow={progresso}
                        aria-valuetext={`${percentage}% da meta`}
                      >
                        <div className="h-full rounded-full bg-primary" style={{ width: `${progresso}%` }} />
                      </div>
                      <span className={cn("text-xs font-bold tabular-nums", percentage >= 100 && "text-success-strong")}>
                        {percentage}%
                      </span>
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
    </ComandoCard>
  );
}
