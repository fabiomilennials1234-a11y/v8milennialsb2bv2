import { RotateCw, Trash2 } from "lucide-react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  useDiscardFailedScheduledMessage,
  useRetryFailedScheduledMessage,
} from "@/modules/communication/hooks/useScheduledMessages";
import { podeEscrever } from "@/modules/communication/lib/scheduledTray";
import { useCurrentTeamMember, useIdentity } from "@/modules/identity";

/**
 * Tentar de novo e Descartar de uma mensagem que falhou ao enviar.
 *
 * Mesmas mutações da bandeja da conversa (CAS em `failed`: duas pessoas clicando
 * dão UM reenvio). Só aparecem para quem o banco deixa escrever (autor ou
 * master — policy de UPDATE de `scheduled_user_messages`); mostrar botão que a
 * RLS vai recusar seria prometer o que não acontece.
 *
 * Componente à parte, montado só na linha que falhou: os hooks de mutação não
 * entram na Agenda de quem não tem falha nenhuma na lista.
 */
export function AcoesDaFalha({ mensagemId, autorId, cliente }: { mensagemId: string; autorId: string | null; cliente: string }) {
  const { data: eu } = useCurrentTeamMember();
  const { isMaster } = useIdentity();
  const tentarDeNovo = useRetryFailedScheduledMessage();
  const descartar = useDiscardFailedScheduledMessage();
  if (!podeEscrever({ created_by: autorId ?? "" }, eu?.id, isMaster)) return null;
  const ocupada = tentarDeNovo.isPending || descartar.isPending;

  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            onClick={() => tentarDeNovo.mutate(mensagemId)}
            disabled={ocupada}
            aria-label={`Tentar enviar de novo a mensagem para ${cliente}`}
            className="grid h-8 w-8 place-items-center rounded-full bg-destructive/10 text-destructive-strong transition-colors hover:bg-destructive/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
          >
            <RotateCw aria-hidden className="h-4 w-4" />
          </button>
        </TooltipTrigger>
        <TooltipContent>Tentar enviar de novo</TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            onClick={() => descartar.mutate(mensagemId)}
            disabled={ocupada}
            aria-label={`Descartar a mensagem não enviada para ${cliente}`}
            className="grid h-8 w-8 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
          >
            <Trash2 aria-hidden className="h-4 w-4" />
          </button>
        </TooltipTrigger>
        <TooltipContent>Descartar (o cliente não recebe)</TooltipContent>
      </Tooltip>
    </>
  );
}
