import { downloadCommentFile } from "../../lib/comment-attachments/storage";
import { CopyLeadSummaryButton } from "../lead-detail/modal/summary/CopyLeadSummaryButton";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useViewport } from "@/shared/hooks/use-viewport";
import { supabase } from "@/integrations/supabase/client";
import { isMissingSchemaError, isSaleValueRequiredError } from "@/lib/rpc-errors";
import { useFeaturePermission } from "@/modules/identity";
import { useLeadCallAction } from "@/shared/components/LeadCallActionSlot";
import { SaleValueRequiredModal } from "@/shared/components/SaleValueRequiredModal";
import { useQueryClient } from "@tanstack/react-query";
import { invalidateSalesMetrics } from "@/shared/realtime/invalidate-sales-metrics";
import { useDealSheet } from "../deal-detail/deal-sheet-context";
import { useLeadSheet } from "../lead-detail/hooks/useLeadSheet";
import { useCrossPipeMove } from "../lead-detail/modal/pipes/useCrossPipeMove";
import { useLossReasonGate } from "../../loss-reason-gate";
import type { PerdaResolvida } from "@/contracts/pipe/perda";
import {
  useCreateLeadComment,
  useDeleteLeadComment,
  useLeadComments,
  useUpdateLeadComment,
} from "../lead-detail/hooks/useLeadComments";
import { GavetaLateral } from "@/shared/components/GavetaLateral";
import { LeadCardContainer } from "../lead-card/LeadCardContainer";
import { FichaSkeleton } from "../lead-card/FichaSkeleton";
import { Espera } from "@/shared/espera";
import { MarcarUtil } from "@/core/perf/MarcarUtil";
import { TelefoneDoNegocioFaixa } from "./TelefoneDoNegocio";
import { useResolucaoDoTelefoneDoNegocio } from "../../hooks/useTelefoneDoNegocio";
import { numeroDoNegocio } from "@/modules/communication/lib/telefoneDoNegocio";
import { AdicionarProdutoDialog } from "./AdicionarProdutoDialog";
import { DealCard } from "./DealCard";
import { DealCardChecklists } from "./DealCardChecklists";
import { DealTasks,useTaskMoveGate } from "@/modules/engagement/tasks";
import { TothOrderDraftSlot } from "./TothOrderDraftSlot";
import { useDealCardData } from "./useDealCardData";
import { useAjustarPedidoGanho } from "./useAjustarPedidoGanho";
import { useCorrigirVendaHistorica } from "./useCorrigirVendaHistorica";
import { useInformarValorDaVenda } from "./useInformarValorDaVenda";
import { useCorrigirDataDoDesfecho } from "./useCorrigirDataDoDesfecho";
import { useExcluirNegocio } from "./useExcluirNegocio";
import { useCelebracaoDoDesfecho } from "./useCelebracaoDoDesfecho";
import {
  cancelarEfeitoDeDesfecho,
  definirPainelAberto,
  dispararEfeitoDeDesfecho,
} from "../../lib/card-effects";
import { useRenomearNegocio } from "./useRenomearNegocio";
import {
  useAtualizarItemDoNegocio,
  useEditarValorProposta,
  useGarantirNegocioDaEntrada,
  useRemoverItemDoNegocio,
} from "./useItensDoNegocio";
import type { DealCardComentario, ItemEditado } from "./types";
import { notifyError } from "@/shared/errors";

/**
 * A casca do painel do Negócio — a gaveta do V5, aberta na aba do negócio.
 *
 * Mesma separação de sempre: `DealCard` desenha, `useDealCardData` busca, este
 * arquivo decide onde aparece — e é dono de toda escrita do negócio (etapa,
 * desfecho, produto, comentário, exclusão).
 *
 * ── DE DUAS COLUNAS PARA A GAVETA DO MOCKUP (02/10) ───────────────────────
 * No mockup o cartão do funil abre a MESMA gaveta da pessoa: cabeçalho com
 * Abrir conversa, Ligar e o Copilot; abas Dados · Negócio · Histórico. O painel
 * de duas colunas (a pessoa encostada à esquerda, formato DataCrazy) virou
 * isso: a pessoa é a moldura (`LeadCardContainer modo="negocio"`) e o negócio é
 * a aba do meio, que é a que abre. Continua havendo uma ficha de cada assunto
 * numa tela só — agora em abas, e com o funil visível atrás.
 *
 * O celular, que antes perdia a pessoa (não cabia a coluna), passa a ter as
 * três abas também.
 */
