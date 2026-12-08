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

export interface DailyCallCount {
  day: string;
  actor: string;
  count: number;
  /** Cards (`pipeline_entries.id`) que formam `count` — só na contagem por conclusão. */
  entryIds?: string[];
}

const PAGE_SIZE = 500;

export function stageCallDay(date: Date, timezone: string) {
  const { y, m, d } = zonedDateParts(date, timezone);
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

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
          const day = stageCallDay(new Date(call.started_at), timezone ?? "UTC");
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

export function useStageCallCompletions(
  pipelineId: string | undefined,
  stageKey: string | undefined,
  range: FixedCardContext["range"],
) {
  const { organizationId, timezone, isReady } = useOrganization();
  const { userId } = useIdentity();
  const start = range.start.toISOString();
  const end = new Date(range.end.getTime() + 1).toISOString();

  return useQuery({
    queryKey: ["stage-call-completions", organizationId, userId, pipelineId, stageKey, start, end, timezone],
    enabled: isReady && !!organizationId && !!userId && !!pipelineId && !!stageKey,
    refetchInterval: 60_000,
    queryFn: ({ signal }) => organizationId && pipelineId && stageKey
      ? fetchStageCallCompletions({ organizationId, pipelineId, stageKey, start, end, timezone: timezone ?? "UTC", signal })
      : Promise.resolve([]),
  });
}

interface CompletionScope {
  organizationId: string;
  pipelineId: string;
  stageKey: string;
  start: string;
  end: string;
  timezone: string;
  signal?: AbortSignal;
}

export async function fetchStageCallCompletions({
  organizationId, pipelineId, stageKey, start, end, timezone, signal,
}: CompletionScope): Promise<DailyCallCount[]> {
  const entriesByDayAndActor = new Map<string, { day: string; actor: string; entries: Set<string> }>();
  const before = new Date(Math.min(Date.parse(end), Date.now())).toISOString();
  const requestSignal = signal ?? new AbortController().signal;
  let cursor: string | undefined;

  while (true) {
    let query = supabase.from("pipeline_stage_events")
      .select("id,entry_id,actor,occurred_at")
      .eq("organization_id", organizationId)
      .eq("pipeline_id", pipelineId)
      .eq("to_stage_key", stageKey)
      .eq("source", "trigger")
      .not("from_stage_key", "is", null)
      .not("actor", "is", null)
      .not("entry_id", "is", null)
      .gte("occurred_at", start)
      .lt("occurred_at", before)
      .order("id")
      .limit(PAGE_SIZE);
    if (cursor) query = query.gt("id", cursor);
    const { data, error } = await query.abortSignal(requestSignal);
    if (error) throw error;

    for (const event of data) {
      if (!event.actor || !event.entry_id) continue;
      const day = stageCallDay(new Date(event.occurred_at), timezone);
      const key = `${day}/${event.actor}`;
      const group = entriesByDayAndActor.get(key) ?? { day, actor: event.actor, entries: new Set<string>() };
      group.entries.add(event.entry_id);
      entriesByDayAndActor.set(key, group);
    }
    if (data.length < PAGE_SIZE) break;
    cursor = data[data.length - 1].id;
  }

  return [...entriesByDayAndActor.values()].map(({ day, actor, entries }) => ({ day, actor, count: entries.size, entryIds: [...entries] }));
}
