import { useEffect, useMemo, useRef, useState } from "react";
import { addMinutes, format } from "date-fns";
import { ptBR } from "date-fns/locale";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { ClienteAgendaInfo } from "@/shared/components/ClienteAgendaInfo";
import { useTeamMembers } from "@/modules/identity";
import { isPipelineVisible, sortPipelinesForNavigation, usePipelines } from "@/modules/pipelines/funis-da-agenda";
import { useClienteParaAgenda } from "@/modules/engagement/hooks/useBuscaClientes";
import {
  useEditarReuniao,
  useMeeting,
  useMeetingParticipants,
  type Meeting,
  type UpdateMeetingInput,
} from "@/modules/engagement/hooks/useMeetings";
import type { EdicaoDeAgendamento, EditarAgendaContato } from "@/modules/engagement/lib/agendamento-tipos";
import {
  SEM_FUNIL,
  diaLocal,
  mesmosIds,
  minutosEntre,
  opcoesDeDuracao,
  paraDia,
  paraHora,
} from "@/modules/engagement/lib/agendamento-form";
import { CamposDaReuniao, type MembroParticipante } from "./CamposDaReuniao";
import { ContatoDoClientePicker } from "./ContatoDoClientePicker";

const ROTULO = "text-[12px] font-semibold";

export interface EditarAgendamentoDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  edicao: EdicaoDeAgendamento;
  /** Grava o próximo contato (só para `edicao.tipo === "contato"`). */
  onEditarContato?: EditarAgendaContato;
}

/** O formulário inteiro, como o banco tinha ao abrir e como está agora. */
interface Formulario {
  dia: string;
  hora: string;
  duracao: string;
  funil: string;
  participantes: string[];
  observacao: string;
  /** `lead_phones.id` escolhido; `""` = nenhum. */
  contatoId: string;
}

/** Colunas de `meetings` que o tipo `Meeting` não declara e o `select("*")` traz. */
type ReuniaoCompleta = Meeting & { pipeline_entry_id?: string | null };

function formularioDaReuniao(r: ReuniaoCompleta, participantes: string[]): Formulario {
  const inicio = new Date(r.start_at);
  return {
    dia: paraDia(inicio),
    hora: paraHora(inicio),
    duracao: String(minutosEntre(r.start_at, r.end_at) ?? 60),
    funil: r.pipeline_id ?? SEM_FUNIL,
    participantes,
    observacao: r.description ?? "",
    contatoId: r.lead_phone_id ?? "",
  };
}

/**
 * Editar um agendamento do Comando — reunião ou próximo contato — no MESMO
 * formulário do "Nova agenda" (flag `agenda_unificada`).
 *
 * Tipo e cliente não mudam: trocar de cliente é outro agendamento (e o banco
 * nem deixa, no próximo contato). Muda o resto — dia, hora, duração, funil,
 * participantes, contato e observação.
 *
 * Grava SÓ o que mudou. O update da reunião é cru (campo enviado vale, `null`
 * apaga), e metade das reuniões da Café tem título e duração que não vieram
 * deste formulário: mandar tudo de volta reescreveria o que ninguém tocou.
 *
 * Funil: só muda se a reunião não está ligada a um negócio — trocar ali
 * desfaria o vínculo com o card do funil.
 */
