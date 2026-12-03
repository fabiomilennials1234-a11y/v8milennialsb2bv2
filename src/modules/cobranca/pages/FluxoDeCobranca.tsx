/**
 * Cobrança · Fluxo de Cobrança — o kanban dos casos (ADR-0040).
 *
 * Parece um funil, mas não é: as etapas são da cobrança, o card é um caso (um
 * por inadimplente) e a faixa de números lê só as tabelas da cobrança. Nada
 * daqui entra em funis de venda, conversão, comissão ou Estúdio de Métricas.
 *
 * As colunas são a régua: "N dias de atraso" recebe o caso sozinho. Soltar um
 * card numa coluna que manda mensagem pergunta antes ("Mover e enviar").
 */
import { useQueryClient } from "@tanstack/react-query";
import { Lock, Plus, Search } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import { toast } from "sonner";

import { DeltaChip } from "@/components/ui/bento";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { PageHeader } from "@/components/ui/page-header";
import { useOrganization, useTeamMembers } from "@/modules/identity";
import { useFeatureFlag } from "@/modules/platform";
import { FilterChip } from "@/shared/components/FilterChip";
import { notifyError } from "@/shared/errors";
import { cn } from "@/lib/utils";

import { recusaDaCobranca } from "../lib/erros";
import { plural, reaisCompacto } from "../lib/formato";
import { ROTULO_BLOQUEIO, type ResultadoDoEnvioManual } from "../lib/regua";
import type { Etapa, InadimplenteResumo, TituloSaldo } from "../lib/tipos";
import { CHAVE_COBRANCA, type CasoEncerrado, useCasosAbertos, useCasosEncerrados, useEtapas, useMetricas } from "../hooks/useCobrancaDados";
import { useCobrancaAcesso } from "../hooks/useCobrancaAcesso";
import { useMoverCaso } from "../hooks/useCobrancaMutacoes";
import { CobrancaTabs } from "../components/CobrancaTabs";
import { ConfirmarDialog, InadimplenteDialog } from "../components/dialogos";
import { PagamentoDialog } from "../components/PagamentoDialog";
import { FluxoQuadro } from "../components/FluxoQuadro";
import { InadimplenteGaveta } from "../components/InadimplenteGaveta";
import { MoverEEnviarDialog } from "../components/MoverEEnviarDialog";
import { MoverTitulosDialog } from "../components/MoverTitulosDialog";
import { FLAG_FLUXO_POR_TITULO, PREVIA_DOS_TITULOS, agruparTitulosPorEtapa, useMoverTitulosDoFluxo, useTitulosDoFluxo, type MovimentoDeTitulos } from "../hooks/useFluxoPorTitulo";

/** O que dizer depois de "Mover e enviar", pelo que o banco devolveu. */
function avisarEnvio(envio: ResultadoDoEnvioManual, movido = "Card movido.") {
  if (envio === "na_fila") return toast.success(`${movido} A mensagem está na fila da régua.`);
  if (envio === "ja_enviado_hoje") return toast(`${movido} ${ROTULO_BLOQUEIO[envio]}`);
  if (envio) return toast.warning(`${movido} ${ROTULO_BLOQUEIO[envio]}`);
}

function Celula({ rotulo, valor, nota }: { rotulo: string; valor: ReactNode; nota: ReactNode }) {
  return (
    <div className="min-w-0 flex-1 border-t border-tinta-line/70 px-4 py-3 even:border-l sm:border-l sm:border-t-0">
      {/* No 2×2 do celular a coluna é estreita: rótulo e nota quebram em vez de cortar. */}
      <p className="text-xs font-semibold text-tinta-muted sm:truncate">{rotulo}</p>
      <p className="mt-1 truncate text-[22px] font-extrabold tabular-nums tracking-[-0.04em]">{valor}</p>
      <div className="mt-0.5 text-[11.5px] text-tinta-muted sm:truncate">{nota}</div>
    </div>
  );
}

