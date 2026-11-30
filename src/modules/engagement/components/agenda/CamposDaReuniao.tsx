import { Lock } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { SEM_FUNIL, type OpcaoDeDuracao } from "@/modules/engagement/lib/agendamento-form";

const ROTULO = "text-[12px] font-semibold";
const CHIP_ATIVO = "border-primary/60 bg-primary-soft text-primary-soft-foreground";
const CHIP_INATIVO = "border-border text-muted-foreground hover:border-foreground/20 hover:text-foreground";

export interface MembroParticipante {
  id: string;
  name: string;
  /** Participa, mas não está mais na equipe ativa: aparece para poder sair. */
  foraDaEquipe?: boolean;
}

interface CamposDaReuniaoProps {
  hora: string;
  onHora: (hora: string) => void;
  duracao: string;
  onDuracao: (duracao: string) => void;
  duracoes: OpcaoDeDuracao[];
  funil: string;
  onFunil: (funil: string) => void;
  funis: Array<{ id: string; name: string }>;
  /** Por que o funil não muda aqui (reunião ligada a um negócio). `null` = muda. */
  funilTravado?: string | null;
  membros: MembroParticipante[];
  participantes: string[];
  onParticipantes: (ids: string[]) => void;
}

/**
 * Hora, duração, funil e participantes de uma reunião — os campos que a
 * reunião soma ao próximo contato. Mesmo bloco ao criar e ao editar.
 */
export function CamposDaReuniao({
  hora,
  onHora,
  duracao,
  onDuracao,
  duracoes,
  funil,
  onFunil,
  funis,
  funilTravado = null,
  membros,
  participantes,
  onParticipantes,
}: CamposDaReuniaoProps) {
  return (
    <>
      <div className="grid grid-cols-2 gap-3">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="agendamento-hora" className={ROTULO}>Hora</label>
          <Input id="agendamento-hora" type="time" value={hora} onChange={(e) => onHora(e.target.value)} />
        </div>
        <div className="flex flex-col gap-1.5">
          <span className={ROTULO}>Duração</span>
          <Select value={duracao} onValueChange={onDuracao}>
            <SelectTrigger aria-label="Duração"><SelectValue /></SelectTrigger>
            <SelectContent>
              {duracoes.map((d) => <SelectItem key={d.value} value={d.value}>{d.label}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <span className={ROTULO}>Funil <span className="font-normal text-muted-foreground">(opcional)</span></span>
        <Select value={funil} onValueChange={onFunil} disabled={!!funilTravado}>
          <SelectTrigger aria-label="Funil"><SelectValue placeholder="Nenhum funil" /></SelectTrigger>
          <SelectContent>
            <SelectItem value={SEM_FUNIL}>Nenhum funil</SelectItem>
            {funis.map((f) => <SelectItem key={f.id} value={f.id}>{f.name}</SelectItem>)}
          </SelectContent>
        </Select>
        {funilTravado && (
          <p className="flex items-center gap-1.5 text-[11.5px] text-muted-foreground">
            <Lock aria-hidden className="h-3 w-3 shrink-0" /> {funilTravado}
          </p>
        )}
      </div>

      {membros.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <span className={ROTULO}>Participantes <span className="font-normal text-muted-foreground">(opcional)</span></span>
          <div className="flex flex-wrap gap-1.5">
            {membros.map((m) => {
              const ativo = participantes.includes(m.id);
              return (
                <button
                  key={m.id}
                  type="button"
                  aria-pressed={ativo}
                  title={m.foraDaEquipe ? "Não está mais na equipe" : undefined}
                  onClick={() => onParticipantes(ativo ? participantes.filter((x) => x !== m.id) : [...participantes, m.id])}
                  className={cn(
                    "rounded-full border px-2.5 py-1 text-[11px] font-semibold transition-all",
                    ativo ? CHIP_ATIVO : CHIP_INATIVO,
                    m.foraDaEquipe && "border-dashed",
                  )}
                >
                  {m.name}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </>
  );
}