export const DealCardPanel = memo(function DealCardPanel() {
  const { isOpen, entryId, leadId, aba, close, openDeal } = useDealSheet();
  const renderLigar = useLeadCallAction();
  const { openLead } = useLeadSheet();
  const { isMobile } = useViewport();
  const queryClient = useQueryClient();
  const requestTaskMove = useTaskMoveGate();

  const { data, isLoading, organizacaoId, membroId, souAdmin, resumoChecklists } =
    useDealCardData(entryId, leadId, isOpen);

  // O efeito do card (ganho, perda, poeira) espera o painel fechar: tocado
  // por trás do overlay, ninguém o veria. Ver `lib/card-effects.ts`.
  useEffect(() => {
    definirPainelAberto(isOpen);
    return () => definirPainelAberto(false);
  }, [isOpen]);

  const [adicionandoProduto, setAdicionandoProduto] = useState(false);

  /**
   * Lançar produto exige a linha em `deals` — `deal_items.deal_id` é NOT NULL.
   *
   * 🚨 **Antes, quando ela não existia, o botão simplesmente não descia** e o
   * bloco imprimia *"Este card ainda não tem um negócio aberto"*. Medido em
   * prod: **9.258 de 48.138 entradas (19,2%)** — o cliente abria o card e não
   * tinha como lançar produto nenhum.
   *
   * Agora o botão desce SEMPRE, e o negócio é materializado no clique, por
   * `garantir_negocio_da_entrada` (idempotente). Ver `useGarantirNegocioDaEntrada`
   * para por que isso NÃO viola a decisão 3 da ADR-0023 — o clique é humano; o
   * que ela proíbe é ingest, integração e automação.
   *
   * ⚠️ O comentário que estava aqui dizia que a única porta era `abrir_negocio`
   * (que cria card NOVO) e que pendurar negócio numa entrada existente seria
   * "trabalho de RPC própria". **Caducou**: essa RPC passou a existir na
   * `20270904000000`, e o backfill da `20270908005010` já a usa.
   */
  const dealId = data?.dealId ?? null;
  // Com qual telefone se fala sobre ESTE negócio (Chamado 82c50502): a faixa
  // pergunta quando o lead tem 2+ e ninguém escolheu; o "Abrir conversa" do
  // cabeçalho usa o escolhido e nunca chuta o principal.
  const resolucaoTelefone = useResolucaoDoTelefoneDoNegocio(isOpen ? leadId : null, isOpen ? dealId : null);
  const renomearNegocio = useRenomearNegocio({ entryId, dealId, leadId, organizacaoId });
  const ajustePedido = useAjustarPedidoGanho(
    dealId, entryId, data?.pedidoAtualizadoEm ?? null, organizacaoId,
  );
  const corrigirVenda = useCorrigirVendaHistorica(
    data?.vendaHistorica ? data.id : dealId, organizacaoId, data?.pedidoAtualizadoEm ?? null,
  );
  // Card que ganhou pelo kanban SEM negócio: não há `deal_id` para a correção
  // acima. A RPC própria materializa o negócio e regrava a venda com o valor.
  const informarValor = useInformarValorDaVenda(entryId, organizacaoId);
  // Venda histórica mora em outro negócio (`data.id`), como na correção acima.
  const corrigirDataDoDesfecho = useCorrigirDataDoDesfecho(
    data?.vendaHistorica ? data.id : dealId, organizacaoId, data?.pedidoAtualizadoEm ?? null,
  );
  const garantirNegocio = useGarantirNegocioDaEntrada(entryId);
  const editarValorProposta = useEditarValorProposta(entryId);

  /**
   * O `deal_id` que a RPC acabou de criar.
   *
   * Serve para não esperar o refetch do painel: `invalidateQueries` volta com o
   * `dealId` novo, mas só depois da ida ao servidor, e o diálogo precisa do id
   * no mesmo gesto. Guardar o retorno abre o diálogo na hora; quando o refetch
   * chega, `data.dealId` passa a ser a mesma coisa e este estado deixa de
   * importar. Zerado ao trocar de card, senão o card seguinte herdaria o
   * negócio do anterior.
   */
  const [dealIdMaterializado, setDealIdMaterializado] = useState<string | null>(null);
  useEffect(() => setDealIdMaterializado(null), [entryId]);

  const dealIdParaProduto = dealId ?? dealIdMaterializado;

  /**
   * Abrir o "Adicionar produto" a partir de QUALQUER card.
   *
   * Com negócio, é o que sempre foi: abre o diálogo. Sem negócio, materializa
   * primeiro e só então abre — se a RPC falhar, o diálogo não abre e o toast do
   * hook explica, que é melhor que abrir um diálogo cujo INSERT vai falhar.
   */
  const adicionarProduto = useCallback(async () => {
    if (!dealIdParaProduto) {
      if (!entryId || garantirNegocio.isPending) return;
      try {
        setDealIdMaterializado(await garantirNegocio.mutateAsync(entryId));
      } catch {
        return; // o toast é do `onError` do hook
      }
    }
    setAdicionandoProduto(true);
  }, [dealIdParaProduto, entryId, garantirNegocio]);

  /**
   * Editar e remover item.
   *
   * Montados sempre (e não só quando há `dealId`) porque hook não pode ser
   * condicional — mas eles só **descem** para o card quando existe negócio,
   * pela mesma regra do "+ Adicionar produto": oferecer uma ação que falharia
   * é pior do que não oferecer. Custo de montá-los: dois `useMutation`
   * ociosos, que não disparam consulta nenhuma.
   *
   * As duas reerguem o erro de propósito. A linha da tabela usa o `throw` para
   * decidir se fecha o modo de edição: engolir aqui faria a linha fechar como
   * se tivesse salvado, apagando o que a pessoa digitou.
   */
  const atualizarItem = useAtualizarItemDoNegocio(entryId);
  const removerItem = useRemoverItemDoNegocio(entryId);

  const editarItem = useCallback(
    async (edicao: ItemEditado) => {
      await atualizarItem.mutateAsync(edicao);
    },
    [atualizarItem],
  );

  const removerItemDoNegocio = useCallback(
    async (itemId: string) => {
      await removerItem.mutateAsync(itemId);
      toast.success("Produto removido do negócio.");
    },
    [removerItem],
  );

  /**
   * Mover de etapa — inclusive ganhar e perder, que são movimentos para a
   * etapa terminal (ADR-0023 §5: a posição mora no card e é uma só).
   *
   * Reusa `useCrossPipeMove`, o mesmo motor do `StageRail` do card antigo:
   * ele já invalida o board que hospeda o modal, a camada de negócio que a
   * lista de Leads lê e o log de ação. Escrever mutação nova aqui criaria um
   * segundo caminho de escrita para a mesma coisa — e é assim que as duas
   * verdades voltam.
   */
  const { move, pendingStageKey } = useCrossPipeMove(leadId ?? "");
  const { capturarMotivoDaPerda } = useLossReasonGate();

  /**
   * `perda` = motivo já colhido e gravado (o fallback do botão "Perdido"
   * abaixo). Sem ele, etapa de perda pede o motivo dentro do `move`.
   */
  const moverEtapa = useCallback(
    async (chave: string, perda?: PerdaResolvida) => {
      if (!data || !entryId) return;
      const etapa = data.etapas.find((e) => e.chave === chave);
      if (!etapa) return;
      if (!(await requestTaskMove(entryId))) return;
      const perdaNoAlvo = { isLoss: etapa.ehPerda === true, perda };

      // SCRUM-637: discriminação por FAMÍLIA (`funilEhSystem`), não mais pelo
      // nome da view — funil de sistema com slug fora do trio agora move.
      if (data.funilEhSystem) {
        await move({ kind: "system", pipeId: entryId, stageKey: chave, stageLabel: etapa.nome, ...perdaNoAlvo });
      } else {
        await move({ kind: "custom", entryId, stageId: chave, stageLabel: etapa.nome, ...perdaNoAlvo });
      }
    },
    [data, entryId, move, requestTaskMove],
  );

  /**
   * ── Ganhar / perder ───────────────────────────────────────────────────────
   *
   * Desfecho é fato do NEGÓCIO (ADR-0023 Emenda 1): o vendedor decide na etapa
   * em que estiver, que é o que destrava os 283 funis (71%) sem etapa terminal.
   * Quem move o card para a etapa de ganho/sucesso, quando há, é o BANCO
   * (trigger em `deals.outcome`, Emenda 2) — esta tela não move nada, só
   * invalida o board para a coluna nova aparecer.
   *
   * Vai por RPC, não por `.update()`, por três razões — e a terceira decide:
   * `deals.outcome` ainda não existe em `types.ts`; a transição de `outcome` é
   * o que grava no caderno de vendas, append-only; e 26,6% das entradas não têm
   * linha em `deals`, que a RPC materializa na mesma transação.
   *
   * O ramo de `isMissingSchemaError` FICA mesmo com a migration já aplicada em
   * prod: branch efêmera e checkout local ficam atrás do ledger, e é lá que o
   * botão voltaria a estourar erro cru.
   */
  const [decidindo, setDecidindo] = useState(false);

  /**
   * ── O valor que o banco exige e a tela precisa deixar digitar ─────────────
   *
   * `fn_exige_valor_no_negocio` (20270916000010) recusa fechar como ganho sem
   * valor nas orgs do rollout. Sem este estado, a recusa virava
   * `throw new Error(error.message)` — a mensagem do Postgres num toast, e o
   * usuário preso: a tela pedindo um valor que a tela não deixava informar.
   *
   * Quem decide se a org exige é o BANCO, e não dá para o front adivinhar: a
   * lista `rollout_exige_valor_venda` só é legível por master. Por isso a
   * ordem é tentar → ser recusado → pedir o valor. Ninguém que não esteja
   * bloqueado vê modal nenhum.
   */
  const [pedindoValor, setPedindoValor] = useState(false);

  /**
   * Celebração dentro do painel: confete e baú no ganho, lixeira na perda.
   * A origem do voo é o botão clicado, lida ANTES da RPC — depois dela o
   * negócio encerra e o botão sai do cabeçalho.
   */
  const painelRef = useRef<HTMLDivElement>(null);
  const { origemDo, celebrar, camada: camadaDaCelebracao } = useCelebracaoDoDesfecho(painelRef);

  /**
   * Trava SÍNCRONA do clique. `decidindo` (estado) só chega no próximo render;
   * com a checagem de tarefa em fila (TaskMoveGate), um duplo clique em Ganho
   * passava pelos dois `requestTaskMove` e chamava a RPC duas vezes (banco
   * idempotente, mas o front celebrava e registrava 2×). A ref liga ANTES do
   * primeiro await e só solta no fim de tudo.
   */
  const decidindoRef = useRef(false);

  const definirDesfecho = useCallback(
    async (desfecho: "open" | "won" | "lost", valor?: number) => {
      if (!entryId || decidindoRef.current) return;
      decidindoRef.current = true;
      setDecidindo(true);
      try {
        if (desfecho !== "open" && !(await requestTaskMove(entryId))) return;

        // Perder exige o motivo (SCRUM-369), gravado no metadata da entrada
        // ANTES do desfecho — o mesmo par id+rótulo que o `/funil` grava — e
        // passado à RPC, que o copia para `deals.loss_reason`. Cancelou ou a
        // gravação falhou: nenhuma escrita de desfecho.
        let perda: PerdaResolvida | null = null;
        if (desfecho === "lost") {
          perda = await capturarMotivoDaPerda({ entryIds: [entryId] });
          if (!perda) return;
        }

        const origem = desfecho === "open" ? null : origemDo(desfecho);
        try {
          const { error } = await supabase.rpc("definir_desfecho_da_entrada", {
            p_entry_id: entryId,
            p_outcome: desfecho,
            p_loss_reason: perda?.texto ?? undefined,
            // O valor vai na MESMA chamada do desfecho, nunca antes: a trava é
            // BEFORE UPDATE OF outcome, e escrever em dois passos abriria a
            // janela em que o preço está salvo e o fechamento falhou.
            ...(valor !== undefined ? { p_valor: valor } : {}),
          } as never);

          if (error) {
            // ── A migration ainda não rodou ────────────────────────────────────
            //
            // O front é mergeado antes do apply, por desenho. Sem este ramo, o
            // botão aparece e o clique cai num toast de erro — e para os 113
            // funis que TINHAM etapa terminal isso é regressão pura: eles
            // fechavam negócio ontem e parariam hoje.
            //
            // Então degrada para o comportamento anterior: mover para a etapa
            // terminal, quando ela existe. Some sozinho quando a RPC responder.
            if (isMissingSchemaError(error)) {
              if (desfecho === "open") {
                toast.error("Não foi possível reabrir o negócio. A atualização do funil precisa estar disponível.");
                return;
              }
              const papel = desfecho === "won" ? "ganho" : "perdido";
              const terminal = data?.etapas.find((e) => e.papel === papel);
              if (terminal) {
                // Motivo já gravado acima — o move não pergunta de novo.
                await moverEtapa(terminal.chave, perda ?? undefined);
                dispararEfeitoDeDesfecho(entryId, desfecho);
                celebrar(desfecho, origem);
                return;
              }
              // Os 283 funis (71%) sem etapa terminal nunca tiveram este botão.
              // Dizer o que falta é melhor que um erro de banco cru.
              toast.error("Disponível assim que a atualização do funil for aplicada.");
              return;
            }
            // ── A trava de valor ────────────────────────────────────────────
            // Não é erro do usuário nem falha: é a única informação que falta.
            // Abre o campo em vez de despejar a mensagem do banco num toast.
            if (isSaleValueRequiredError(error)) {
              setPedindoValor(true);
              return;
            }
            throw new Error(error.message);
          }

          void invalidateSalesMetrics(queryClient, organizacaoId);
          toast.success(desfecho === "open" ? "Negócio reaberto" : desfecho === "won" ? "Negócio ganho" : "Negócio perdido");
          if (desfecho === "open") {
            cancelarEfeitoDeDesfecho(entryId);
          } else {
            dispararEfeitoDeDesfecho(entryId, desfecho);
            celebrar(desfecho, origem);
          }
          // `leads-deals` é de onde sai `estado` do card. Sem invalidar, o botão
          // some do jeito certo mas o cabeçalho segue dizendo "aberto".
          await queryClient.invalidateQueries({ queryKey: ["leads-deals"] });
          queryClient.invalidateQueries({ queryKey: ["deal-card-extras", entryId] });
          for (const key of ["deal-menu-outcome", "funil-desfecho-counts", "pipeline-desfecho-por-mes", "pipeline-page", "pipeline-stage-counts", "custom_pipe_entries", "custom_pipe_stage_counts", "leads-sales-metrics"]) {
            void queryClient.invalidateQueries({ queryKey: [key] });
          }
        } catch (e) {
          notifyError(e, { fallback: "Não foi possível registrar o desfecho." });
        }
      } finally {
        decidindoRef.current = false;
        setDecidindo(false);
      }
    },
    [entryId, queryClient, data, moverEtapa, origemDo, celebrar, capturarMotivoDaPerda, requestTaskMove, organizacaoId],
  );

  /**
   * ── Excluir o negócio ─────────────────────────────────────────────────────
   * A pergunta que o painel não sabia responder: "isto aqui não existe mais,
   * como eu tiro?". Não havia caminho nenhum — nem menu, nem botão. A única
   * porta era o `⋯` do card no kanban, que não existe em /leads nem depois que
   * o painel está aberto por cima do board.
   *
   * O sujeito é o NEGÓCIO. O lead sobrevive: continua na base, nos outros
   * funis e com a ficha dele intacta — por isso o texto da confirmação diz
   * isso com todas as letras. "Excluir" num painel que mostra a pessoa na
   * coluna da esquerda é ambíguo o bastante para merecer a frase inteira.
   *
   * ⚠️ O discriminador é `funilEhSystem` (`pipelines.type`) — desde a
   * SCRUM-637 é o MESMO critério do `moverEtapa` acima: nenhuma decisão sai
   * mais do nome da view. Ver `useExcluirNegocio` para o resto.
   */
  const { allowed: podeExcluirCard } = useFeaturePermission("pipeline.delete_cards");
  const { excluir, excluindo } = useExcluirNegocio();
  const [confirmandoExclusao, setConfirmandoExclusao] = useState(false);

  const confirmarExclusao = useCallback(async () => {
    if (!data || !entryId || !leadId) return;
    const desfecho = await excluir({
      entryId,
      leadId,
      ehSystem: data.funilEhSystem,
      titulo: data.titulo,
      funil: data.funil,
    });

    /**
     * A caixa fecha nos desfechos em que não há mais o que decidir; nos outros
     * ela FICA. A versão anterior fechava sempre, o que anulava metade do
     * `preventDefault` logo abaixo: quem levava recusa da RLS via a caixa
     * sumir e o negócio continuar ali — de novo o "confirmei e não aconteceu
     * nada" que o `.select()` depois do DELETE existe para eliminar.
     *
     * `ja-nao-existia` fecha junto com o painel: o card já não está lá, e
     * manter a tela aberta sobre ele só produz uma segunda tentativa.
     */
    if (desfecho === "excluido" || desfecho === "ja-nao-existia") {
      setConfirmandoExclusao(false);
      close();
    }
  }, [data, entryId, leadId, excluir, close]);

  const salvarNota = useCallback(
    async (texto: string) => {
      if (!entryId) {
        toast.error("Não foi possível salvar a anotação: este card não tem negócio aberto. O texto continua na tela.");
        return;
      }
      /* `.select("id")` porque UPDATE barrado por RLS volta 200 com zero linhas
         e sem erro — a anotação "salvava", não gravava, e a pessoa só via o
         texto sumir no próximo refetch. */
      const { data: gravadas, error } = await supabase
        .from("pipeline_entries")
        .update({ notes: texto })
        .eq("id", entryId)
        .select("id");
      if (error || !gravadas?.length) {
        toast.error("Não foi possível salvar a anotação. O texto continua na tela.");
        return;
      }
      queryClient.invalidateQueries({ queryKey: ["deal-card-extras", entryId] });
    },
    [entryId, queryClient],
  );

  /**
   * ── Comentários ────────────────────────────────────────────────────────
   * A busca é por LEAD, e é de propósito: 2.885 comentários já existiam quando
   * a coluna `pipeline_entry_id` nasceu, todos sem negócio, e filtrar por
   * negócio faria o histórico inteiro sumir da tela onde ele voltou a ser
   * lido. Quem separa é o SELO — ver `deOutroNegocio` no mapeamento abaixo.
   *
   * Passa `null` quando o painel está fechado. `close()` já zera o `leadId` no
   * provider, mas a garantia não pode depender disso: o custo de errar é uma
   * consulta por negócio fechado, em cinco telas.
   */
  const { data: comentariosBrutos } = useLeadComments(isOpen ? leadId : null);
  const criarComentario = useCreateLeadComment();
  const atualizarComentario = useUpdateLeadComment();
  const removerComentario = useDeleteLeadComment();

  /**
   * `pipeline_entries.id` → título do negócio, para o selo.
   *
   * Não custa consulta: `outrosNegocios` é a lista de TODOS os negócios do
   * lead, este inclusive, que `useDealCardData` já tem em memória.
   */
  const tituloPorNegocio = useMemo(() => {
    const mapa = new Map<string, string>();
    for (const n of data?.outrosNegocios ?? []) mapa.set(n.id, n.titulo);
    return mapa;
  }, [data?.outrosNegocios]);

  const comentarios = useMemo<DealCardComentario[]>(() => {
    return (comentariosBrutos ?? [])
      // Apagado é soft-delete e continua na tabela. A lápide "Comentário
      // apagado" do modal antigo virava ruído num bloco que agora divide
      // espaço com produtos e etapas — e a auditoria não se perde: o gatilho
      // `fn_log_lead_comment_event` grava `comment_deleted` em `lead_history`.
      .filter((c) => !c.deleted_at)
      .map((c) => {
        const nasceuEm = c.pipeline_entry_id ?? null;
        /**
         * Selo só quando o comentário veio de OUTRO negócio. Sem vínculo
         * (`null`) é comentário do lead: vale para todos os negócios dele, e
         * carimbar "de outro lugar" seria afirmar coisa que não aconteceu.
         */
        const deOutroNegocio =
          nasceuEm && nasceuEm !== entryId
            ? (tituloPorNegocio.get(nasceuEm) ?? "Outro negócio")
            : null;

        // Autoria pelo MEMBRO, não pelo usuário: `useAuth` lança fora do
        // provider e derrubaria o guarda que monta este painel sem ele.
        // Falha fechada — sem membro conhecido, ninguém edita nada.
        const souOAutor = !!membroId && c.author_team_member_id === membroId;

        return {
          id: c.id,
          corpo: c.body,
          anexos: c.attachments ?? [],
          autor: c.author?.name ?? "Usuário",
          autorAvatar: c.author?.avatar_url ?? null,
          criadoEm: c.created_at,
          editadoEm: c.updated_at ?? null,
          deOutroNegocio,
          podeEditar: souOAutor,
          podeApagar: souOAutor || !!souAdmin,
        };
      });
  }, [comentariosBrutos, entryId, tituloPorNegocio, membroId, souAdmin]);

  const comentar = useCallback(
    async (texto: string, files?: File[]) => {
      if (!leadId || !organizacaoId) return;
      try {
        await criarComentario.mutateAsync({
          leadId,
          organizationId: organizacaoId,
          body: texto,
          files,
          // É isto que responde "em qual negócio isto foi dito".
          pipelineEntryId: entryId,
        });
      } catch (caught) {
        notifyError(caught, { fallback: "Não foi possível publicar o comentário. O texto continua na caixa." });
        // Reergue para o bloco NÃO esvaziar a caixa — ver a regra 1 do
        // `DealCardComments`. Engolir aqui apagaria o que a pessoa escreveu.
        throw new Error("comentario-nao-publicado");
      }
    },
    [leadId, organizacaoId, entryId, criarComentario],
  );

  const editarComentario = useCallback(
    async (id: string, texto: string) => {
      if (!leadId) return;
      try {
        await atualizarComentario.mutateAsync({ commentId: id, leadId, body: texto });
      } catch (caught) {
        notifyError(caught, { fallback: "Não foi possível salvar a edição do comentário." });
        throw new Error("comentario-nao-editado");
      }
    },
    [leadId, atualizarComentario],
  );

  const apagarComentario = useCallback(
    async (id: string) => {
      if (!leadId) return;
      try {
        await removerComentario.mutateAsync({ commentId: id, leadId });
        toast.success("Comentário apagado.");
      } catch (caught) {
        notifyError(caught, { fallback: "Não foi possível apagar o comentário." });
        throw new Error("comentario-nao-apagado");
      }
    },
    [leadId, removerComentario],
  );

  /**
   * Sem lead ou sem org não há onde gravar — `lead_comments.lead_id` e
   * `organization_id` são NOT NULL, e a policy de INSERT exige a org. O bloco
   * então some a caixa de escrever e fica só com o histórico, pela mesma regra
   * do "+ Adicionar produto" sem `deal_id`: oferecer uma ação cujo INSERT
   * falharia é pior do que não oferecer.
   */
  const podeComentar = !!leadId && !!organizacaoId;

  const abrirFicha = useCallback(() => {
    close();
    if (leadId) openLead(leadId);
  }, [close, openLead, leadId]);

  /**
   * Trocar de negócio pela aba "Negócios" sem fechar o painel.
   *
   * `openDeal` do mesmo provider que já está aberto só troca `entryId` — o
   * painel continua montado e a coluna do lead nem recarrega, porque o lead é o
   * mesmo. Fechar e reabrir aqui perderia a rolagem e piscaria a tela inteira
   * para trocar metade dela.
   */
  const trocarNegocio = useCallback(
    (id: string) => {
      if (leadId) openDeal(id, leadId);
    },
    [openDeal, leadId],
  );

  /**
   * ── A faixa de etiquetas tem UM lugar por vez ──────────────────────────
   * Etiqueta é do lead (`lead_tags` é a única junção do schema), então a casa
   * dela é a coluna da pessoa. Quando a coluna não cabe — o celular monta
   * `conteudo(false)` — ela migra para o cabeçalho do negócio, senão etiquetar
   * seria impossível no telefone. Nunca as duas: `deal-card.test.tsx` guarda a
   * regra de que a pessoa não é reestampada dentro do negócio.
   *
   * `souAdmin` decide se dá para CRIAR etiqueta nova, e não só pendurar uma
   * existente: `tags_insert_admin_only` exige `is_user_admin()` no INSERT em
   * `tags`. O painel já tem a resposta em mãos — perguntar de novo lá dentro
   * seria uma segunda consulta para um fato que ele acabou de ler.
   */
  // Régua de espera (CX ①): o negócio em osso com a forma real, frase aos 1 s,
  // osso mínimo de 300 ms — no lugar do "Carregando…" solto.
  const negocio = (
    <Espera
      carregando={isLoading}
      forma={<FichaSkeleton variante="negocio" />}
      frase="Abrindo o negócio…"
      rotulo="Carregando negócio"
    >
      {data ? (
        <DealCard
          negocio={data}
          acaoCopiar={leadId && entryId ? <CopyLeadSummaryButton key={entryId} leadId={leadId} entryId={entryId} /> : undefined}
          /* Ligar só quando a gaveta NÃO tem a pessoa no cabeçalho (negócio sem
             lead): com ela, o Ligar já está na fileira de ações da pessoa, e dois
             botões de ligar para o mesmo número a 200 px é ruído. */
          acaoLigar={
            !leadId && renderLigar ? renderLigar({ id: data.lead.id, nome: data.lead.nome }) : undefined
          }
          onSaveNote={salvarNota}
          onRenomear={(nome, alterarLead) => renomearNegocio.mutateAsync({ nome, alterarLead })}
          onMoverEtapa={moverEtapa}
          onDefinirDesfecho={definirDesfecho}
          decidindo={decidindo}
          onOpenDeal={trocarNegocio}
          onNewDeal={abrirFicha}
          /* Sempre — inclusive no card sem negócio, que é materializado no
             clique. Era esta linha que sumia o botão em 19,2% dos cards. */
          onAdicionarProduto={adicionarProduto}
          onAjustarPedido={dealId && data.pedidoAtualizadoEm ? ajustePedido.mutateAsync : undefined}
          onCorrigirVendaHistorica={
            data.estado === "ganho" && (data.vendaHistorica || dealId) && data.pedidoAtualizadoEm && organizacaoId
              ? corrigirVenda.mutateAsync
              : data.estado === "ganho" && !data.vendaHistorica && !dealId && entryId && organizacaoId
                ? informarValor.mutateAsync
                : undefined
          }
          onCorrigirDataDoDesfecho={data.estado !== "aberto" && (data.vendaHistorica || dealId) && data.pedidoAtualizadoEm && organizacaoId ? corrigirDataDoDesfecho.mutateAsync : undefined}
          ajustesPedido={ajustePedido.historico}
          /* Estes dois seguem presos ao negócio, e isso NÃO esconde nada: o lápis
             e a lixeira são de item já lançado, e não há item sem negócio. */
          onEditarItem={dealIdParaProduto ? editarItem : undefined}
          onRemoverItem={dealIdParaProduto ? removerItemDoNegocio : undefined}
          onEditarValor={(valor, expectedUpdatedAt) => editarValorProposta.mutateAsync({ valor, expectedUpdatedAt })}
          onRecarregarValor={editarValorProposta.recarregarValor}
          movendo={pendingStageKey}
          comentarios={comentarios}
          onComentar={podeComentar ? comentar : undefined}
          onBaixarAnexo={downloadCommentFile}
          onEditarComentario={podeComentar ? editarComentario : undefined}
          onApagarComentario={podeComentar ? apagarComentario : undefined}
          comentando={criarComentario.isPending}
          abaInicial={aba}
          resumoChecklists={resumoChecklists ?? null}
          /* O elemento é criado aqui, montado lá — e só quando a aba está aberta.
             Ver o bloco `painelChecklists` no `DealCard` para o porquê do slot. */
          painelChecklists={<div className="space-y-6">{entryId && <DealTasks key={entryId} entryId={entryId}/>}<DealCardChecklists leadId={leadId} entryId={entryId}/></div>}
          painelPedidoErp={dealId ? (
            <TothOrderDraftSlot key={dealId} dealId={dealId} organizationId={organizacaoId} />
          ) : undefined}
          onExcluir={podeExcluirCard ? () => setConfirmandoExclusao(true) : undefined}
          excluindo={excluindo}
        />
      ) : (
        <div className="flex items-center justify-center rounded-[18px] border border-dashed border-border px-6 py-16 text-center">
          <span className="text-[13px] text-muted-foreground">Negócio não encontrado.</span>
        </div>
      )}
    </Espera>
  );

  /**
   * A pessoa é a MOLDURA: o `LeadCardContainer` desenha o cabeçalho dela e as
   * abas, e o negócio entra como a aba do meio. A coluna recebe o id do LEAD,
   * nunca o `pipeline_entries.id` (`cards-nunca-empilham.test.tsx`).
   *
   * Negócio órfão de lead não deveria existir (ADR-0023 §2); se existir, a
   * gaveta abre só com o negócio, em vez de uma moldura vazia acusando falta.
   */
  const conteudo = (
    <div ref={painelRef} className="relative flex h-full min-h-0 flex-col overflow-hidden rounded-[inherit] bg-background">
      {camadaDaCelebracao}
      {leadId ? (
        <LeadCardContainer
          leadId={leadId}
          isOpen={isOpen}
          modo="negocio"
          painelNegocios={
            <div className="flex flex-col gap-3">
              <TelefoneDoNegocioFaixa leadId={leadId} dealId={dealId} resolucao={resolucaoTelefone} />
              {negocio}
            </div>
          }
          podeCriarEtiqueta={!!souAdmin}
          telefoneDaConversa={resolucaoTelefone ? numeroDoNegocio(resolucaoTelefone) : undefined}
          conversaPrecisaEscolher={resolucaoTelefone?.tipo === "precisaEscolher" && !!dealId}
        />
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-6 pt-14 sm:px-5">{negocio}</div>
      )}
    </div>
  );

  if (!isOpen) return null;

  /**
   * O diálogo de produto fica FORA da casca, irmão dela.
   *
   * Aninhá-lo dentro do `DialogContent` empilharia dois overlays do Radix, que é
   * exatamente o que `cards-nunca-empilham.test.tsx` proíbe: o de dentro rouba o
   * foco, e fechar um fecha os dois. Como irmão, cada um tem seu portal e o
   * painel continua aberto por trás enquanto o produto é lançado.
   *
   * E ele só é MONTADO quando abre. Montá-lo junto com o painel — mesmo fechado —
   * põe `useOrganization` e a mutation para rodar em toda abertura de negócio,
   * por uma tela que ninguém pediu ainda. Mesma regra do painel logo acima
   * (`if (!isOpen) return null`).
   */
  const dialogoProduto = dealIdParaProduto && adicionandoProduto ? (
    <AdicionarProdutoDialog
      aberto={adicionandoProduto}
      aoFechar={() => setAdicionandoProduto(false)}
      /* Pode ser o negócio que já existia OU o que a RPC acabou de criar — o
         `adicionarProduto` só liga `adicionandoProduto` depois de ter um id. */
      dealId={dealIdParaProduto}
      entryId={entryId}
      itensAtuais={data?.itens ?? []}
    />
  ) : null;

  /**
   * A confirmação fica AQUI, irmã da casca, e não dentro do `DealCard`.
   *
   * ⚠️ Não pelo motivo que parece. A versão anterior deste bloco dizia que
   * aninhar "empilharia dois overlays do Radix, o de dentro roubando o foco e o
   * Esc fechando os dois" — copiado do diálogo de produto logo acima.
   * **Medido em 27/08/2026, aninhando de verdade: não reproduz.** O Radix
   * empilha as camadas (`DismissableLayer`) e o Esc dismissa só a de cima; nos
   * dois arranjos o painel sobrevive e o DOM é idêntico, porque o
   * `AlertDialogContent` sai por portal para o `body` de qualquer jeito.
   *
   * O motivo real é mais modesto, e é suficiente: o estado da confirmação
   * (`confirmandoExclusao`, `excluindo`) e quem sabe apagar vivem neste
   * arquivo. Deixar o diálogo junto deles evita descer duas props a mais e
   * mantém o `DealCard` sem nada além de desenho. É a mesma forma do
   * `AdicionarProdutoDialog`, e forma repetida é o que se lê rápido.
   *
   * ── Camada: a escala de `ui/layers.ts`, sem override ───────────────────
   * Ser irmão resolve o roubo de foco por ANINHAMENTO; não resolve a ordem de
   * PINTURA. No celular o painel é um `Sheet` (`z-[51]`). Este diálogo já
   * passou `z-[60]` nos dois (overlay e caixa) para não nascer atrás dele;
   * hoje o próprio `AlertDialog` é `z-[70]`/`z-[71]` por padrão, acima de
   * gaveta, diálogo e listas. Um override aqui só o REBAIXARIA para o degrau
   * das listas — por isso não há nenhum.
   *
   * ── O texto diz o que REALMENTE acontece ─────────────────────────────────
   * A versão anterior prometia "histórico e outros negócios intactos". Meia
   * verdade cara: apagar a entry cascateia em `pipe_proposta_items`,
   * `checklists` e `tinyerp_order_mappings` (o vínculo com a NF-e emitida), e
   * zera `commissions.pipeline_entry_id`. O que sobrevive é a PESSOA, não os
   * anexos do negócio — e é isso que a caixa passa a dizer.
   */
  const dialogoExclusao = data ? (
    <AlertDialog open={confirmandoExclusao} onOpenChange={setConfirmandoExclusao}>
      <AlertDialogContent data-testid="deal-card-excluir-dialogo">
        <AlertDialogHeader>
          <AlertDialogTitle>Excluir "{data.titulo}"?</AlertDialogTitle>
          <AlertDialogDescription>
            O negócio sai do funil "{data.funil}" e leva junto o que está
            pendurado nele: produtos e itens do orçamento, checklists e o
            vínculo com a nota fiscal, se houver.{" "}
            <strong>{data.lead.nome} continua na base</strong>, com a ficha, a
            conversa e os outros negócios. <strong>Não há como desfazer</strong>
            {" "}— o negócio não vai para a lixeira.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={excluindo}>Cancelar</AlertDialogCancel>
          <AlertDialogAction
            /* `preventDefault` porque o `AlertDialogAction` fecha o diálogo no
               clique: sem isto o "Excluindo…" nunca aparece e uma falha de RLS
               apagaria a mensagem junto com a tela. Quem fecha é o handler. */
            onClick={(e) => {
              e.preventDefault();
              void confirmarExclusao();
            }}
            disabled={excluindo}
            className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            data-testid="deal-card-excluir-confirmar"
          >
            {excluindo ? "Excluindo…" : "Excluir negócio"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  ) : null;

  /**
   * Só montado quando a trava recusou — mesma regra do dialogo de produto logo
   * acima: nada de rodar formulário e resolver por uma tela que ninguém pediu.
   *
   * `defaultValue` vem da soma dos itens quando ela existe: se a pessoa já
   * cadastrou os produtos, o valor da venda quase sempre É essa soma, e
   * redigitar é atrito puro. Ela ainda confirma.
   */
  const dialogoValor = pedindoValor ? (
    <SaleValueRequiredModal
      open
      leadName={data?.lead?.nome ?? undefined}
      defaultValue={
        data?.itens?.length
          ? data.itens.reduce((soma, i) => soma + Number(i.total ?? 0), 0)
          : null
      }
      onConfirm={(valor) => {
        setPedindoValor(false);
        void definirDesfecho("won", valor);
      }}
      onCancel={() => setPedindoValor(false)}
    />
  ) : null;

  return (
    <>
      {/* "Tempo até útil" do negócio (src/core/perf): monta a cada abertura. */}
      <MarcarUtil tela="ficha_negocio" pronto={!isLoading && !!data} />
      <GavetaLateral
        aberta={isOpen}
        onFechar={close}
        celular={isMobile}
        largura="negocio"
        rotulo="Painel do negócio"
      >
        {conteudo}
      </GavetaLateral>
      {dialogoProduto}
      {dialogoExclusao}
      {dialogoValor}
    </>
  );
});
