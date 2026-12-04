import { useMemo } from "react";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import { CalendarCheck, CalendarX } from "lucide-react";
import { useMeetings } from "@/modules/engagement/hooks/useMeetings";
import { useScheduledMessagesForLead } from "@/modules/communication/hooks/useScheduledMessages";
import { resumirAgendaDoLead } from "@/modules/communication/lib/agenda-do-lead";
import { cn } from "@/lib/utils";

/** Status da bandeja que ainda vão sair: `failed` e `sent` não são agenda futura. */
const MENSAGEM_PENDENTE = new Set(["scheduled", "sending"]);

/**
 * "Cliente tem agenda" no modal do lead: reunião aberta ou mensagem agendada.
 * Responde de relance, sem abrir a conversa, se alguém já combinou o próximo
 * passo com este cliente. Em atraso fica vermelho, como na agenda do chat.
 *
 * O próximo contato (`agenda_contatos`) ainda não entra aqui: ele vive no
 * módulo de analytics, e o lead não depende dele.
 */
export function LeadAgendaChip({ leadId }: { leadId: string }) {
  const { data: reunioes = [] } = useMeetings({ leadId });
  const { data: mensagens = [] } = useScheduledMessagesForLead(leadId);

  const { proxima, atrasadas, mensagensPendentes, total } = useMemo(() => {
    const agenda = resumirAgendaDoLead(reunioes);
    const pendentes = mensagens.filter((m) => MENSAGEM_PENDENTE.has((m.status ?? "").toLowerCase()));
    return {
      proxima: agenda.proxima,
      atrasadas: agenda.atrasadas,
      mensagensPendentes: pendentes.length,
      total: agenda.itens.length + pendentes.length,
    };
  }, [reunioes, mensagens]);

  if (total === 0) {
    return (
      <span
        data-testid="lead-agenda-chip"
        className="inline-flex h-6 items-center gap-1.5 rounded-full bg-muted px-2.5 text-[11px] font-semibold text-muted-foreground ring-1 ring-inset ring-border"
      >
        <CalendarX aria-hidden className="h-3.5 w-3.5" />
        Sem agenda
      </span>
    );
  }

  const partes = [
    proxima ? `Próxima: ${format(proxima.start, "EEE dd/MM HH:mm", { locale: ptBR })}` : null,
    atrasadas > 0 ? `${atrasadas} em atraso` : null,
    mensagensPendentes === 1 ? "1 mensagem agendada" : null,
    mensagensPendentes > 1 ? `${mensagensPendentes} mensagens agendadas` : null,
  ].filter(Boolean);

  return (
    <span
      data-testid="lead-agenda-chip"
      className={cn(
        "inline-flex h-6 max-w-full items-center gap-1.5 rounded-full px-2.5 text-[11px] font-semibold ring-1 ring-inset",
        atrasadas > 0
          ? "bg-warning/15 text-destructive-strong ring-destructive/45"
          : "bg-scheduled/10 text-scheduled-ink ring-scheduled/25",
      )}
    >
      <CalendarCheck aria-hidden className="h-3.5 w-3.5 shrink-0" />
      <span className="truncate">Cliente tem agenda · {partes.join(" · ")}</span>
    </span>
  );
}
