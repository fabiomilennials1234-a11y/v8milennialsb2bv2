import { Send } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

import { EtapaPill } from "./atomos";
import { plural, reais } from "../lib/formato";
import { ROTULO_BLOQUEIO, quandoAbre, renderizarMensagem } from "../lib/regua";
import type { Etapa, InadimplenteResumo } from "../lib/tipos";
import { PREVIA_DOS_TITULOS, totalDosTitulos, usePreviaMovimentoTitulos, type MovimentoDeTitulos } from "../hooks/useFluxoPorTitulo";

export function MoverTitulosDialog({
  organizationId, movimento, etapas, grupos, salvando, onFechar, onMover,
}: {
  organizationId: string | null | undefined;
  movimento: MovimentoDeTitulos;
  etapas: Etapa[];
  grupos: InadimplenteResumo[];
  salvando: boolean;
  onFechar: () => void;
  onMover: (destino: Etapa, enviar: boolean) => void;
}) {
  const [destinoId, setDestinoId] = useState(movimento.destinoInicial?.id ?? "");
  const { cliente, origem, titulos } = movimento;
  const opcoes = etapas.filter((etapa) => etapa.papel === "aberta" && etapa.id !== origem.id);
  const destino = opcoes.find((etapa) => etapa.id === destinoId);
  const titulosNoDestino = grupos.find((grupo) => grupo.id === cliente.id && grupo.etapaId === destinoId)?.grupoDeTitulos ?? [];
  const juntos = [...titulos, ...titulosNoDestino].sort((a, b) => a.vencimento.localeCompare(b.vencimento) || a.id.localeCompare(b.id));
  const previa = usePreviaMovimentoTitulos(organizationId, movimento, destino);
  const p = previa.data;
  const simulada = PREVIA_DOS_TITULOS && destino?.mensagem && renderizarMensagem(destino.mensagem, {
    nome: cliente.nome,
    empresa: "Agilsul",
    valor: totalDosTitulos(juntos),
    vencimento: juntos[0]?.vencimento,
    titulos: juntos.length,
    lista_titulos: juntos.map((titulo) => ({ numero: titulo.numero, vencimento: titulo.vencimento, valor: titulo.saldo })),
  });
  const mensagem = PREVIA_DOS_TITULOS ? simulada : p?.mensagem && renderizarMensagem(p.mensagem, p.variaveis);
  const quantos = p ? Number(p.variaveis.titulos ?? 0) : juntos.length;
  const podeEnviar = !!mensagem && !p?.bloqueio && !previa.isError;

  return (
    <Dialog open onOpenChange={(aberto) => { if (!aberto && !salvando) onFechar(); }}>
      <DialogContent overlayClassName="z-[60] bg-black/50" className="z-[60] max-h-[90dvh] overflow-y-auto sm:max-w-[520px]">
        <DialogHeader>
          <DialogTitle>{titulos.length === 1 ? "Mover título" : "Mover títulos"}</DialogTitle>
          <DialogDescription>{cliente.nome} · {reais(totalDosTitulos(titulos))} a mover</DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <div className="rounded-xl border border-border bg-sunken px-3 py-2.5">
            <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              Origem <EtapaPill nome={origem.nome} cor={origem.cor} />
            </p>
            <p className="mt-2 text-sm font-medium">{titulos.map((titulo) => titulo.numero ?? "Sem número").join(", ")}</p>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="etapa-do-titulo">Etapa de destino</Label>
            <Select value={destinoId} onValueChange={setDestinoId} disabled={salvando}>
              <SelectTrigger id="etapa-do-titulo"><SelectValue placeholder="Escolher etapa" /></SelectTrigger>
              <SelectContent className="z-[70]">
                {opcoes.map((etapa) => <SelectItem key={etapa.id} value={etapa.id}>{etapa.nome}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>

          {destino?.mensagem && (
            <section aria-label="Prévia da mensagem" className="rounded-xl border border-border bg-sunken p-3">
              <p className="mb-2 text-xs font-semibold text-muted-foreground">
                {PREVIA_DOS_TITULOS ? "Uma mensagem simulada" : "Uma mensagem pelo WhatsApp da cobrança"}
                {mensagem && ` · ${plural(quantos, "título", "títulos")} na etapa de destino`}
              </p>
              {mensagem && <p className="whitespace-pre-wrap break-words rounded-xl bg-card px-3 py-2 text-sm leading-relaxed">{mensagem}</p>}
              {previa.isLoading && <p className="text-sm text-muted-foreground">Carregando a mensagem…</p>}
              {previa.isError && <p role="alert" className="text-sm text-destructive">Não foi possível montar a mensagem agora.</p>}
              {p?.bloqueio && <p className="mt-2 text-sm text-warning-strong">{ROTULO_BLOQUEIO[p.bloqueio]}</p>}
              {p && podeEnviar && (!p.naJanela || p.tetoAtingido) && (
                <p className="mt-2 text-sm text-muted-foreground">
                  {p.tetoAtingido ? "O limite de hoje foi atingido. O envio fica na fila." : `Envio na próxima janela: ${quandoAbre(p.proximaJanela)}.`}
                </p>
              )}
            </section>
          )}
        </div>

        <DialogFooter className="gap-2 sm:justify-between">
          <Button type="button" variant="ghost" onClick={onFechar} disabled={salvando}>Cancelar</Button>
          <div className="flex flex-col-reverse gap-2 sm:flex-row">
            <Button type="button" variant={destino?.mensagem ? "secondary" : "default"} disabled={!destino || salvando}
              onClick={() => { if (destino) onMover(destino, false); }}>
              {destino?.mensagem ? "Só mover" : "Mover"}
            </Button>
            {destino?.mensagem && (
              <Button type="button" disabled={salvando || !podeEnviar} onClick={() => onMover(destino, true)}>
                <Send /> {PREVIA_DOS_TITULOS ? "Mover e simular envio" : "Mover e enviar"}
              </Button>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
