import { useEffect, useMemo, useRef, useState } from "react";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useTeamMembers } from "@/modules/identity";
import { useFollowUp, useUpdateFollowUp, type FollowUp } from "@/modules/engagement/hooks/useFollowUps";
import { diaLocal, paraDia, paraHora } from "@/modules/engagement/lib/agendamento-form";

const ROTULO = "text-[12px] font-semibold";

const PRIORIDADES: Array<{ valor: FollowUp["priority"]; rotulo: string }> = [
  { valor: "low", rotulo: "Baixa" },
  { valor: "normal", rotulo: "Normal" },
  { valor: "high", rotulo: "Alta" },
  { valor: "urgent", rotulo: "Urgente" },
];

interface Formulario {
  titulo: string;
  descricao: string;
  dia: string;
  hora: string;
  prioridade: FollowUp["priority"];
  responsavel: string;
}

export interface EditarFollowUpDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  followUpId: string;
  leadName: string | null;
}

/**
 * Editar um follow-up pela Agenda: título, descrição, dia, hora, prioridade e
 * responsável. O cliente não muda — é outro follow-up.
 *
 * Grava SÓ o que mudou: um follow-up automático (ex.: "Retornar sobre a
 * proposta") tem campos que ninguém digitou, e reenviar tudo reescreveria
 * `updated_at` e valores que a pessoa nem tocou.
 */
