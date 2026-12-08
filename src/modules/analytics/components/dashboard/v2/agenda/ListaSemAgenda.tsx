import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ChevronLeft, ChevronRight, MessageCircle, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useDebounce } from "@/shared/hooks/useDebounce";
import { formatPhoneBR } from "@/shared/format/phone";
import { AbrirConversaButton } from "@/modules/communication/components/chat/AbrirConversaButton";
import { useClientesDaAgenda } from "@/modules/analytics/hooks/useAgendaUnificada";
import { useComandoScope } from "@/modules/analytics/hooks/useComandoScope";
import { useEscopoAgenda } from "@/modules/analytics/hooks/useEscopoAgenda";
import { useClientesSemAgenda } from "@/modules/analytics/hooks/useClientesSemAgenda";
import { PAGINA_SEM_AGENDA, rotuloDaPagina, temProximaPagina } from "@/modules/analytics/lib/clientes-sem-agenda";

const TH = "border-b border-border/60 px-2.5 py-2 font-bold";
const CELULA = "border-b border-border/50 px-2.5 py-2.5 align-middle";
const VAZIO = <span className="text-muted-foreground/50">—</span>;

interface ListaSemAgendaProps {
  /** Texto da busca do card (a mesma caixa da agenda). */
  busca: string;
  onNovaAgenda: (cliente: { id: string; nome: string }) => void;
}

/**
 * Clientes SEM nenhum compromisso aberto (reunião, próximo contato ou mensagem
 * agendada): o espelho da Agenda, que só lista o que existe. Cada linha leva ao
 * que se faz com ela — falar com o cliente ou marcar o próximo passo.
 */
