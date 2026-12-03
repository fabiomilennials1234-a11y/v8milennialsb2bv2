import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { isPipelineVisible, sortPipelinesForNavigation, usePipelines, useStagesDoFunil } from "@/modules/pipelines";
import { useTeamMembers } from "@/modules/identity";
import { useStageEntryActivity } from "@/modules/analytics/hooks/useStageEntryActivity";
import type { FixedCardContext } from "@/modules/analytics/lib/metrics-studio-fixed-card-contract";

export function StageCallActivityCard({ range, stageSelection, onStageSelection }: FixedCardContext) {
  const pipelines = usePipelines();
  const options = sortPipelinesForNavigation(pipelines.data ?? [])
    .filter((pipeline) => pipeline.is_active && isPipelineVisible(pipeline));
  const pipeline = options.find((option) => option.id === stageSelection?.pipelineId);
  const stages = useStagesDoFunil(pipeline?.id);
  const stage = stages.data?.find((option) => option.id === stageSelection?.stageId);
  const activity = useStageEntryActivity(pipeline?.id, stage?.stage_key, range);
  const members = useTeamMembers();
  const names = new Map((members.data ?? []).map((member) => [member.user_id, member.name]));
  const rows = (activity.data ?? [])
    .map((row) => ({ ...row, name: names.get(row.actor) ?? row.name ?? "Vendedor sem nome" }))
    .sort((a, b) => b.day.localeCompare(a.day) || b.count - a.count || a.name.localeCompare(b.name, "pt-BR"));
  const failed = pipelines.isError ? pipelines : stages.isError ? stages : activity.isError ? activity : null;

  return (
    <div className="space-y-3 pb-2">
      {onStageSelection ? (
        <div className="flex flex-wrap gap-2">
          <Select value={pipeline?.id ?? ""} onValueChange={(pipelineId) => onStageSelection({ pipelineId })}>
            <SelectTrigger aria-label="Funil" className="h-8 min-w-36 flex-1 text-xs">
              <SelectValue placeholder="Escolha o funil" />
            </SelectTrigger>
            <SelectContent>
              {options.map((option) => <SelectItem key={option.id} value={option.id}>{option.name}</SelectItem>)}
            </SelectContent>
          </Select>
          <Select
            value={stage?.id ?? ""}
            onValueChange={(stageId) => pipeline && onStageSelection({ pipelineId: pipeline.id, stageId })}
            disabled={!pipeline || stages.isLoading}
          >
            <SelectTrigger aria-label="Etapa de ligações" className="h-8 min-w-36 flex-1 text-xs">
              <SelectValue placeholder="Escolha a etapa" />
            </SelectTrigger>
            <SelectContent>
              {(stages.data ?? []).map((option) => <SelectItem key={option.id} value={option.id}>{option.name}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
      ) : stage && pipeline && (
        <p className="break-words text-sm font-semibold">{pipeline.name} · {stage.name}</p>
      )}

      {failed ? (
        <div role="alert" className="space-y-2 text-sm">
          <p>Não foi possível carregar os dados de ligações.</p>
          <Button variant="outline" size="sm" onClick={() => void failed.refetch()}>Tentar de novo</Button>
        </div>
      ) : pipelines.isLoading || stages.isLoading || activity.isLoading ? (
        <Skeleton className="h-20 w-full" />
      ) : !stage ? (
        <p className="text-sm text-muted-foreground">
          {stageSelection?.stageId
            ? "O funil ou a etapa configurada está indisponível."
            : "Escolha, na edição do painel, a etapa que a equipe usa para registrar as ligações."}
        </p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nenhuma entrada registrada por vendedor no período.</p>
      ) : (
        <table className="w-full text-left text-sm">
          <thead className="border-b text-xs text-muted-foreground">
            <tr>
              <th scope="col" className="py-2 pr-2">Dia</th>
              <th scope="col" className="py-2 pr-2">Vendedor</th>
              <th scope="col" className="py-2 text-right">Entradas</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/60">
            {rows.map(({ day, actor, name, count }) => (
              <tr key={`${day}/${actor}`}>
                <td className="whitespace-nowrap py-2 pr-2 tabular-nums">{day.split("-").reverse().join("/")}</td>
                <td className="break-words py-2 pr-2">{name}</td>
                <td className="py-2 text-right font-semibold tabular-nums">{count.toLocaleString("pt-BR")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
