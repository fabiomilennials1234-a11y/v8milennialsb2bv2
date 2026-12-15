/**
 * Janela de um card SOB MEDIDA — mesma moldura das janelas de métrica, corpo
 * vindo do registry.
 *
 * A moldura é `StudioWindowFrame`, compartilhada com `MetricWindow`: arrastar,
 * redimensionar, selecionar e remover se comportam igual, porque é literalmente
 * o mesmo código. Se fossem duas implementações, a segunda envelheceria.
 *
 * O que este card NÃO tem, de propósito: seletor de gráfico e de corte. Eles só
 * fazem sentido quando o conteúdo é uma medida do motor — um pódio de
 * vendedores não vira "linha" nem "pizza". Oferecer o controle e ignorá-lo
 * seria pior que não oferecer.
 */

import { cn } from "@/lib/utils";
import { StudioWindowFrame } from "./StudioWindowFrame";
import { AvisoSemFiltroDeVendedor } from "./AvisoSemFiltroDeVendedor";
import { useVendedorFiltro } from "@/modules/analytics/hooks/useVendedorFiltro";
import { resolveFixedCard } from "@/modules/analytics/lib/metrics-studio-fixed-cards";
import type { StudioWindow } from "@/modules/analytics/lib/metrics-studio-window";
import type { FixedCardContext } from "@/modules/analytics/lib/metrics-studio-fixed-card-contract";

interface FixedWindowProps {
  win: StudioWindow;
  context: FixedCardContext;
  podeVerPorPessoa: boolean;
  editavel: boolean;
  selected: boolean;
  canvas: { width: number; height: number };
  onSelect: (id: string) => void;
  onMove: (id: string, x: number, y: number) => void;
  onResize: (id: string, w: number, h: number) => void;
  onRemove: (id: string) => void;
}

export function FixedWindow({
  win,
  context,
  podeVerPorPessoa,
  editavel,
  selected,
  canvas,
  onSelect,
  onMove,
  onResize,
  onRemove,
}: FixedWindowProps) {
  const card = resolveFixedCard(win.fixo);
  const vendedorId = useVendedorFiltro();

  // Chave desconhecida — painel gravado por versão mais nova, ou card retirado
  // do registry. Não desenha, não estoura. Mesmo tratamento que o canvas já dá
  // a métrica que sumiu do catálogo: a ausência de UM card não pode derrubar o
  // painel inteiro.
  if (!card) return null;

  const Corpo = card.render;

  return (
    <StudioWindowFrame
      win={win}
      ariaLabel={card.label}
      titulo={card.label}
      subtitulo={card.descricao}
      editavel={editavel}
      selected={selected}
      canvas={canvas}
      onSelect={onSelect}
      onMove={onMove}
      onResize={onResize}
      onRemove={onRemove}
      semMoldura={card.semMoldura}
    >
      {/* `min-h-0` é o que impede o corpo de empurrar a moldura: sem ele, um
          card com conteúdo alto estoura a altura que o usuário escolheu.
          Sem moldura em Visualização a área de rolagem transborda a janela
          pelo respiro exato da sombra (e do levantar no hover) dos cartões
          dele — rola quando aperta, mas não corta a sombra. Sem moldura não
          há borda dizendo "tem mais embaixo": o esmaecido no pé faz esse papel. */}
      <div className={cn(
        "min-h-0 flex-1 overflow-auto",
        card.semMoldura && !editavel && "-mx-3 -mb-5 -mt-1 px-3 pb-5 pt-1 [mask-image:linear-gradient(to_bottom,black_calc(100%-24px),transparent)]",
      )}>
        {card.requiresPerformance && !podeVerPorPessoa
          ? <p className="py-4 text-[13px] text-muted-foreground">Você não tem permissão para ver a performance da equipe.</p>
          : <>
            {vendedorId !== null && !card.filtraPorVendedor && <div className="pb-1.5"><AvisoSemFiltroDeVendedor /></div>}
            <Corpo {...context} />
          </>}
      </div>
    </StudioWindowFrame>
  );
}
