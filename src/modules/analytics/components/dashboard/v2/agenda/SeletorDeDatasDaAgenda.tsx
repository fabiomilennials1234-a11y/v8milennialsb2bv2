import { useState } from "react";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import { CalendarRange } from "lucide-react";
import type { DateRange } from "react-day-picker";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { diaLocal, paraDia } from "@/modules/analytics/lib/agenda-contatos";
import type { IntervaloDeDias } from "@/modules/analytics/lib/agenda-unificada";

interface SeletorDeDatasDaAgendaProps {
  intervalo: IntervaloDeDias;
  onChange: (intervalo: IntervaloDeDias) => void;
}

/** `12/01/2027` — o ano só aparece quando não é o corrente, para o rótulo caber. */
function rotuloDoIntervalo({ de, ate }: IntervaloDeDias): string {
  const a = diaLocal(de);
  const b = diaLocal(ate);
  const mesmoAno = a.getFullYear() === b.getFullYear();
  const curto = (d: Date) => format(d, "dd/MM", { locale: ptBR });
  const completo = (d: Date) => format(d, "dd/MM/yyyy", { locale: ptBR });
  if (de === ate) return completo(a);
  return mesmoAno ? `${curto(a)} – ${completo(b)}` : `${completo(a)} – ${completo(b)}`;
}

/**
 * Escolha de datas da Agenda do Comando: o "primeiro e último dia" que o Hoje /
 * Semana / Mês não cobrem. Os dias são `YYYY-MM-DD` no fuso da org, o mesmo
 * formato que o resto da agenda usa; o calendário só desenha.
 *
 * Diferente do filtro de chegada de leads, aqui o futuro é permitido: a agenda
 * é, sobretudo, o que ainda vai acontecer.
 */
export function SeletorDeDatasDaAgenda({ intervalo, onChange }: SeletorDeDatasDaAgendaProps) {
  const [aberto, setAberto] = useState(false);
  const [rascunho, setRascunho] = useState<DateRange | undefined>(undefined);

  const abrir = (open: boolean) => {
    if (open) setRascunho({ from: diaLocal(intervalo.de), to: diaLocal(intervalo.ate) });
    setAberto(open);
  };
  const aplicar = () => {
    if (!rascunho?.from) return;
    // Um clique só vale um dia só.
    const fim = rascunho.to ?? rascunho.from;
    onChange({ de: paraDia(rascunho.from), ate: paraDia(fim) });
    setAberto(false);
  };

  return (
    <Popover open={aberto} onOpenChange={abrir}>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" aria-label="Escolher as datas da agenda" className="gap-1.5">
          <CalendarRange aria-hidden className="h-4 w-4" />
          <span className="tabular-nums">{rotuloDoIntervalo(intervalo)}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-auto p-0">
        <Calendar
          mode="range"
          selected={rascunho}
          onSelect={setRascunho}
          numberOfMonths={2}
          locale={ptBR}
          defaultMonth={rascunho?.from ?? new Date()}
        />
        <div className="flex justify-end gap-2 border-t border-border p-2">
          <Button variant="ghost" size="sm" onClick={() => setAberto(false)}>Cancelar</Button>
          <Button size="sm" disabled={!rascunho?.from} onClick={aplicar}>Aplicar datas</Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
