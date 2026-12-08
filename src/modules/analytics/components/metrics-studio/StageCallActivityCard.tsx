import { useState } from "react";
import { Button } from "@/components/ui/button";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { isPipelineVisible, sortPipelinesForNavigation, usePipelines, useStagesDoFunil } from "@/modules/pipelines";
import { useOrganization, useTeamMembers } from "@/modules/identity";
import { stageCallDay, useStageCallActivity, useStageCallCompletions } from "@/modules/analytics/hooks/useStageCallActivity";
import { useStageCallEntries } from "@/modules/analytics/hooks/useStageCallEntries";
import type { FixedCardContext } from "@/modules/analytics/lib/metrics-studio-fixed-card-contract";

export function StageCallActivityCard({ range, stageSelection, onStageSelection }: FixedCardContext) {
  return <StageCallCard range={range} stageSelection={stageSelection} onStageSelection={onStageSelection} />;
}

export function StageCallCompletionsCard({ range, stageSelection, onStageSelection }: FixedCardContext) {
  return <StageCallCard range={range} stageSelection={stageSelection} onStageSelection={onStageSelection} byCompletion />;
}

function StageCallCard({
  range, stageSelection, onStageSelection, byCompletion = false,
}: Pick<FixedCardContext, "range" | "stageSelection" | "onStageSelection"> & { byCompletion?: boolean }) {
  const { timezone } = useOrganization();
  const pipelines = usePipelines();
  const options = sortPipelinesForNavigation(pipelines.data ?? [])
    .filter((pipeline) => pipeline.is_active && isPipelineVisible(pipeline));
  const pipeline = options.find((option) => option.id === stageSelection?.pipelineId);
  const stages = useStagesDoFunil(pipeline?.id);
  const stage = stages.data?.find((option) => option.id === stageSelection?.stageId);
  const manual = useStageCallActivity(byCompletion ? undefined : pipeline?.id, stage?.id, range);
  const completions = useStageCallCompletions(byCompletion ? pipeline?.id : undefined, stage?.stage_key, range);
  const activity = byCompletion ? completions : manual;
  const members = useTeamMembers();
  const roster = members.data ?? [];
  const names = new Map(roster.map((member) => [member.user_id, member.name]));
  const target = byCompletion ? stageSelection?.dailyTarget : undefined;
  const counts = [...(activity.data ?? [])];
  if (byCompletion && range.daysTotal === 1 && range.dayOfPeriod > 0) {
    const day = stageCallDay(range.start, timezone ?? "UTC");
    const actors = new Set(counts.map((row) => row.actor));
    for (const member of roster) {
      if (member.is_active && member.metric_type === "sales" && member.user_id && !actors.has(member.user_id)) {
        counts.push({ day, actor: member.user_id, count: 0 });
      }
    }
  }
  const rows = counts
    .map((row) => ({ ...row, name: names.get(row.actor) ?? "Vendedor sem nome" }))
    .sort((a, b) => b.day.localeCompare(a.day) || b.count - a.count || a.name.localeCompare(b.name, "pt-BR"));
  const failed = [pipelines, stages, activity, members].find((query) => query.isError);

  return (
    <div className="space-y-3 pb-2">
      {onStageSelection ? (
        <div className="flex flex-wrap gap-2">
          <Select value={pipeline?.id ?? ""} onValueChange={(pipelineId) => onStageSelection({ pipelineId, dailyTarget: target })}>
            <SelectTrigger aria-label="Funil" className="h-8 min-w-36 flex-1 text-xs">
              <SelectValue placeholder="Escolha o funil" />
            </SelectTrigger>
            <SelectContent>
              {options.map((option) => <SelectItem key={option.id} value={option.id}>{option.name}</SelectItem>)}
            </SelectContent>
          </Select>
          <Select
            value={stage?.id ?? ""}
            onValueChange={(stageId) => pipeline && onStageSelection({ pipelineId: pipeline.id, stageId, dailyTarget: target })}
            disabled={!pipeline || stages.isLoading}
          >
            <SelectTrigger aria-label="Etapa de ligações" className="h-8 min-w-36 flex-1 text-xs">
              <SelectValue placeholder="Escolha a etapa" />
            </SelectTrigger>
            <SelectContent>
              {(stages.data ?? []).map((option) => <SelectItem key={option.id} value={option.id}>{option.name}</SelectItem>)}
            </SelectContent>
          </Select>
          {byCompletion && stageSelection && (
            <label className="flex items-center gap-2 text-xs">
              Meta diária
              <Input
                type="number"
                className="h-8 w-20"
                min={1}
                max={999}
                value={target ?? ""}
                onChange={(event) => {
                  const value = event.currentTarget.valueAsNumber;
                  if (event.currentTarget.value === "" || (Number.isInteger(value) && value >= 1 && value <= 999)) {
                    onStageSelection({ ...stageSelection, dailyTarget: Number.isNaN(value) ? undefined : value });
                  }
                }}
              />
            </label>
          )}
        </div>
      ) : stage && pipeline && (
        <p className="break-words text-sm font-semibold">{pipeline.name} · {stage.name}</p>
      )}
      {byCompletion && stage && (
        <p className="text-xs text-muted-foreground">
          Uma conclusão por card, vendedor e dia. {target ? `Meta de ${target} por vendedor.` : ""}
        </p>
      )}

      {failed ? (
        <div role="alert" className="space-y-2 text-sm">
          <p>Não foi possível carregar os dados de ligações.</p>
          <Button variant="outline" size="sm" onClick={() => void failed.refetch()}>Tentar de novo</Button>
        </div>
      ) : pipelines.isLoading || stages.isLoading || activity.isLoading || members.isLoading ? (
        <Skeleton className="h-20 w-full" />
      ) : !stage ? (
        <p className="text-sm text-muted-foreground">
          {stageSelection?.stageId
            ? "O funil ou a etapa configurada está indisponível."
            : "Escolha, na edição do painel, o funil e a etapa que quer acompanhar."}
        </p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nenhuma ligação registrada nesta etapa no período.</p>
      ) : (
        <table className="w-full text-left text-sm">
          <thead className="border-b text-xs text-muted-foreground">
            <tr>
              <th scope="col" className="py-2 pr-2">Dia</th>
              <th scope="col" className="py-2 pr-2">Vendedor</th>
              <th scope="col" className="py-2 text-right">Ligações</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/60">
            {rows.map(({ day, actor, name, count, entryIds }) => (
              <tr key={`${day}/${actor}`}>
                <td className="whitespace-nowrap py-2 pr-2 tabular-nums">{day.split("-").reverse().join("/")}</td>
                <td className="break-words py-2 pr-2">{name}</td>
                <td className="py-2 text-right font-semibold tabular-nums">
                  {entryIds?.length ? (
                    <NegociosDaContagem name={name} day={day} count={count} entryIds={entryIds}>
                      {count.toLocaleString("pt-BR")}{target ? ` / ${target}` : ""}
                    </NegociosDaContagem>
                  ) : (
                    <>{count.toLocaleString("pt-BR")}{target ? ` / ${target}` : ""}</>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

/**
 * O número da linha, com os negócios que o formam num hover (também abre por
 * foco, para teclado). Os nomes só são buscados quando o card abre.
 */
function NegociosDaContagem({
  name, day, count, entryIds, children,
}: { name: string; day: string; count: number; entryIds: string[]; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const entries = useStageCallEntries(entryIds, open);
  const missing = entries.data ? entryIds.length - entries.data.length : 0;

  return (
    <HoverCard open={open} onOpenChange={setOpen} openDelay={150} closeDelay={100}>
      <HoverCardTrigger asChild>
        <button
          type="button"
          className="cursor-help rounded-sm font-semibold tabular-nums underline decoration-dotted underline-offset-4 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
          aria-label={`${count} ligações de ${name} em ${day.split("-").reverse().join("/")}: ver os negócios`}
        >
          {children}
        </button>
      </HoverCardTrigger>
      <HoverCardContent align="end" className="w-72 space-y-2 p-3 text-left">
        <p className="text-xs font-semibold">
          Negócios contados · {name} · {day.split("-").reverse().join("/")}
        </p>
        {entries.isError ? (
          <p role="alert" className="text-xs text-muted-foreground">Não foi possível carregar os negócios.</p>
        ) : entries.isLoading || !entries.data ? (
          <Skeleton className="h-10 w-full" />
        ) : (
          <>
            <ul className="max-h-60 space-y-1.5 overflow-y-auto">
              {entries.data.map((entry) => (
                <li key={entry.id} className="text-xs">
                  <span className="break-words font-medium">{entry.name}</span>
                  {entry.company && <span className="block break-words text-muted-foreground">{entry.company}</span>}
                </li>
              ))}
            </ul>
            {missing > 0 && (
              <p className="text-xs text-muted-foreground">
                {missing === 1 ? "1 negócio não está disponível" : `${missing} negócios não estão disponíveis`} (excluído ou fora do seu acesso).
              </p>
            )}
          </>
        )}
      </HoverCardContent>
    </HoverCard>
  );
}
