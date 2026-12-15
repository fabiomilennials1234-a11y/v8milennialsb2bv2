import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { CalendarClock, Check, MessageCircle, Pencil, Plus, Search, TriangleAlert, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { formatPhoneBR } from "@/shared/format/phone";
import { AbrirConversaButton } from "@/modules/communication/components/chat/AbrirConversaButton";
import { CreateMeetingDialog, EditMeetingDialog, useUpdateMeeting, type EdicaoDeAgendamento } from "@/modules/engagement";
import { OPCOES_VISAO_AGENDA, useEscopoAgenda } from "@/modules/analytics/hooks/useEscopoAgenda";
import { useConcluirAgendaContato, useEditarAgendaContato, useMarcarAgendaContato } from "@/modules/analytics/hooks/useAgendaContatos";
import { useAgendaUnificada, type ClienteDaAgenda, type ContatoDaReuniao } from "@/modules/analytics/hooks/useAgendaUnificada";
import { dataComSemana, distanciaRelativa } from "@/modules/analytics/lib/agenda-contatos";
import {
  OPCOES_PERIODO,
  TOM_ATRASADO,
  TOM_TIPO,
  comparecimentoDaReuniao,
  contarAtrasados,
  contarPorTipo,
  filtrarPorBusca,
  filtrarPorTipo,
  intervaloInicialPersonalizado,
  type FiltroTipo,
  type IntervaloDeDias,
  type ItemAgenda,
  type Periodo,
  type TipoItem,
} from "@/modules/analytics/lib/agenda-unificada";
import { ComandoCard } from "../ComandoCard";
import { AcoesDaFalha } from "./AcoesDaFalha";
import { AgendaDataPill } from "./AgendaDataPill";
import { SeletorDeDatasDaAgenda } from "./SeletorDeDatasDaAgenda";
import { ListaSemAgenda } from "./ListaSemAgenda";

type Visao = "agenda" | "sem";
const OPCOES_VISAO: ReadonlyArray<{ value: Visao; label: string }> = [
  { value: "agenda", label: "Agenda" },
  { value: "sem", label: "Sem agenda" },
];

const TIPOS: TipoItem[] = ["reuniao", "mensagem", "contato"];
const PLURAL: Record<TipoItem, string> = { reuniao: "Reuniões", mensagem: "Mensagens", contato: "Contatos" };
const VAZIO_POR_PERIODO: Record<Periodo, string> = {
  hoje: "Nada agendado para hoje",
  semana: "Nada agendado nesta semana",
  mes: "Nada agendado neste mês",
  personalizado: "Nada agendado nessas datas",
};

interface CardAgendaUnificadaProps {
  periodo: Periodo;
  onPeriodo: (p: Periodo) => void;
  tipo: FiltroTipo;
  onTipo: (t: FiltroTipo) => void;
  /** Dias do período "Datas". Sem eles (ou sem `onIntervalo`) vale o inicial. */
  intervalo?: IntervaloDeDias | null;
  onIntervalo?: (i: IntervaloDeDias) => void;
}

/**
 * Agenda do Comando como máscara de TODOS os agendamentos (flag
 * `agenda_unificada`): reunião em amarelo, mensagem agendada em azul e o
 * próximo contato em neutro, no período Hoje / Semana / Mês / Datas. O próximo contato
 * fecha pelo X; toda reunião traz o par compareceu / não compareceu
 * (`comparecimentoDaReuniao`); mensagem se gerencia onde sempre se gerenciou.
 */
export function CardAgendaUnificada({ periodo, onPeriodo, tipo, onTipo, intervalo, onIntervalo }: CardAgendaUnificadaProps) {
  const navigate = useNavigate();
  const escopo = useEscopoAgenda();
  // O "Datas" abre no intervalo inicial; quem não controla o estado de fora
  // (testes, usos antigos) o guarda aqui.
  const [intervaloLocal, setIntervaloLocal] = useState<IntervaloDeDias | null>(null);
  const agenda = useAgendaUnificada(periodo, intervalo ?? intervaloLocal);
  const intervaloAtual = intervalo ?? intervaloLocal ?? intervaloInicialPersonalizado(agenda.hoje);
  const mudarIntervalo = (i: IntervaloDeDias) => (onIntervalo ?? setIntervaloLocal)(i);
  const [busca, setBusca] = useState("");
  // "Agenda" lista o que existe; "Sem agenda" lista os clientes sem nenhum próximo passo.
  const [visao, setVisao] = useState<Visao>("agenda");
  const semAgenda = visao === "sem";
  const [novoParaLead, setNovoParaLead] = useState<{ id: string; nome: string } | null>(null);
  const marcar = useMarcarAgendaContato();
  const concluir = useConcluirAgendaContato();
  const atualizarReuniao = useUpdateMeeting();
  const editarContato = useEditarAgendaContato();
  const [novaAberta, setNovaAberta] = useState(false);
  const [editando, setEditando] = useState<EdicaoDeAgendamento | null>(null);

  const contagem = useMemo(() => contarPorTipo(agenda.itens), [agenda.itens]);
  const visiveis = useMemo(
    () =>
      filtrarPorBusca(filtrarPorTipo(agenda.itens, tipo), busca, (i) => {
        const c = i.contato;
        const cl = i.leadId ? agenda.clientes.get(i.leadId) : undefined;
        return [
          c?.lead_erp_code ?? cl?.erpCode,
          c?.contato_telefone ?? c?.lead_phone ?? cl?.phone,
          c?.lead_cidade ?? cl?.cidade,
          c?.lead_uf ?? cl?.uf,
          c?.erp_representante ?? cl?.representante,
        ];
      }),
    [agenda.itens, agenda.clientes, tipo, busca],
  );
  const atrasados = useMemo(() => contarAtrasados(agenda.itens), [agenda.itens]);
  const ocupadaId =
    (concluir.isPending && concluir.variables?.id && `contato:${concluir.variables.id}`) ||
    (atualizarReuniao.isPending && atualizarReuniao.variables?.id && `meeting:${atualizarReuniao.variables.id}`) ||    (marcar.isPending && agenda.itens.find((i) => i.contato?.lead_id === marcar.variables?.leadId)?.chave) ||
    null;

  const opcoesTipo = [
    { value: "todos", label: `Todos ${contagem.todos}` },
    ...TIPOS.map((t) => ({ value: t, label: `${PLURAL[t]} ${contagem[t]}` })),
  ];

  return (
    <>
      <ComandoCard
        icon={CalendarClock}
        title={semAgenda ? "Clientes sem agenda" : "Agenda"}
        count={semAgenda ? undefined : agenda.itens.length}
        tone={!semAgenda && atrasados > 0 ? "urgent" : "default"}
        scopeHint={escopo.vendoEquipe ? "Equipe" : undefined}
        headerActions={
          <>
            <SegmentedControl
              label="O que mostrar"
              options={OPCOES_VISAO.map((o) => ({ ...o }))}
              value={visao}
              onValueChange={(v) => setVisao(v === "sem" ? "sem" : "agenda")}
            />
            {!semAgenda && (
              <SegmentedControl
                label="Período da agenda"
                options={OPCOES_PERIODO.map((o) => ({ ...o }))}
                value={periodo}
                onValueChange={(v) => onPeriodo(v as Periodo)}
              />
            )}
            {!semAgenda && periodo === "personalizado" && <SeletorDeDatasDaAgenda intervalo={intervaloAtual} onChange={mudarIntervalo} />}
            {escopo.podeAlternar && (
              <SegmentedControl
                label="Ver agendas"
                options={[...OPCOES_VISAO_AGENDA]}
                value={escopo.visao}
                onValueChange={(v) => escopo.setVisao(v === "meu" ? "meu" : "todos")}
              />
            )}
            <Button size="sm" onClick={() => setNovaAberta(true)}>
              <Plus aria-hidden className="mr-1 h-4 w-4" /> Nova agenda
            </Button>
          </>
        }
        isLoading={!semAgenda && agenda.isLoading}
        isError={!semAgenda && agenda.isError}
        onRetry={agenda.refetch}
        isEmpty={false}
        notice={
          <div className="flex flex-wrap items-center gap-2 px-5 pb-3">
            {!semAgenda && (
              <SegmentedControl
                label="Filtrar por tipo"
                options={opcoesTipo}
                value={tipo}
                onValueChange={(v) => onTipo(v as FiltroTipo)}
              />
            )}
            <div className="relative">
              <Search aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                type="search"
                value={busca}
                onChange={(e) => setBusca(e.target.value)}
                placeholder="Buscar cliente, código, cidade…"
                aria-label="Buscar na agenda"
                className="h-8 w-[240px] pl-8 text-[12px]"
              />
            </div>
            {!semAgenda && <Legenda />}
            {!semAgenda && (agenda.indisponiveis.eventos || agenda.indisponiveis.contatos || agenda.indisponiveis.atrasados || agenda.indisponiveis.falhas) && (
              <p role="status" className="w-full text-[11.5px] text-warning-strong">
                {agenda.indisponiveis.contatos
                  ? "Os próximos contatos não carregaram para este usuário. Reuniões e mensagens estão completas."
                  : agenda.indisponiveis.eventos
                    ? "Reuniões e mensagens não carregaram. Os próximos contatos estão completos."
                    : agenda.indisponiveis.falhas && !agenda.indisponiveis.atrasados
                      ? "As mensagens que falharam ao enviar não carregaram. O resto da agenda está completo."
                      : "Os atrasados de dias anteriores não carregaram. O que está marcado para hoje está completo."}
              </p>
            )}
          </div>
        }
      >
        {semAgenda ? (
          <ListaSemAgenda busca={busca} onNovaAgenda={(c) => setNovoParaLead(c)} />
        ) : visiveis.length === 0 ? (
          <div className="flex flex-col items-center gap-1 px-4 py-8 text-center">
            <p className="text-[12px] font-semibold">
              {busca.trim() ? "Nada encontrado para essa busca" : VAZIO_POR_PERIODO[periodo]}
            </p>
            <p className="max-w-[300px] text-[11px] text-muted-foreground/70">
              {busca.trim()
                ? "Confira a grafia ou troque o período e o tipo."
                : "Reuniões, mensagens agendadas e próximos contatos aparecem aqui."}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[1080px] border-separate border-spacing-0 text-left">
              <thead>
                <tr className="text-[10.5px] font-bold uppercase tracking-[0.06em] text-muted-foreground">
                  <th scope="col" className={cn(TH, "pl-5")}>Tipo</th>
                  <th scope="col" className={TH}>Cód.</th>
                  <th scope="col" className={TH}>Cliente</th>
                  <th scope="col" className={TH}>Telefone</th>
                  <th scope="col" className={TH}>Quando</th>
                  <th scope="col" className={TH}>Cidade</th>
                  <th scope="col" className={TH}>Representante</th>
                  <th scope="col" className={cn(TH, "text-center")}>Contato</th>
                  <th scope="col" className="border-b border-border/60 py-2 pl-1 pr-4"><span className="sr-only">Ações</span></th>
                </tr>
              </thead>
              <tbody>
                {visiveis.map((i) => (
                  <Linha
                    key={i.chave}
                    item={i}
                    cliente={i.leadId ? agenda.clientes.get(i.leadId) : undefined}
                    contatoDaReuniao={i.tipo === "reuniao" ? agenda.contatosDasReunioes.get(i.origemId) : undefined}
                    hoje={agenda.hoje}
                    mostrarDono={escopo.vendoEquipe}
                    ocupada={ocupadaId === i.chave}
                    onAbrirLead={() => i.leadId && navigate(`/leads?lead=${i.leadId}`)}
                    onRemarcar={(dia) => i.contato && marcar.mutate({ leadId: i.contato.lead_id, dia, ownerId: i.contato.owner_id })}
                    onConcluir={() => i.contato && concluir.mutate({ id: i.contato.id, lead_name: i.contato.lead_name })}
                    onDesfecho={(status) => atualizarReuniao.mutate({ id: i.origemId, status })}
                    onEditar={edicaoDoItem(i) ? () => setEditando(edicaoDoItem(i)) : undefined}
                    onNovoContato={i.leadId ? () => setNovoParaLead({ id: i.leadId as string, nome: i.leadName || "cliente" }) : undefined}                  />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </ComandoCard>
      <CreateMeetingDialog
        open={novaAberta}
        onOpenChange={setNovaAberta}
        tipos={["reuniao", "contato"]}
        onMarcarContato={({ leadId, dia, observacao, leadPhoneId }) => marcar.mutateAsync({ leadId, dia, observacao, leadPhoneId })}
      />
      <CreateMeetingDialog
        open={!!novoParaLead}
        onOpenChange={(aberto) => !aberto && setNovoParaLead(null)}
        tipos={["reuniao", "contato"]}
        initialLeadId={novoParaLead?.id ?? null}
        initialLeadName={novoParaLead?.nome ?? null}
        onMarcarContato={({ leadId, dia, observacao, leadPhoneId }) => marcar.mutateAsync({ leadId, dia, observacao, leadPhoneId })}
      />
      <EditMeetingDialog
        meetingId={editando?.tipo === "reuniao" ? editando.meetingId : null}
        edicao={editando ?? undefined}
        open={!!editando}
        onOpenChange={(aberto) => !aberto && setEditando(null)}
        onEditarContato={(input) => editarContato.mutateAsync(input)}
      />
    </>
  );
}

/**
 * O que o "Editar" abre para cada linha. Reunião e próximo contato se editam
 * aqui; mensagem agendada se edita no chat, onde nasce.
 */
function edicaoDoItem(i: ItemAgenda): EdicaoDeAgendamento | null {
  if (i.tipo === "reuniao") return { tipo: "reuniao", meetingId: i.origemId };
  if (i.tipo === "contato" && i.contato) {
    const c = i.contato;
    return {
      tipo: "contato",
      agenda: {
        id: c.id,
        leadId: c.lead_id,
        leadName: c.lead_name,
        dia: c.data_agenda,
        observacao: c.observacao,
        leadPhoneId: c.lead_phone_id ?? null,
      },
    };
  }
  return null;
}

function Legenda() {
  return (
    <ul className="flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground" aria-label="Legenda de cores">
      {(["mensagem", "reuniao", "contato"] as const).map((t) => (
        <li key={t} className="inline-flex items-center gap-1.5">
          <span aria-hidden className={cn("h-2 w-2 rounded-full", TOM_TIPO[t].dot)} />
          {TOM_TIPO[t].rotulo}
        </li>
      ))}
      <li className="inline-flex items-center gap-1.5">
        <span aria-hidden className="h-2 w-2 rounded-full bg-gradient-to-b from-destructive to-warning" />
        Atrasada
      </li>
    </ul>
  );
}

const TH = "border-b border-border/60 px-2.5 py-2 font-bold";
const VAZIO = <span className="text-muted-foreground/50">—</span>;

function Linha({
  item: i,
  cliente,
  contatoDaReuniao,
  hoje,
  mostrarDono,
  ocupada,
  onAbrirLead,
  onRemarcar,
  onConcluir,
  onDesfecho,
  onEditar,
  onNovoContato,
}: {
  item: ItemAgenda;
  cliente?: ClienteDaAgenda;
  /** Contato escolhido na reunião; o próximo contato traz o seu em `item.contato`. */
  contatoDaReuniao?: ContatoDaReuniao;
  hoje: string;
  mostrarDono: boolean;
  ocupada: boolean;
  onAbrirLead: () => void;
  onRemarcar: (dia: string) => void;
  onConcluir: () => void;
  /** Reunião aberta: registra o desfecho (`completed` | `no_show`). */
  onDesfecho: (status: "completed" | "no_show") => void;
  /** Abre a edição; ausente na mensagem agendada (edita-se no chat). */
  onEditar?: () => void;
  /** Nova agenda já com este cliente; ausente na linha sem cliente vinculado. */
  onNovoContato?: () => void;
}) {
  const celula = "border-b border-border/50 px-2.5 py-2.5 align-middle";
  const tom = TOM_TIPO[i.tipo];
  const c = i.contato;
  // Reunião/mensagem atrasada: vermelho + a cor do tipo. O contato atrasado já
  // se diz vermelho pela data (AgendaDataPill) e segue neutro no chip.
  // A falha de envio tem tom próprio (vermelho cheio, sem a cor do tipo): é o
  // único caso em que a mensagem NÃO saiu, e não pode se confundir com "atrasada".
  const falha = i.falha;
  const atrasoDeEvento = i.atrasada && i.tipo !== "contato" && !falha ? TOM_ATRASADO[i.tipo] : null;
  const comparecimento = comparecimentoDaReuniao(i, hoje);
  const codigo = c?.lead_erp_code ?? cliente?.erpCode ?? null;
  // Contato escolhido no "Nova agenda" vence o principal do lead: é com ele
  // que se fala, e é o número que o "Entrar em contato" abre.
  const contatoNome = c?.contato_telefone ? (c.contato_nome ?? null) : (contatoDaReuniao?.nome ?? null);
  const telefone = c?.contato_telefone ?? contatoDaReuniao?.telefone ?? c?.lead_phone ?? cliente?.phone ?? null;
  const cidade = c?.lead_cidade ?? cliente?.cidade ?? null;
  const uf = c?.lead_uf ?? cliente?.uf ?? null;
  const representante = c?.erp_representante ?? cliente?.representante ?? null;
  const nome = i.leadName || (i.tipo === "mensagem" ? "Sem cliente vinculado" : "Sem nome");

  return (
    <tr
      className={cn(
        "group transition-colors",
        falha ? "bg-destructive/[0.07] hover:bg-destructive/[0.11] dark:bg-destructive/[0.12] dark:hover:bg-destructive/[0.17]" : tom.linha,
        (ocupada || i.encerrada) && "opacity-60",
      )}
    >
      <td className={cn(celula, "relative pl-5")}>
        {/* Filete na altura toda: é a borda do evento tingido, não um traço solto nele. */}
        {falha ? (
          <span aria-hidden className="absolute inset-y-0 left-0 w-[3px] bg-destructive" />
        ) : atrasoDeEvento ? (
          <span aria-hidden className="absolute inset-y-0 left-0 flex w-[3px] flex-col">
            <span className={cn("flex-1", atrasoDeEvento.filete[0])} />
            <span className={cn("flex-1", atrasoDeEvento.filete[1])} />
          </span>
        ) : (
          <span aria-hidden className={cn("absolute inset-y-0 left-0 w-[3px]", tom.filete)} />
        )}
        <span
          className={cn(
            "inline-flex h-6 items-center gap-1 whitespace-nowrap rounded-full px-2.5 text-[11px] font-semibold",
            falha ? "bg-destructive/10 text-destructive-strong ring-1 ring-inset ring-destructive/45" : atrasoDeEvento ? atrasoDeEvento.chip : tom.chip,
          )}
        >
          {tom.rotulo}
          {falha && <span className="font-bold">· não enviada</span>}
          {atrasoDeEvento && <span className="font-bold">· atrasada</span>}
        </span>
      </td>
      <td className={cn(celula, "text-[12px] font-semibold tabular-nums text-muted-foreground")}>{codigo || VAZIO}</td>
      <td className={cn(celula, "max-w-[260px]")}>
        {i.leadId ? (
          <button
            type="button"
            onClick={onAbrirLead}
            className={cn("block max-w-full truncate text-left text-[13px] font-bold hover:underline focus-visible:underline focus-visible:outline-none", i.encerrada && "line-through")}
          >
            {nome}
          </button>
        ) : (
          <span className="block truncate text-[13px] font-bold text-muted-foreground">{nome}</span>
        )}
        {i.detalhe && (
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="block truncate text-[11px] text-muted-foreground">{i.detalhe}</span>
            </TooltipTrigger>
            <TooltipContent className="max-w-[320px]">{i.detalhe}</TooltipContent>
          </Tooltip>
        )}
        {falha && (
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="mt-0.5 flex items-center gap-1 text-[11px] font-semibold text-destructive-strong">
                <TriangleAlert aria-hidden className="h-3 w-3 shrink-0" />
                <span className="truncate">{falha.motivo}</span>
              </span>
            </TooltipTrigger>
            <TooltipContent className="max-w-[320px]">
              {falha.detalhe ? `Erro do envio: ${falha.detalhe}` : "O envio falhou e o sistema não guardou o motivo."}
            </TooltipContent>
          </Tooltip>
        )}
      </td>
      <td className={cn(celula, "max-w-[170px]")}>
        {telefone ? (
          <>
            <span className="block whitespace-nowrap text-[12px] tabular-nums">{formatPhoneBR(telefone)}</span>
            {contatoNome && <span className="block truncate text-[11px] text-muted-foreground">{contatoNome}</span>}
          </>
        ) : VAZIO}
      </td>
      <td className={celula}>
        {c ? (
          <AgendaDataPill dia={c.data_agenda} situacao={c.situacao} hoje={hoje} onRemarcar={onRemarcar} disabled={ocupada} neutro />
        ) : (
          <span className="whitespace-nowrap text-[12px]">
            <span className={cn("font-semibold tabular-nums", (atrasoDeEvento || falha) && "text-destructive-strong")}>{dataComSemana(i.dia)}</span>
            {i.hora && <span className="text-muted-foreground"> · {i.hora}</span>}
            {(atrasoDeEvento || falha) && <span className="text-destructive-strong"> · {distanciaRelativa(i.dia, hoje)}</span>}
          </span>
        )}
      </td>
      <td className={cn(celula, "max-w-[140px] truncate text-[12px]")}>
        {cidade || uf ? (
          <>
            {cidade && <span className="capitalize">{cidade.toLowerCase()}</span>}
            {cidade && uf && " · "}
            {uf && <span className="text-muted-foreground">{uf.toUpperCase()}</span>}
          </>
        ) : VAZIO}
      </td>
      <td className={cn(celula, "max-w-[150px] text-[12px]")}>
        <span className="block truncate capitalize">{representante ? representante.toLowerCase() : VAZIO}</span>
        {mostrarDono && <span className="block truncate text-[11px] text-muted-foreground">Agenda: {i.ownerName || "—"}</span>}
      </td>
      <td className={cn(celula, "text-center")}>
        {telefone && i.leadId ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="inline-flex">
                <AbrirConversaButton
                  leadId={i.leadId}
                  phone={telefone}
                  size="icon"
                  variant="ghost"
                  className="h-8 w-8 rounded-full bg-primary-soft text-primary-soft-foreground hover:bg-primary hover:text-primary-foreground"
                  aria-label={`Entrar em contato com ${contatoNome || i.leadName || "o cliente"}`}
                >
                  <MessageCircle aria-hidden className="h-4 w-4" />
                </AbrirConversaButton>
              </span>
            </TooltipTrigger>
            <TooltipContent>{contatoNome ? `Falar com ${contatoNome}` : "Entrar em contato"}</TooltipContent>
          </Tooltip>
        ) : (
          <span className="text-[11px] text-muted-foreground/70">Sem telefone</span>
        )}
      </td>
      <td className="border-b border-border/50 py-2.5 pl-1 pr-4 text-right align-middle">
        <span className="inline-flex items-center justify-end gap-1">
          {onNovoContato && (
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  onClick={onNovoContato}
                  disabled={ocupada}
                  aria-label={`Nova agenda com ${i.leadName || "cliente"}`}
                  className="grid h-8 w-8 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-primary-soft hover:text-primary-soft-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                >
                  <Plus aria-hidden className="h-4 w-4" />
                </button>
              </TooltipTrigger>
              <TooltipContent>Nova agenda com este cliente</TooltipContent>
            </Tooltip>
          )}
          {falha && <AcoesDaFalha mensagemId={i.origemId} autorId={i.autorId} cliente={i.leadName || "cliente"} />}
          {onEditar && (
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  onClick={onEditar}
                  disabled={ocupada}
                  aria-label={`Editar ${i.tipo === "reuniao" ? "reunião" : "agenda"} de ${i.leadName || "cliente"}`}
                  className="grid h-8 w-8 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                >
                  <Pencil aria-hidden className="h-4 w-4" />
                </button>
              </TooltipTrigger>
              <TooltipContent>Editar</TooltipContent>
            </Tooltip>
          )}
          {(comparecimento === "marcar" || comparecimento === "aguarda") && (
            <span className="inline-flex items-center gap-1">
              {(["completed", "no_show"] as const).map((d) => (
                <BotaoDesfecho
                  key={d}
                  desfecho={d}
                  cliente={i.leadName || "cliente"}
                  aguarda={comparecimento === "aguarda"}
                  ocupada={ocupada}
                  onClick={() => onDesfecho(d)}
                />
              ))}
            </span>
          )}
          {(comparecimento === "compareceu" || comparecimento === "faltou") && (
            <SeloDesfecho desfecho={comparecimento === "compareceu" ? "completed" : "no_show"} />
          )}
          {c && (
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  onClick={onConcluir}
                  disabled={ocupada}
                  aria-label={`Fechar agenda de ${c.lead_name || "cliente"}`}
                  className="grid h-8 w-8 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                >
                  <X aria-hidden className="h-4 w-4" />
                </button>
              </TooltipTrigger>
              <TooltipContent>Fechar agenda</TooltipContent>
            </Tooltip>
          )}
        </span>
      </td>
    </tr>
  );
}

const DESFECHO = {
  completed: {
    rotulo: "Compareceu",
    Icone: Check,
    tom: "bg-success/15 text-emerald-800 ring-success/40 dark:text-emerald-200",
    hover: "hover:bg-success/30",
  },
  no_show: {
    rotulo: "Não compareceu",
    Icone: X,
    tom: "bg-destructive/15 text-red-800 ring-destructive/40 dark:text-red-200",
    hover: "hover:bg-destructive/30",
  },
} as const;

/**
 * ✓ ou ✗ de uma reunião. Na reunião de dia futuro aparece, mas não grava: fica
 * `aria-disabled` (e não `disabled`) para o foco e a dica continuarem dizendo
 * quando dá para marcar.
 */
function BotaoDesfecho({
  desfecho,
  cliente,
  aguarda,
  ocupada,
  onClick,
}: {
  desfecho: keyof typeof DESFECHO;
  cliente: string;
  aguarda: boolean;
  ocupada: boolean;
  onClick: () => void;
}) {
  const { rotulo, Icone, tom, hover } = DESFECHO[desfecho];
  const bloqueado = aguarda || ocupada;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={bloqueado ? undefined : onClick}
          aria-disabled={bloqueado || undefined}
          aria-label={`${rotulo}: reunião com ${cliente}${aguarda ? " (marque no dia da reunião)" : ""}`}
          className={cn(
            "grid h-8 w-8 place-items-center rounded-full ring-1 ring-inset transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            tom,
            bloqueado ? "cursor-not-allowed opacity-40" : hover,
          )}
        >
          <Icone aria-hidden className="h-4 w-4" />
        </button>
      </TooltipTrigger>
      <TooltipContent>{aguarda ? `${rotulo} · marque no dia da reunião` : rotulo}</TooltipContent>
    </Tooltip>
  );
}

/** O desfecho já registrado, para ler na linha. */
function SeloDesfecho({ desfecho }: { desfecho: keyof typeof DESFECHO }) {
  const { rotulo, Icone, tom } = DESFECHO[desfecho];
  return (
    <span className={cn("inline-flex h-6 items-center gap-1 whitespace-nowrap rounded-full px-2.5 text-[11px] font-semibold ring-1 ring-inset", tom)}>
      <Icone aria-hidden className="h-3.5 w-3.5" />
      {rotulo}
    </span>
  );
}