export function ListaSemAgenda({ busca, onNovaAgenda }: ListaSemAgendaProps) {
  const navigate = useNavigate();
  // Mesma chave Meu/Todos da Agenda: em "Meus", só os clientes de quem olha
  // (o Dono da conta da lista de leads); em "Todos", a org inteira.
  const escopo = useEscopoAgenda();
  const { meuTeamMemberId } = useComandoScope();
  const semIdentidade = escopo.somenteMeus && !meuTeamMemberId;
  const donoId = escopo.somenteMeus ? meuTeamMemberId : null;
  const [page, setPage] = useState(0);
  // Cada tecla não pode ser uma consulta: a lista é de milhares de clientes.
  const termo = useDebounce(busca, 300);
  useEffect(() => setPage(0), [termo, donoId]);

  const lista = useClientesSemAgenda({ busca: termo, donoId, page, ativo: !semIdentidade });
  // `?? []` solto seria um array novo a cada render e refaria os ids abaixo.
  const linhas = useMemo(() => lista.data?.linhas ?? [], [lista.data]);
  const total = lista.data?.total ?? 0;
  const leadIds = useMemo(() => linhas.map((l) => l.id), [linhas]);
  const detalhes = useClientesDaAgenda(leadIds).data;

  if (semIdentidade) {
    // Sem saber quem é o usuário não dá para dizer "os seus": melhor avisar do
    // que mostrar a org inteira, ou uma lista vazia que pareceria "tudo certo".
    return (
      <p role="alert" className="px-5 py-8 text-center text-[12px] text-muted-foreground">
        Não foi possível identificar o seu usuário para listar os seus clientes. Use a visão "Todos" ou recarregue a página.
      </p>
    );
  }
  if (lista.isError) {
    return (
      <div role="alert" className="flex flex-col items-center gap-2 px-4 py-8 text-center">
        <p className="text-[12px] font-semibold">Não foi possível carregar os clientes sem agenda</p>
        <Button size="sm" variant="outline" onClick={() => void lista.refetch()}>Tentar de novo</Button>
      </div>
    );
  }
  if (lista.isLoading) {
    return <p role="status" className="px-5 py-8 text-center text-[12px] text-muted-foreground">Carregando clientes…</p>;
  }
  if (linhas.length === 0) {
    return (
      <div className="flex flex-col items-center gap-1 px-4 py-8 text-center">
        <p className="text-[12px] font-semibold">
          {termo.trim() ? "Nenhum cliente sem agenda para essa busca" : "Todos os clientes têm um próximo passo marcado"}
        </p>
        <p className="max-w-[320px] text-[11px] text-muted-foreground/70">
          {termo.trim() ? "Confira a grafia." : "Quem ficar sem reunião, contato ou mensagem agendada aparece aqui."}
        </p>
      </div>
    );
  }

  return (
    <>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[900px] border-separate border-spacing-0 text-left">
          <thead>
            <tr className="text-[10.5px] font-bold uppercase tracking-[0.06em] text-muted-foreground">
              <th scope="col" className={`${TH} pl-5`}>Cód.</th>
              <th scope="col" className={TH}>Cliente</th>
              <th scope="col" className={TH}>Telefone</th>
              <th scope="col" className={TH}>Cidade</th>
              <th scope="col" className={TH}>Representante</th>
              <th scope="col" className={`${TH} text-center`}>Contato</th>
              <th scope="col" className="border-b border-border/60 py-2 pl-1 pr-4"><span className="sr-only">Ações</span></th>
            </tr>
          </thead>
          <tbody>
            {linhas.map((l) => {
              const d = detalhes?.get(l.id);
              const nome = l.name || "Sem nome";
              const telefone = l.phone ?? d?.phone ?? null;
              const cidade = d?.cidade ?? null;
              const uf = d?.uf ?? l.uf;
              const representante = d?.representante ?? null;
              return (
                <tr key={l.id} className="transition-colors hover:bg-muted/30">
                  <td className={`${CELULA} pl-5 text-[12px] font-semibold tabular-nums text-muted-foreground`}>{l.erpCode || d?.erpCode || VAZIO}</td>
                  <td className={`${CELULA} max-w-[260px]`}>
                    <button
                      type="button"
                      onClick={() => navigate(`/leads?lead=${l.id}`)}
                      className="block max-w-full truncate text-left text-[13px] font-bold hover:underline focus-visible:underline focus-visible:outline-none"
                    >
                      {nome}
                    </button>
                    {l.company && <span className="block truncate text-[11px] text-muted-foreground">{l.company}</span>}
                  </td>
                  <td className={`${CELULA} whitespace-nowrap text-[12px] tabular-nums`}>{telefone ? formatPhoneBR(telefone) : VAZIO}</td>
                  <td className={`${CELULA} max-w-[140px] truncate text-[12px]`}>
                    {cidade || uf ? (
                      <>
                        {cidade && <span className="capitalize">{cidade.toLowerCase()}</span>}
                        {cidade && uf && " · "}
                        {uf && <span className="text-muted-foreground">{uf.toUpperCase()}</span>}
                      </>
                    ) : VAZIO}
                  </td>
                  <td className={`${CELULA} max-w-[150px] truncate text-[12px] capitalize`}>{representante ? representante.toLowerCase() : VAZIO}</td>
                  <td className={`${CELULA} text-center`}>
                    {telefone ? (
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <span className="inline-flex">
                            <AbrirConversaButton
                              leadId={l.id}
                              phone={telefone}
                              size="icon"
                              variant="ghost"
                              className="h-8 w-8 rounded-full bg-primary-soft text-primary-soft-foreground hover:bg-primary hover:text-primary-foreground"
                              aria-label={`Entrar em contato com ${nome}`}
                            >
                              <MessageCircle aria-hidden className="h-4 w-4" />
                            </AbrirConversaButton>
                          </span>
                        </TooltipTrigger>
                        <TooltipContent>Entrar em contato</TooltipContent>
                      </Tooltip>
                    ) : (
                      <span className="text-[11px] text-muted-foreground/70">Sem telefone</span>
                    )}
                  </td>
                  <td className="border-b border-border/50 py-2.5 pl-1 pr-4 text-right align-middle">
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <button
                          type="button"
                          onClick={() => onNovaAgenda({ id: l.id, nome })}
                          aria-label={`Nova agenda com ${nome}`}
                          className="grid h-8 w-8 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-primary-soft hover:text-primary-soft-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <Plus aria-hidden className="h-4 w-4" />
                        </button>
                      </TooltipTrigger>
                      <TooltipContent>Marcar o próximo passo</TooltipContent>
                    </Tooltip>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <nav aria-label="Páginas de clientes sem agenda" className="flex items-center justify-between gap-3 px-5 py-3 text-[12px] text-muted-foreground">
        <span role="status" className="tabular-nums">{rotuloDaPagina(page, PAGINA_SEM_AGENDA, total)}</span>
        <span className="inline-flex items-center gap-1">
          <Button size="sm" variant="ghost" disabled={page === 0 || lista.isFetching} onClick={() => setPage((p) => Math.max(0, p - 1))}>
            <ChevronLeft aria-hidden className="mr-1 h-4 w-4" />Anterior
          </Button>
          <Button size="sm" variant="ghost" disabled={!temProximaPagina(page, PAGINA_SEM_AGENDA, total) || lista.isFetching} onClick={() => setPage((p) => p + 1)}>
            Próxima<ChevronRight aria-hidden className="ml-1 h-4 w-4" />
          </Button>
        </span>
      </nav>
    </>
  );
}