export function EditarFollowUpDialog({ open, onOpenChange, followUpId, leadName }: EditarFollowUpDialogProps) {
  const followUp = useFollowUp(open ? followUpId : null);
  const atualizar = useUpdateFollowUp();
  const { data: equipe = [] } = useTeamMembers();

  const original = useMemo<Formulario | null>(() => {
    const f = followUp.data;
    if (!f) return null;
    const inicio = new Date(f.due_date);
    return {
      titulo: f.title,
      descricao: f.description ?? "",
      dia: paraDia(inicio),
      hora: paraHora(inicio),
      prioridade: f.priority,
      responsavel: f.assigned_to ?? "",
    };
  }, [followUp.data]);

  const [form, setForm] = useState<Formulario | null>(null);
  // Semeia UMA vez por follow-up aberto: um refetch no meio não pode apagar
  // o que a pessoa já digitou.
  const semeadoDe = useRef<string | null>(null);
  useEffect(() => {
    if (!open) {
      semeadoDe.current = null;
      setForm(null);
      return;
    }
    if (!original || semeadoDe.current === followUpId) return;
    semeadoDe.current = followUpId;
    setForm(original);
  }, [open, original, followUpId]);

  const muda = <K extends keyof Formulario>(campo: K, valor: Formulario[K]) =>
    setForm((f) => (f ? { ...f, [campo]: valor } : f));

  // Equipe ativa + o responsável atual, mesmo que já tenha saído (para não sumir do seletor).
  const membros = useMemo(() => {
    const lista = equipe.filter((m) => m.is_active).map((m) => ({ id: m.id, name: m.name }));
    if (original?.responsavel && !lista.some((m) => m.id === original.responsavel)) {
      lista.push({ id: original.responsavel, name: "Ex-membro" });
    }
    return lista;
  }, [equipe, original]);

  const inicio = useMemo(() => {
    if (!form) return null;
    const d = new Date(`${form.dia}T${form.hora || "00:00"}`);
    return Number.isNaN(d.getTime()) ? null : d;
  }, [form]);

  const mudancas = useMemo(() => {
    if (!form || !original) return null;
    return {
      titulo: form.titulo.trim() !== original.titulo,
      descricao: form.descricao.trim() !== original.descricao.trim(),
      horario: form.dia !== original.dia || form.hora !== original.hora,
      prioridade: form.prioridade !== original.prioridade,
      responsavel: form.responsavel !== original.responsavel,
    };
  }, [form, original]);
  const mudou = !!mudancas && Object.values(mudancas).some(Boolean);

  const encerrado = !!followUp.data && (!!followUp.data.completed_at || !!followUp.data.archived_at);
  const podeSalvar = !!form && mudou && !!inicio && form.titulo.trim().length > 0 && !atualizar.isPending && !encerrado;

  const salvar = async () => {
    if (!form || !mudancas || !podeSalvar || !inicio) return;
    const campos: Partial<FollowUp> = {};
    if (mudancas.titulo) campos.title = form.titulo.trim();
    if (mudancas.descricao) campos.description = form.descricao.trim() || null;
    if (mudancas.horario) campos.due_date = inicio.toISOString();
    if (mudancas.prioridade) campos.priority = form.prioridade;
    if (mudancas.responsavel) campos.assigned_to = form.responsavel || null;
    try {
      await atualizar.mutateAsync({ id: followUpId, ...campos });
      onOpenChange(false);
    } catch {
      /* a mutation avisa */
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-[560px]">
        <DialogHeader>
          <DialogTitle>Editar follow-up</DialogTitle>
          <DialogDescription>
            {leadName ? <>Follow-up de <b className="text-foreground">{leadName}</b>. O cliente não muda.</> : "O cliente não muda."}
          </DialogDescription>
        </DialogHeader>

        {followUp.isError ? (
          <p role="alert" className="py-8 text-center text-[12px] text-destructive-strong">
            Não deu para carregar este follow-up. Feche e tente de novo.
          </p>
        ) : encerrado ? (
          <p role="status" className="py-8 text-center text-[12px] text-muted-foreground">
            Este follow-up já foi concluído ou arquivado e não pode mais ser editado.
          </p>
        ) : !form ? (
          <div role="status" aria-label="Carregando" className="flex justify-center py-12 text-muted-foreground">
            <Loader2 aria-hidden className="h-5 w-5 animate-spin" />
          </div>
        ) : (
          <div className="grid gap-5">
            <div className="flex flex-col gap-2">
              <label htmlFor="followup-titulo" className={ROTULO}>Título</label>
              <Input id="followup-titulo" value={form.titulo} onChange={(e) => muda("titulo", e.target.value)} maxLength={200} />
            </div>

            <div className="grid gap-5 sm:grid-cols-[auto_1fr]">
              <div className="flex flex-col gap-2">
                <span className={ROTULO}>Dia</span>
                <div className="rounded-xl border border-border">
                  <Calendar
                    mode="single"
                    locale={ptBR}
                    selected={diaLocal(form.dia)}
                    defaultMonth={diaLocal(form.dia)}
                    onSelect={(d) => d && muda("dia", paraDia(d))}
                  />
                </div>
              </div>

              <div className="flex min-w-0 flex-col gap-4">
                <div className="flex flex-col gap-2">
                  <label htmlFor="followup-hora" className={ROTULO}>Hora</label>
                  <Input id="followup-hora" type="time" value={form.hora} onChange={(e) => muda("hora", e.target.value)} />
                </div>

                <div className="flex flex-col gap-2">
                  <span className={ROTULO}>Prioridade</span>
                  <Select value={form.prioridade} onValueChange={(v) => muda("prioridade", v as FollowUp["priority"])}>
                    <SelectTrigger aria-label="Prioridade"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {PRIORIDADES.map((p) => (
                        <SelectItem key={p.valor} value={p.valor}>{p.rotulo}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div className="flex flex-col gap-2">
                  <span className={ROTULO}>Responsável</span>
                  <Select value={form.responsavel} onValueChange={(v) => muda("responsavel", v)}>
                    <SelectTrigger aria-label="Responsável"><SelectValue placeholder="Selecionar..." /></SelectTrigger>
                    <SelectContent>
                      {membros.map((m) => (
                        <SelectItem key={m.id} value={m.id}>{m.name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
            </div>

            <div className="flex flex-col gap-2">
              <label htmlFor="followup-descricao" className={ROTULO}>
                Descrição <span className="font-normal text-muted-foreground">(opcional)</span>
              </label>
              <Textarea
                id="followup-descricao"
                value={form.descricao}
                onChange={(e) => muda("descricao", e.target.value)}
                maxLength={500}
                rows={2}
              />
            </div>
          </div>
        )}

        <DialogFooter className="items-center gap-3 sm:justify-between">
          <p className="text-[11.5px] text-muted-foreground">
            {!form || encerrado ? null : !mudou ? "Nada mudou ainda." : inicio ? (
              <>
                Para <b className="text-foreground">{format(diaLocal(form.dia), "EEE, dd 'de' MMM", { locale: ptBR })}</b> às{" "}
                <b className="text-foreground">{form.hora}</b>.
              </>
            ) : "Informe uma hora válida."}
          </p>
          <div className="flex gap-2">
            <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancelar</Button>
            <Button onClick={() => void salvar()} disabled={!podeSalvar}>
              {atualizar.isPending && <Loader2 aria-hidden className="mr-1.5 h-4 w-4 animate-spin" />}
              Salvar alterações
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
