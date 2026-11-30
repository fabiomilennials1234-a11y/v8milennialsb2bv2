/**
 * Tipos do diálogo de agendamento, fora do componente: o barrel e o
 * `CreateMeetingDialog` precisam deles sem puxar o diálogo (que importa
 * pipelines e leads) para o grafo estático.
 */
export type TipoAgendamento = "reuniao" | "contato";

/** O que só o formulário novo entende (o formulário de sempre ignora). */
export interface AgendamentoExtras {
  /** Tipos que a pessoa pode marcar. Com um só, o seletor some. */
  tipos?: TipoAgendamento[];
  /**
   * Marcar o próximo contato (só para `tipos` com "contato"). `leadPhoneId` é
   * o contato escolhido (`lead_phones.id`); `null` quando o cliente não tem.
   */
  onMarcarContato?: (input: { leadId: string; dia: string; observacao: string | null; leadPhoneId: string | null }) => Promise<unknown>;
}

/** O próximo contato a editar, com o que a linha da Agenda já tem. */
export interface AgendaContatoParaEditar {
  id: string;
  leadId: string;
  leadName: string | null;
  /** `YYYY-MM-DD`. */
  dia: string;
  observacao: string | null;
  leadPhoneId: string | null;
}

/**
 * O que o "Editar" abre. A reunião vai pelo id (o formulário lê a linha
 * inteira, participantes inclusos); o próximo contato já vem com os dados.
 */
export type EdicaoDeAgendamento =
  | { tipo: "reuniao"; meetingId: string }
  | { tipo: "contato"; agenda: AgendaContatoParaEditar };

/** Gravar a edição de um próximo contato — exata: observação vazia apaga. */
export type EditarAgendaContato = (input: {
  id: string;
  dia: string;
  observacao: string | null;
  leadPhoneId: string | null;
}) => Promise<unknown>;