export function EditarAgendamentoDialog({ open, onOpenChange, edicao, onEditarContato }: EditarAgendamentoDialogProps) {
  const ehReuniao = edicao.tipo === "reuniao";
  const meetingId = edicao.tipo === "reuniao" ? edicao.meetingId : null;
  const reuniao = useMeeting(open ? meetingId : null);
  const participantesDaReuniao = useMeetingParticipants(open ? meetingId : null);
  const r = reuniao.data as ReuniaoCompleta | null | undefined;
  const leadId = edicao.tipo === "contato" ? edicao.agenda.leadId : (r?.lead_id ?? null);
  const cliente = useClienteParaAgenda(open ? leadId : null);
  const editarReuniao = useEditarReuniao();
  const { data: equipe = [] } = useTeamMembers();
  const { data: funisRaw } = usePipelines();
  const funis = useMemo(
    () => sortPipelinesForNavigation(funisRaw ?? []).filter((p) => !!p.id && p.is_active !== false && isPipelineVisible(p)),
    [funisRaw],
  );

  // O que o banco tinha ao abrir — a régua do "mudou?".
  const original = useMemo<Formulario | null>(() => {
    if (edicao.tipo === "contato") {
      const a = edicao.agenda;
      return { dia: a.dia, hora: "", duracao: "", funil: SEM_FUNIL, participantes: [], observacao: a.observacao ?? "", contatoId: a.leadPhoneId ?? "" };
    }
    if (!r || !participantesDaReuniao.data) return null;
    return formularioDaReuniao(r, participantesDaReuniao.data.map((p) => p.team_member_id));
  }, [edicao, r, participantesDaReuniao.data]);

  const [form, setForm] = useState<Formulario | null>(null);
  const [salvandoContato, setSalvandoContato] = useState(false);
  // Semeia UMA vez por agendamento aberto: um refetch no meio não pode apagar
  // o que a pessoa já digitou.
  const semeadoDe = useRef<string | null>(null);
  const chave = edicao.tipo === "reuniao" ? `reuniao:${edicao.meetingId}` : `contato:${edicao.agenda.id}`;
  useEffect(() => {
    if (!open) {
      semeadoDe.current = null;
      setForm(null);
      return;
    }
    if (!original || semeadoDe.current === chave) return;
    semeadoDe.current = chave;
    setForm(original);
  }, [open, original, chave]);

  const muda = <K extends keyof Formulario>(campo: K, valor: Formulario[K]) =>
    setForm((f) => (f ? { ...f, [campo]: valor } : f));

  // Participantes: a equipe ativa + quem já participa e saiu da equipe (para poder tirar).
  const membros = useMemo<MembroParticipante[]>(() => {
    const lista: MembroParticipante[] = equipe.map((m) => ({ id: m.id, name: m.name }));
    const conhecidos = new Set(lista.map((m) => m.id));
    for (const p of participantesDaReuniao.data ?? []) {
      if (!conhecidos.has(p.team_member_id)) {
        lista.push({ id: p.team_member_id, name: p.team_member?.name ?? "Ex-membro", foraDaEquipe: true });
      }
    }
    return lista;
  }, [equipe, participantesDaReuniao.data]);

  const duracoes = useMemo(() => opcoesDeDuracao(original ? Number(original.duracao) : null), [original]);
  const funilTravado = r && (r.deal_id || r.pipeline_entry_id) ? "Ligada a um negócio no funil — o funil não muda por aqui." : null;

  const clienteDados = cliente.data ?? null;
  const contatos = clienteDados?.contatos ?? [];
  const carregandoContatos = !!leadId && cliente.isLoading;
  // Sem os contatos, o contato gravado fica como está — nunca apagado às cegas.
  const contatosIndisponiveis = !!leadId && cliente.isError;
  const precisaEscolherContato = contatos.length >= 2;
  const contatoEscolhido = precisaEscolherContato && form ? (contatos.find((c) => c.id === form.contatoId) ?? null) : null;
  // Com 0 ou 1 contato a edição não mexe no contato: escolher é quando há 2+.
  const contatoFinal: string | null =
    !original ? null
    : contatosIndisponiveis || !precisaEscolherContato ? (original.contatoId || null)
    : (contatoEscolhido?.id ?? null);

  const inicio = useMemo(() => {
    if (!form || !ehReuniao) return null;
    const d = new Date(`${form.dia}T${form.hora || "00:00"}`);
    return Number.isNaN(d.getTime()) ? null : d;
  }, [form, ehReuniao]);

  const mudancas = useMemo(() => {
    if (!form || !original) return null;
    const horario = ehReuniao && (form.dia !== original.dia || form.hora !== original.hora || form.duracao !== original.duracao);
    return {
      horario,
      dia: form.dia !== original.dia,
      funil: ehReuniao && !funilTravado && form.funil !== original.funil,
      participantes: ehReuniao && !mesmosIds(form.participantes, original.participantes),
      observacao: form.observacao.trim() !== original.observacao.trim(),
      contato: contatoFinal !== (original.contatoId || null),
    };
  }, [form, original, ehReuniao, funilTravado, contatoFinal]);
  const mudou = !!mudancas && Object.values(mudancas).some(Boolean);

  const pendente = editarReuniao.isPending || salvandoContato;
  const podeSalvar =
    !!form && mudou && !pendente && !carregandoContatos &&
    (!ehReuniao || !!inicio) &&
    (!precisaEscolherContato || contatosIndisponiveis || !!contatoEscolhido);

  const salvar = async () => {
    if (!form || !original || !mudancas || !podeSalvar) return;
    if (edicao.tipo === "reuniao" && inicio) {
      const campos: Omit<UpdateMeetingInput, "id"> = {};
      if (mudancas.horario) {
        campos.start_at = inicio.toISOString();
        campos.end_at = addMinutes(inicio, Number(form.duracao)).toISOString();
      }
      if (mudancas.observacao) campos.description = form.observacao.trim() || null;
      if (mudancas.funil) campos.pipeline_id = form.funil === SEM_FUNIL ? null : form.funil;
      if (mudancas.contato) campos.lead_phone_id = contatoFinal;
      try {
        await editarReuniao.mutateAsync({
          id: edicao.meetingId,
          campos,
          participantes: mudancas.participantes ? form.participantes : undefined,
        });
        onOpenChange(false);
      } catch {
        /* a mutation avisa */
      }
      return;
    }
    if (edicao.tipo !== "contato" || !onEditarContato) return;
    setSalvandoContato(true);
    try {
      await onEditarContato({
        id: edicao.agenda.id,
        dia: form.dia,
        observacao: form.observacao.trim() || null,
        leadPhoneId: contatoFinal,
      });
      onOpenChange(false);
    } catch {
      /* a mutation avisa */
    } finally {
      setSalvandoContato(false);
    }
  };

  const nomeCliente = clienteDados?.name ?? (edicao.tipo === "contato" ? edicao.agenda.leadName : r?.lead?.name) ?? "Cliente";
  const hoje = paraDia(new Date());
  const erroAoCarregar = ehReuniao && (reuniao.isError || participantesDaReuniao.isError);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-[640px]">
        <DialogHeader>
          <DialogTitle>{ehReuniao ? "Editar reunião" : "Editar próximo contato"}</DialogTitle>
          <DialogDescription>
            {ehReuniao ? "Ajuste o dia, a hora e quem participa. O cliente não muda." : "Ajuste o dia e a observação. O cliente não muda."}
          </DialogDescription>
        </DialogHeader>

        {erroAoCarregar ? (
          <p role="alert" className="py-8 text-center text-[12px] text-destructive-strong">
            Não deu para carregar esta reunião. Feche e tente de novo.
          </p>
        ) : !form ? (
          <div role="status" aria-label="Carregando" className="flex justify-center py-12 text-muted-foreground">
            <Loader2 aria-hidden className="h-5 w-5 animate-spin" />
          </div>
        ) : (
          <>
            <div className="grid gap-5 sm:grid-cols-[1fr_auto]">
              <div className="flex min-w-0 flex-col gap-2">
                <span className={ROTULO}>Cliente</span>
                <div className="rounded-xl border border-border bg-muted/30 p-3">
                  {clienteDados ? (
                    <ClienteAgendaInfo cliente={clienteDados} />
                  ) : (
                    <p className="text-[13px] font-semibold">{nomeCliente}</p>
                  )}
                </div>
              </div>

              <div className="flex flex-col gap-2">
                <span className={ROTULO}>{ehReuniao ? "Dia da reunião" : "Data da agenda"}</span>
                <div className="rounded-xl border border-border">
                  <Calendar
                    mode="single"
                    locale={ptBR}
                    selected={diaLocal(form.dia)}
                    defaultMonth={diaLocal(form.dia)}
                    // Próximo contato não vai para trás — mas o dia que já
                    // estava (atrasado) continua válido para salvar outra coisa.
                    disabled={ehReuniao ? undefined : (d) => paraDia(d) < hoje && paraDia(d) !== original?.dia}
                    onSelect={(d) => d && muda("dia", paraDia(d))}
                  />
                </div>
              </div>
            </div>

            {carregandoContatos ? (
              <p className="flex items-center gap-2 text-[12px] text-muted-foreground">
                <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" /> Carregando os contatos do cliente…
              </p>
            ) : contatosIndisponiveis ? (
              <p role="status" className="text-[11.5px] text-warning-strong">
                Não deu para carregar os contatos deste cliente. O contato fica como estava.
              </p>
            ) : precisaEscolherContato ? (
              <ContatoDoClientePicker contatos={contatos} value={form.contatoId} onChange={(id) => muda("contatoId", id)} />
            ) : null}

            {ehReuniao && (
              <CamposDaReuniao
                hora={form.hora}
                onHora={(v) => muda("hora", v)}
                duracao={form.duracao}
                onDuracao={(v) => muda("duracao", v)}
                duracoes={duracoes}
                funil={form.funil}
                onFunil={(v) => muda("funil", v)}
                funis={funis}
                funilTravado={funilTravado}
                membros={membros}
                participantes={form.participantes}
                onParticipantes={(ids) => muda("participantes", ids)}
              />
            )}

            <div className="flex flex-col gap-2">
              <label htmlFor="agendamento-obs" className={ROTULO}>
                Observação <span className="font-normal text-muted-foreground">(opcional)</span>
              </label>
              <Textarea
                id="agendamento-obs"
                value={form.observacao}
                onChange={(e) => muda("observacao", e.target.value)}
                maxLength={500}
                rows={2}
              />
            </div>
          </>
        )}

        <DialogFooter className="items-center gap-3 sm:justify-between">
          <p className="text-[11.5px] text-muted-foreground">
            {!form ? null
              : precisaEscolherContato && !contatosIndisponiveis && !contatoEscolhido ? `Escolha com quem é: este cliente tem ${contatos.length} contatos.`
              : !mudou ? "Nada mudou ainda."
              : ehReuniao ? (
                <>
                  Reunião com <b className="text-foreground">{nomeCliente}</b> em{" "}
                  <b className="text-foreground">{format(diaLocal(form.dia), "EEE, dd 'de' MMM", { locale: ptBR })}</b>
                  {inicio ? <> às <b className="text-foreground">{form.hora}</b></> : null}.
                </>
              ) : (
                <>
                  Próximo contato com <b className="text-foreground">{nomeCliente}</b> em{" "}
                  <b className="text-foreground">{format(diaLocal(form.dia), "EEE, dd 'de' MMM", { locale: ptBR })}</b>.
                </>
              )}
          </p>
          <div className="flex gap-2">
            <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancelar</Button>
            <Button onClick={() => void salvar()} disabled={!podeSalvar}>
              {pendente && <Loader2 aria-hidden className="mr-1.5 h-4 w-4 animate-spin" />}
              Salvar alterações
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
