import { UserRound } from "lucide-react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

/** Radix proíbe `value=""`; este sentinela é a "equipe inteira". */
const TODOS = "__todos__";

interface VendedorSelectProps {
  vendedorId: string | null;
  membros: ReadonlyArray<{ id: string; name: string }>;
  onChange: (vendedorId: string | null) => void;
}

/**
 * Filtro de vendedor da barra do Estúdio. Só a seleção — o que cada card faz
 * com ela vive em `metrics-studio-vendedor`.
 */
export function VendedorSelect({ vendedorId, membros, onChange }: VendedorSelectProps) {
  const ativo = vendedorId !== null;
  return (
    <Select value={vendedorId ?? TODOS} onValueChange={(v) => onChange(v === TODOS ? null : v)}>
      <SelectTrigger
        aria-label="Filtrar as métricas por vendedor"
        className={`h-8 w-auto min-w-[168px] gap-1.5 rounded-full text-xs font-semibold ${ativo ? "border-primary/60 bg-primary-soft text-primary-soft-foreground" : ""}`}
      >
        <UserRound className="h-3.5 w-3.5 shrink-0 opacity-70" aria-hidden />
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={TODOS}>Todos os vendedores</SelectItem>
        {membros.map((m) => <SelectItem key={m.id} value={m.id}>{m.name}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}