export default function FluxoDeCobranca() {
  const { podeEditar } = useCobrancaAcesso();
  const { organizationId } = useOrganization();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const [busca, setBusca] = useState("");
  const [responsavel, setResponsavel] = useState<string | null>(null);
  const [novo, setNovo] = useState(false);
  const [pendente, setPendente] = useState<null | { caso: InadimplenteResumo; destino: Etapa }>(null);
  const [comMensagem, setComMensagem] = useState<null | { caso: InadimplenteResumo; destino: Etapa }>(null);
  const [movimento, setMovimento] = useState<MovimentoDeTitulos | null>(null);

  const { data: etapas = [] } = useEtapas();
  const { data: casos = [], isLoading } = useCasosAbertos();
  const { data: encerrados = [] } = useCasosEncerrados();
  const { data: m } = useMetricas();
  const { data: membros = [] } = useTeamMembers();
  const mover = useMoverCaso();
  const flagFluxo = useFeatureFlag(FLAG_FLUXO_POR_TITULO);
  const fluxoPorTitulo = PREVIA_DOS_TITULOS || flagFluxo.enabled;
  const titulosDoFluxo = useTitulosDoFluxo(organizationId, fluxoPorTitulo);
  const moverTitulos = useMoverTitulosDoFluxo(organizationId);
  const cartoes = useMemo(() => fluxoPorTitulo
    ? agruparTitulosPorEtapa(casos, etapas, titulosDoFluxo.data ?? [])
    : casos, [fluxoPorTitulo, casos, etapas, titulosDoFluxo.data]);

  const aberto = params.get("inadimplente");
  const abrir = (id: string) =>
    setParams((p) => {
      const n = new URLSearchParams(p);
      n.set("inadimplente", id);
      return n;
    });
  const fecharFicha = () =>
    setParams((p) => {
      const n = new URLSearchParams(p);
      n.delete("inadimplente");
      return n;
    }, { replace: true });

  const visiveis = useMemo(() => {
    const t = busca.trim().toLowerCase();
    return cartoes.filter(
      (c) =>
        (!t || c.nome.toLowerCase().includes(t) || (c.documento ?? "").includes(t.replace(/\D/g, "") || "§")) &&
        (!responsavel || (responsavel === "sem" ? !c.responsavelId : c.responsavelId === responsavel)),
    );
  }, [cartoes, busca, responsavel]);

  const clienteAberto = fluxoPorTitulo ? casos.find((caso) => caso.id === aberto) : undefined;
  const etapasPorTitulo = new Map<string, Etapa>();
  if (clienteAberto) {
    for (const grupo of cartoes.filter((cartao) => cartao.id === aberto)) {
      const etapa = etapas.find((item) => item.id === grupo.etapaId);
      if (etapa) grupo.grupoDeTitulos?.forEach((titulo) => etapasPorTitulo.set(titulo.id, etapa));
    }
  }

  // Move já na tela; se o banco recusar, o refetch devolve o card ao lugar.
  const moverOtimista = (caso: InadimplenteResumo, destino: Etapa, enviar = false) => {
    const chave = [CHAVE_COBRANCA, organizationId, "quadro"];
    qc.setQueryData<InadimplenteResumo[]>(chave, (lista) =>
      (lista ?? []).map((c) =>
        c.casoId === caso.casoId ? { ...c, etapaId: destino.id, etapaNome: destino.nome, etapaCor: destino.cor } : c,
      ),
    );
    mover.mutate(
      { casoId: caso.casoId as string, etapaId: destino.id, enviar },
      {
        onSuccess: (envio) => {
          if (enviar) avisarEnvio(envio);
        },
        onError: (err) =>
          notifyError(err, {
            fallback: "Não foi possível mover o caso.",
            message: recusaDaCobranca(err as { code?: string; message?: string }),
            context: { feature: "cobranca" },
          }),
      },
    );
  };

  const soltar = (caso: InadimplenteResumo, destino: Etapa, titulo?: TituloSaldo) => {
    if (!podeEditar) return;
    if (caso.grupoDeTitulos) {
      const origem = etapas.find((etapa) => etapa.id === caso.etapaId);
      if (origem && destino.papel === "aberta") {
        setMovimento({ cliente: caso, origem, titulos: titulo ? [titulo] : caso.grupoDeTitulos, destinoInicial: destino });
      } else if (!titulo && !PREVIA_DOS_TITULOS) {
        const casoInteiro = casos.find((item) => item.casoId === caso.casoId);
        if (casoInteiro) setPendente({ caso: casoInteiro, destino });
      } else if (titulo && !PREVIA_DOS_TITULOS) {
        toast.info("Para encerrar a cobrança, mova o cartão do cliente.");
      }
      return;
    }
    // Coluna que manda mensagem: pergunta antes, com a prévia.
    if (destino.papel === "aberta" && destino.mensagem) return setComMensagem({ caso, destino });
    if (destino.papel === "aberta") return moverOtimista(caso, destino);
    // Recuperado sem saldo é só mover; com saldo, a tela pede o pagamento.
    if (destino.papel === "recuperado" && caso.saldoAberto <= 0) return moverOtimista(caso, destino);
    setPendente({ caso, destino });
  };

  // Recuperado por engano: o banco reabre o caso na coluna escolhida.
  const reabrir = (encerrado: CasoEncerrado, destino: Etapa) => {
    if (!podeEditar) return;
    mover.mutate(
      { casoId: encerrado.casoId, etapaId: destino.id },
      {
        onSuccess: () => toast.success(`${encerrado.nome} voltou para ${destino.nome}.`),
        onError: (err) =>
          notifyError(err, {
            fallback: "Não foi possível reabrir o caso.",
            message: recusaDaCobranca(err as { code?: string; message?: string }),
            context: { feature: "cobranca" },
          }),
      },
    );
  };

  const delta =
    m && m.recuperadoMesAnterior > 0 ? ((m.recuperadoMes - m.recuperadoMesAnterior) / m.recuperadoMesAnterior) * 100 : undefined;
  const membrosAtivos = membros.filter((x) => x.is_active !== false && x.id);

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="Cobrança"
        title="Fluxo de Cobrança"
        subtitle={fluxoPorTitulo
          ? "Arraste a linha cinza para mover um título ou o cartão para mover o grupo."
          : "Um caso por inadimplente, da primeira cobrança ao desfecho. As métricas daqui não entram nos funis de venda."}
        actions={
          podeEditar ? (
            <Button onClick={() => setNovo(true)}>
              <Plus />
              Novo inadimplente
            </Button>
          ) : undefined
        }
        tabs={<CobrancaTabs ativa="fluxo" abertos={m?.casosAbertos} />}
      />

      {PREVIA_DOS_TITULOS && (
        <p className="rounded-xl border border-border bg-card px-3 py-2 text-xs text-muted-foreground">
          Prévia local da Agilsul · Dados fictícios · Envios simulados
        </p>
      )}

      <section
        aria-label="Métricas do fluxo"
        className="flex flex-col rounded-card bg-tinta p-1.5 text-tinta-foreground shadow-relevo-tinta sm:flex-row"
      >
        <div className="flex w-full shrink-0 flex-col justify-center gap-1.5 px-4 py-3 sm:w-[220px]">
          <p className="text-[13px] font-extrabold">Métricas do fluxo</p>
          <p className="flex items-start gap-1.5 text-[11.5px] leading-snug text-tinta-muted">
            <Lock className="mt-0.5 size-3 shrink-0" aria-hidden />
            Isoladas: não somam em funis, conversão nem Estúdio de Métricas.
          </p>
        </div>
        {/* Celular: 2×2. Do sm para cima o invólucro some e as células voltam à faixa. */}
        <div className="grid grid-cols-2 sm:contents">
          <Celula
            rotulo="Em aberto no fluxo"
            valor={m ? reaisCompacto(m.emAberto) : "·"}
            nota={m ? `${plural(m.casosAbertos, "caso", "casos")} · ${plural(m.titulosAbertos, "título", "títulos")}` : " "}
          />
          <Celula
            rotulo="Recuperado no mês"
            valor={m ? reaisCompacto(m.recuperadoMes) : "·"}
            nota={delta !== undefined ? <DeltaChip value={delta} label="vs mês anterior" className="text-[11px]" /> : m ? plural(m.recuperadosMes, "caso quitado", "casos quitados") : " "}
          />
          <Celula
            rotulo="Acordos e promessas ativos"
            valor={m ? reaisCompacto(m.acordosAtivosValor) : "·"}
            nota={m ? `${plural(m.acordosAtivos, "compromisso", "compromissos")} · ${plural(m.quebrasMes, "quebra", "quebras")} no mês` : " "}
          />
          <Celula
            rotulo="Tempo até pagar"
            valor={m?.diasAtePagarMediana != null ? plural(Math.round(m.diasAtePagarMediana), "dia", "dias") : "—"}
            nota="mediana do vencimento ao pagamento"
          />
        </div>
      </section>

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-full sm:w-[300px]">
          <Search className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input
            placeholder="Buscar inadimplente ou CPF/CNPJ…"
            value={busca}
            onChange={(e) => setBusca(e.target.value)}
            className="h-[34px] rounded-full pl-10 shadow-relevo"
            aria-label="Buscar no quadro"
          />
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <FilterChip caret active={!!responsavel}>
              {responsavel === "sem"
                ? "Sem responsável"
                : responsavel
                  ? `Responsável: ${membrosAtivos.find((x) => x.id === responsavel)?.name ?? ""}`
                  : "Responsável"}
            </FilterChip>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="max-h-80 w-56 overflow-y-auto">
            <DropdownMenuRadioGroup value={responsavel ?? "todos"} onValueChange={(v) => setResponsavel(v === "todos" ? null : v)}>
              <DropdownMenuRadioItem value="todos">Todos</DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="sem">Sem responsável</DropdownMenuRadioItem>
              {membrosAtivos.length > 0 && <DropdownMenuSeparator />}
              {membrosAtivos.map((x) => (
                <DropdownMenuRadioItem key={x.id} value={x.id}>
                  {x.name}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        {!podeEditar && <span className="text-xs text-muted-foreground">Somente leitura</span>}
      </div>

      <div className={cn("transition-opacity", (isLoading || titulosDoFluxo.isLoading) && "opacity-60")}>
        {fluxoPorTitulo && titulosDoFluxo.isError && (
          <div className="mb-3 flex items-center gap-2" role="alert">
            <span className="text-sm text-destructive">Não foi possível carregar os títulos do fluxo.</span>
            <Button variant="outline" size="sm" onClick={() => void titulosDoFluxo.refetch()}>Tentar novamente</Button>
          </div>
        )}
        <FluxoQuadro
          etapas={etapas}
          casos={visiveis}
          encerrados={encerrados}
          onAbrir={abrir}
          onSoltar={soltar}
          onReabrir={reabrir}
          podeArrastar={podeEditar && !flagFluxo.isLoading && !(fluxoPorTitulo && titulosDoFluxo.isError)}
          somenteEtapasAbertas={PREVIA_DOS_TITULOS}
        />
      </div>

      <InadimplenteGaveta
        inadimplenteId={aberto}
        onFechar={fecharFicha}
        etapas={etapas}
        podeEditar={podeEditar}
        acoesDosTitulos={clienteAberto ? {
          etapasPorTitulo,
          onMover: (titulo, origem) => setMovimento({ cliente: clienteAberto, origem, titulos: [titulo] }),
        } : undefined}
      />
      <InadimplenteDialog aberto={novo} onFechar={() => setNovo(false)} onSalvo={abrir} />

      {movimento && (
        <MoverTitulosDialog
          organizationId={organizationId}
          movimento={movimento}
          etapas={etapas}
          grupos={cartoes}
          salvando={moverTitulos.isPending}
          onFechar={() => setMovimento(null)}
          onMover={(destino, enviar) => moverTitulos.mutate({ movimento, destino, enviar }, {
            onSuccess: ({ envio_simulado, envio }) => {
              setMovimento(null);
              if (envio) avisarEnvio(envio, "Movimentação concluída.");
              else toast.success(envio_simulado ? "Movimentação concluída. Envio simulado." : "Movimentação concluída.");
            },
            onError: (err) => notifyError(err, {
              fallback: "Não foi possível mover os títulos.",
              message: recusaDaCobranca(err as { code?: string; message?: string }),
              context: { feature: "cobranca" },
            }),
          })}
        />
      )}
      {comMensagem && (
        <MoverEEnviarDialog
          key={`${comMensagem.caso.casoId}:${comMensagem.destino.id}`}
          caso={comMensagem.caso}
          destino={comMensagem.destino}
          onFechar={() => setComMensagem(null)}
          onMover={(enviar) => {
            moverOtimista(comMensagem.caso, comMensagem.destino, enviar);
            setComMensagem(null);
          }}
        />
      )}
      {/* Soltar em Recuperado: com saldo, a baixa é o pagamento (o banco recusa o mover). */}
      {pendente?.destino.papel === "recuperado" && pendente.caso.saldoAberto > 0 && (
        <PagamentoDialog aberto onFechar={() => setPendente(null)} caso={pendente.caso} />
      )}
      {pendente && (pendente.destino.papel === "perdido" || pendente.destino.papel === "cancelado") && (
        <ConfirmarDialog
          aberto
          onFechar={() => setPendente(null)}
          titulo={pendente.destino.papel === "perdido" ? `Baixar ${pendente.caso.nome} como perda?` : `Cancelar a cobrança de ${pendente.caso.nome}?`}
          descricao={
            pendente.destino.papel === "perdido"
              ? "Os títulos em aberto saem do saldo como perda e o caso fecha. Fica registrado no histórico; uma dívida nova abre outro caso."
              : "Para contestação procedente ou cobrança indevida: os títulos em aberto são cancelados e o caso fecha."
          }
          rotuloConfirmar={pendente.destino.papel === "perdido" ? "Baixar como perda" : "Cancelar cobrança"}
          perigoso
          confirmando={mover.isPending}
          onConfirmar={() =>
            mover.mutate(
              { casoId: pendente.caso.casoId as string, etapaId: pendente.destino.id },
              {
                onSuccess: () => {
                  toast.success("Caso encerrado.");
                  setPendente(null);
                },
                onError: (err) =>
                  notifyError(err, {
                    fallback: "Não foi possível encerrar o caso.",
                    message: recusaDaCobranca(err as { code?: string; message?: string }),
                    context: { feature: "cobranca" },
                  }),
              },
            )
          }
        />
      )}
    </div>
  );
}
