import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useIdentity, useOrganization } from "@/modules/identity";
import { zonedDateParts } from "@/shared/time/zoned-day";
import type { FixedCardContext } from "@/modules/analytics/lib/metrics-studio-fixed-card-contract";

interface StageEvent {
  id: string;
  actor: string | null;
  actor_name: string | null;
  occurred_at: string;
}

interface DailyEntryCount {
  day: string;
  actor: string;
  name: string | null;
  count: number;
}

const PAGE_SIZE = 500;

export function useStageEntryActivity(
  pipelineId: string | undefined,
  stageKey: string | undefined,
  range: FixedCardContext["range"],
) {
  const { organizationId, timezone, isReady } = useOrganization();
  const { userId } = useIdentity();
  const start = range.start.toISOString();
  const end = new Date(range.end.getTime() + 1).toISOString();

  return useQuery({
    queryKey: ["stage-entry-activity", organizationId, userId, pipelineId, stageKey, start, end, timezone],
    enabled: isReady && !!organizationId && !!userId && !!pipelineId && !!stageKey,
    refetchInterval: 60_000,
    queryFn: async ({ signal }): Promise<DailyEntryCount[]> => {
      if (!organizationId || !pipelineId || !stageKey) return [];
      const counts = new Map<string, DailyEntryCount>();
      const before = new Date(Math.min(Date.parse(end), Date.now())).toISOString();
      let cursor: string | undefined;

      while (true) {
        // O vínculo obrigatório com pipelines aplica também a RLS de acesso ao funil.
        let query = supabase.from("pipeline_stage_events")
          .select("id,actor,actor_name,occurred_at,pipelines!pipeline_stage_events_pipeline_id_fkey!inner(id)")
          .eq("organization_id", organizationId)
          .eq("pipeline_id", pipelineId)
          .eq("to_stage_key", stageKey)
          .eq("source", "trigger")
          .not("from_stage_key", "is", null)
          .not("actor", "is", null)
          .gte("occurred_at", start)
          .lt("occurred_at", before)
          .order("id")
          .limit(PAGE_SIZE);
        if (cursor) query = query.gt("id", cursor);
        const { data, error } = await query.abortSignal(signal).overrideTypes<StageEvent[], { merge: false }>();
        if (error) throw error;

        for (const event of data) {
          if (!event.actor) continue;
          const { y, m, d } = zonedDateParts(new Date(event.occurred_at), timezone ?? "UTC");
          const day = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
          const key = `${day}/${event.actor}`;
          const row = counts.get(key);
          if (row) {
            row.count += 1;
            row.name ??= event.actor_name;
          } else {
            counts.set(key, { day, actor: event.actor, name: event.actor_name, count: 1 });
          }
        }
        if (data.length < PAGE_SIZE) break;
        cursor = data[data.length - 1].id;
      }

      return [...counts.values()];
    },
  });
}
