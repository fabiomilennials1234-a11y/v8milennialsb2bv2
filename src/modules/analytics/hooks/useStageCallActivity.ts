import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useIdentity, useOrganization } from "@/modules/identity";
import { zonedDateParts } from "@/shared/time/zoned-day";
import type { FixedCardContext } from "@/modules/analytics/lib/metrics-studio-fixed-card-contract";

interface StageCall {
  id: string;
  user_id: string | null;
  started_at: string;
}

interface DailyCallCount {
  day: string;
  actor: string;
  count: number;
}

const PAGE_SIZE = 500;

export function useStageCallActivity(
  pipelineId: string | undefined,
  stageId: string | undefined,
  range: FixedCardContext["range"],
) {
  const { organizationId, timezone, isReady } = useOrganization();
  const { userId } = useIdentity();
  const start = range.start.toISOString();
  const end = new Date(range.end.getTime() + 1).toISOString();

  return useQuery({
    queryKey: ["stage-call-activity", organizationId, userId, pipelineId, stageId, start, end, timezone],
    enabled: isReady && !!organizationId && !!userId && !!pipelineId && !!stageId,
    refetchInterval: 60_000,
    queryFn: async ({ signal }): Promise<DailyCallCount[]> => {
      if (!organizationId || !pipelineId || !stageId) return [];
      const counts = new Map<string, DailyCallCount>();
      const before = new Date(Math.min(Date.parse(end), Date.now())).toISOString();
      let cursor: string | undefined;

      while (true) {
        let query = supabase.from("call_logs")
          .select("id,user_id,started_at")
          .eq("organization_id", organizationId)
          .eq("pipeline_id", pipelineId)
          .eq("stage_id", stageId)
          .eq("direction", "outbound")
          .is("voip_call_id", null)
          .is("voip_provider", null)
          .not("user_id", "is", null)
          .gte("started_at", start)
          .lt("started_at", before)
          .order("id")
          .limit(PAGE_SIZE);
        if (cursor) query = query.gt("id", cursor);
        const { data, error } = await query.abortSignal(signal).overrideTypes<StageCall[], { merge: false }>();
        if (error) throw error;

        for (const call of data) {
          if (!call.user_id) continue;
          const { y, m, d } = zonedDateParts(new Date(call.started_at), timezone ?? "UTC");
          const day = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
          const key = `${day}/${call.user_id}`;
          const row = counts.get(key);
          if (row) {
            row.count += 1;
          } else {
            counts.set(key, { day, actor: call.user_id, count: 1 });
          }
        }
        if (data.length < PAGE_SIZE) break;
        cursor = data[data.length - 1].id;
      }

      return [...counts.values()];
    },
  });
}
