import { Users } from "lucide-react";

/**
 * Selo dos cards que não sabem recortar por vendedor. Com um vendedor
 * escolhido, o número continua sendo o da organização — e a tela precisa dizer
 * isso na cara do card, não num rodapé.
 */
export function AvisoSemFiltroDeVendedor() {
  return (
    <p
      role="note"
      className="inline-flex w-fit items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[10.5px] font-semibold text-muted-foreground"
      title="Este indicador não é calculado por vendedor; o número é da organização inteira."
    >
      <Users className="h-3 w-3" aria-hidden />
      Organização inteira
    </p>
  );
}
