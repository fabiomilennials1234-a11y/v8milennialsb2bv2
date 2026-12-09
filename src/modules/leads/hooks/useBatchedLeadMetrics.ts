/**
 * useBatchedLeadMetrics
 *
 * Busca contadores agregados pra N leads em 5 queries (comments + checklists +
 * as 3 fontes da agenda). Usado pelo LeadCard pra evitar N+1.
 *
 * Retorno: Map<leadId, { commentsCount, checklistsTotal, checklistsCompleted, agenda }>.
 *
 * Freshness: realtime em `checklists`/`checklist_items` (estão na publication).
 * `lead_comments` NÃO está na publication — a contagem de comentários é
 * invalidada pelas mutations do modal (useLeadComments) via ["lead-card-metrics"].
 */
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useRealtimeSubscription } from "@/shared/realtime/useRealtimeSubscription";
import {
  resumirAgendaPorLead,
  type ContatoAberto,
  type LeadAgendaResumo,
  type MensagemPendente,
  type ReuniaoAberta,
} from "../lib/agenda-do-card";

export type { LeadAgendaResumo };

export interface LeadMetrics {
  commentsCount: number;
  checklistsTotal: number;
  checklistsCompleted: number;
  /** Ausente = sem agenda (ou ainda não carregou). */
  agenda?: LeadAgendaResumo;
}

const EMPTY: LeadMetrics = {
  commentsCount: 0,
  checklistsTotal: 0,
  checklistsCompleted: 0,
};

/**
 * Flag do selo "Agenda" no card do funil. Só a Café Jurerê a tem: sem ela o
 * hook nem faz as 3 consultas de agenda.
 */
export const FLAG_FUNIL_CARD_SELO_AGENDA = "funil_card_selo_agenda";

export function useBatchedLeadMetrics(leadIds: string[], opts: { agenda?: boolean } = {}) {
  const comAgenda = opts.agenda === true;
  const sortedIds = [...new Set(leadIds)].sort();
  // Card reflete checklists em tempo real (edição no modal, trigger de stage,
  // workflow apply_checklist). Comentários cobertos por invalidação cross-cache.
  useRealtimeSubscription("checklists", ["lead-card-metrics"]);
  useRealtimeSubscription("checklist_items", ["lead-card-metrics"]);
  return useQuery({
    queryKey: ["lead-card-metrics", sortedIds, comAgenda],
    queryFn: async (): Promise<Record<string, LeadMetrics>> => {
      if (sortedIds.length === 0) return {};
      const acc: Record<string, LeadMetrics> = {};
      for (const id of sortedIds) acc[id] = { ...EMPTY };

      const sb = supabase as unknown as {
        from: (t: string) => {
          select: (s: string) => {
            in: (col: string, vals: string[]) => {
              is?: (col: string, v: null) => Promise<{ data: unknown[] | null }>;
            } & Promise<{ data: unknown[] | null }>;
          };
        };
      };

      // Comments — count active by lead
      const commentsRes = await sb
        .from("lead_comments")
        .select("lead_id")
        .in("lead_id", sortedIds)
        .is!("deleted_at", null);

      for (const row of ((commentsRes.data ?? []) as Array<{ lead_id: string }>)) {
        if (acc[row.lead_id]) acc[row.lead_id].commentsCount += 1;
      }

      // Checklists — join checklist_items to aggregate completion
      const checklistsRes = await sb
        .from("checklists")
        .select("lead_id, checklist_items(is_completed)")
        .in("lead_id", sortedIds);

      for (const row of ((checklistsRes.data ?? []) as Array<{
        lead_id: string;
        checklist_items: Array<{ is_completed: boolean }>;
      }>)) {
        const metrics = acc[row.lead_id];
        if (!metrics) continue;
        for (const item of row.checklist_items ?? []) {
          metrics.checklistsTotal += 1;
          if (item.is_completed) metrics.checklistsCompleted += 1;
        }
      }

      if (comAgenda) await somarAgenda(sortedIds, acc);

      return acc;
    },
    enabled: sortedIds.length > 0,
    staleTime: 30_000,
    // A lista de ids muda a cada página carregada (e quando o "Ir para o
    // negócio" fixa um card): sem isto, todos os badges sumiam e voltavam.
    // O mapa é por lead, então manter o anterior até o novo chegar é inofensivo.
    placeholderData: keepPreviousData,
  });
}

type Linhas = Promise<{ data: unknown[] | null }>;
interface AgendaQuery {
  from: (t: string) => {
    select: (s: string) => {
      in: (col: string, vals: string[]) => {
        eq?: (col: string, v: string) => Linhas;
        in?: (col: string, vals: string[]) => Linhas;
        is?: (col: string, v: null) => Linhas;
      };
    };
  };
}

/**
 * Preenche `agenda` em cada lead que tem algo marcado. Três consultas em
 * paralelo, todas por `lead_id IN (...)` — a RLS de cada tabela já escopa a org.
 * Lead sem nada fica SEM a chave: o card só desenha o selo quando ela existe.
 * Mesmas três fontes de `leads.tem_agenda`; a conta fica em `lib/agenda-do-card`.
 */
async function somarAgenda(ids: string[], acc: Record<string, LeadMetrics>): Promise<void> {
  const sb = supabase as unknown as AgendaQuery;
  const [reunioes, contatos, mensagens] = await Promise.all([
    sb.from("meetings").select("lead_id, start_at, end_at").in("lead_id", ids).eq!("status", "scheduled"),
    sb.from("agenda_contatos").select("lead_id, data_agenda").in("lead_id", ids).is!("concluida_em", null),
    sb.from("scheduled_user_messages").select("lead_id, scheduled_at").in("lead_id", ids)
      .in!("status", ["scheduled", "sending"]),
  ]);

  const porLead = resumirAgendaPorLead({
    reunioes: (reunioes.data ?? []) as ReuniaoAberta[],
    contatos: (contatos.data ?? []) as ContatoAberto[],
    mensagens: (mensagens.data ?? []) as MensagemPendente[],
  });
  for (const [leadId, agenda] of Object.entries(porLead)) {
    if (acc[leadId]) acc[leadId].agenda = agenda;
  }
}
