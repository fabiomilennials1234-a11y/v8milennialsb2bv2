import { useEffect, useRef, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  ArrowRightLeft,
  UserPlus,
  Tag,
  Trash2,
  X,
  Loader2,
  CheckCircle2,
  Send,
  FileDown,
} from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import {
  Select, SelectContent, SelectGroup, SelectItem, SelectLabel,
  SelectSeparator, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useTeamMembers, useOrganizationSettings } from "@/modules/identity";
import { useTags } from "@/modules/leads/hooks/useTags";
import { usePipeOps } from "../../pipe-ops";
import {
  useBulkMoveToPipeline,
  useBulkAssign,
  useBulkTag,
  useBulkDelete,
  useBulkRemoverNegocios,
} from "@/modules/leads/hooks/useBulkActions";
import { useExportLeads } from "@/modules/leads/hooks/useExportLeads";
import { QuickBlastDialog } from "./QuickBlastDialog";
import { notifyError } from "@/shared/errors";
import { prepararDissolucao } from "../../lib/card-effects";
import { ETAPA_DE_PERDA_INDISPONIVEL, isEtapaDePerda } from "@/contracts/pipe/perda";
import { useLossReasonGate } from "../../loss-reason-gate";

/** Acima disto, excluir em massa exige digitar a palavra. */
export const LIMITE_EXCLUIR_SEM_DIGITAR = 100;
const PALAVRA_EXCLUIR = "EXCLUIR";

interface BulkActionBarProps {
  selectedIds: Set<string>;
  onClear: () => void;
  leadIds: string[];
  /**
   * `true` = a ação vale para TODA a seleção, mesmo os ids que não estão em
   * `leadIds`. Lista paginada de leads: a seleção atravessa páginas, e `leadIds`
   * é só a página aberta. Sem isto a barra dizia "1.200 selecionados" e a ação
   * rodava nos 50 da tela. O funil não passa: lá `leadIds` é o universo dos
   * cards e o recorte por ele é o contrato.
   */
  agirSobreTodaASelecao?: boolean;
  /**
   * When provided, "Disparar" hands the selected ids to the host instead of
   * opening the in-bar QuickBlastDialog. The pipelines funnel page wires this to
   * open the full Disparo wizard pre-seeded with the manual selection — keeping
   * the leads→pipelines dependency OUT of this module (forbidden direction). The
   * host owns clearing the selection after a successful blast. When omitted, the
   * bar keeps its standalone QuickBlastDialog (back-compat for other mounts).
   */
  onDisparar?: (leadIds: string[]) => void;
  /**
   * Presente = a barra está DENTRO de um funil, e o que está marcado são
   * NEGÓCIOS, não pessoas (SCRUM-611).
   *
   * Muda o botão destrutivo por completo: em vez de mandar a pessoa para a
   * lixeira — sumindo da lista de Leads, dos outros funis, da carteira e do
   * chat — ele apaga as entries daqueles leads NESTE funil, que é exatamente o
   * que o `⋯ > Excluir negócio` de um card só já fazia.
   *
   * Ausente = lista de Leads. Ali o marcado É a pessoa, e excluir lead é o
   * comportamento certo.
   *
   * Não existe opção de excluir a PESSOA de dentro do funil, e isso é
   * deliberado: dentro de um funil você está olhando negócios, e a barra fala a
   * língua da tela. Quem quer excluir a pessoa vai à lista de Leads.
   */
  escopoFunil?: {
    pipelineId: string;
    entryIds?: string[];
    /** Nome do funil como a org o chama — entra no texto de confirmação. */
    nomeDoFunil?: string;
    /** Portão de exclusão da página. `false` esconde o botão destrutivo. */
    podeExcluir?: boolean;
  };
}

/**
 * Ação sobre a seleção, na pílula de tinta da barra (V5). Os botões são
 * `ghost` repintados para o fundo escuro: `outline` é cartão branco, e cartão
 * branco dentro de pílula preta vira seis caixas soltas.
 */
const ACAO_NA_TINTA =
  "h-8 rounded-full px-3 text-xs text-tinta-foreground hover:bg-white/10 hover:text-tinta-foreground focus-visible:outline-primary";

export function BulkActionBar({ selectedIds, onClear, leadIds, agirSobreTodaASelecao, onDisparar, escopoFunil }: BulkActionBarProps) {
  const count = selectedIds.size;
  const [moveOpen, setMoveOpen] = useState(false);
  const [assignOpen, setAssignOpen] = useState(false);
  const [tagOpen, setTagOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [blastOpen, setBlastOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);

  if (count === 0) return null;

  const ids = agirSobreTodaASelecao ? Array.from(selectedIds) : leadIds.filter((id) => selectedIds.has(id));

  return (
    <>
      <AnimatePresence>
        <motion.div
          initial={{ y: 80, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          exit={{ y: 80, opacity: 0 }}
          transition={{ type: "spring", stiffness: 300, damping: 30 }}
          className={cn(
            "fixed bottom-6 left-1/2 z-50 flex max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-1 overflow-x-auto scrollbar-hide",
            "rounded-full border border-tinta-line/60 bg-tinta py-1.5 pl-2 pr-1.5 text-tinta-foreground shadow-relevo-tinta",
          )}
        >
          <Badge className="tabular-nums shadow-brilho-ouro">{count}</Badge>
          <span className="mr-1.5 whitespace-nowrap text-xs font-semibold text-tinta-muted">selecionados</span>

          <Button size="sm" variant="ghost" className={ACAO_NA_TINTA} onClick={() => setMoveOpen(true)}>
            <ArrowRightLeft className="h-3.5 w-3.5" />
            {escopoFunil ? "Mover" : "Adicionar ao funil"}
          </Button>
          <Button size="sm" variant="ghost" className={ACAO_NA_TINTA} onClick={() => setAssignOpen(true)}>
            <UserPlus className="h-3.5 w-3.5" />
            Atribuir
          </Button>
          <Button size="sm" variant="ghost" className={ACAO_NA_TINTA} onClick={() => setTagOpen(true)}>
            <Tag className="h-3.5 w-3.5" />
            Tags
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className={ACAO_NA_TINTA}
            onClick={() => (onDisparar ? onDisparar(ids) : setBlastOpen(true))}
          >
            <Send className="h-3.5 w-3.5" />
            Disparar
          </Button>
          <Button size="sm" variant="ghost" className={ACAO_NA_TINTA} onClick={() => setExportOpen(true)}>
            <FileDown className="h-3.5 w-3.5" />
            Exportar
          </Button>
          {/* O rótulo diz em QUE o clique mexe. "Excluir", sozinho, era o
              defeito: dentro do funil a pessoa marcava um card de negócio e o
              botão apagava a PESSOA (SCRUM-611). */}
          {(!escopoFunil || escopoFunil.podeExcluir !== false) && (
            <Button
              size="sm"
              variant="ghost"
              className={cn(ACAO_NA_TINTA, "text-destructive hover:bg-destructive/15 hover:text-destructive")}
              onClick={() => setDeleteOpen(true)}
            >
              <Trash2 className="h-3.5 w-3.5" />
              {escopoFunil
                ? count === 1 ? "Excluir negócio" : "Excluir negócios"
                : "Excluir"}
            </Button>
          )}

          <Button
            size="icon"
            variant="ghost"
            className="ml-0.5 h-8 w-8 shrink-0 rounded-full text-tinta-muted hover:bg-white/10 hover:text-tinta-foreground focus-visible:outline-primary"
            onClick={onClear}
            aria-label="Limpar seleção"
            title="Limpar seleção"
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        </motion.div>
      </AnimatePresence>

      <BulkMoveDialog open={moveOpen} onOpenChange={setMoveOpen} leadIds={ids} sourcePipelineId={escopoFunil?.pipelineId} entryIds={escopoFunil?.entryIds} onSuccess={onClear} />
      <BulkAssignDialog open={assignOpen} onOpenChange={setAssignOpen} leadIds={ids} onSuccess={onClear} />
      <BulkTagDialog open={tagOpen} onOpenChange={setTagOpen} leadIds={ids} onSuccess={onClear} />
      {escopoFunil ? (
        <BulkExcluirNegociosDialog
          open={deleteOpen}
          onOpenChange={setDeleteOpen}
          leadIds={ids}
          count={count}
          pipelineId={escopoFunil.pipelineId}
          nomeDoFunil={escopoFunil.nomeDoFunil}
          entryIds={escopoFunil.entryIds}
          onSuccess={onClear}
        />
      ) : (
        <BulkDeleteDialog open={deleteOpen} onOpenChange={setDeleteOpen} leadIds={ids} count={count} onSuccess={onClear} />
      )}
      <BulkExportDialog open={exportOpen} onOpenChange={setExportOpen} leadIds={ids} pipelineId={escopoFunil?.pipelineId} />
      {/* In-bar QuickBlast only when the host did NOT take over "Disparar". */}
      {!onDisparar && (
        <QuickBlastDialog open={blastOpen} onOpenChange={setBlastOpen} leadIds={ids} onDone={onClear} />
      )}
    </>
  );
}

function BulkMoveDialog({
  open,
  onOpenChange,
  leadIds,
  sourcePipelineId,
  entryIds,
  onSuccess,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  leadIds: string[];
  sourcePipelineId?: string;
  entryIds?: string[];
  onSuccess: () => void;
}) {
  // SCRUM-633: um funil, um id. O sentinela `custom:<id>` e o hack
  // `(isCustom ? "whatsapp" : pipe)` morreram — o seletor lista TODOS os funis
  // da org (sistema + custom) por `pipelines.id`, as etapas vêm da fonte única
  // `pipeline_stages`. No kanban movemos as entradas; na lista de leads,
  // adicionamos ao funil quando ainda não existe negócio aberto no destino.
  const { useFunnels, useFunnelStages } = usePipeOps();

  const [pipelineId, setPipelineId] = useState<string>("");
  const [stageId, setStageId] = useState("");

  const { data: funnels = [] } = useFunnels();
  const activeFunnels = funnels.filter((f) => f.is_active);
  const systemFunnels = activeFunnels.filter((f) => f.type === "system");
  const customFunnels = activeFunnels.filter((f) => f.type === "custom");

  // SCRUM-641 (D4): default = o funil PADRÃO da org (default_pipeline_id),
  // que é o mesmo fallback de toda porta de entrada. Depois: primeiro funil de
  // sistema (paridade legada das orgs antigas), senão o primeiro ativo.
  const { settings } = useOrganizationSettings();
  const defaultFunnelId = settings?.default_pipeline_id ?? null;
  const effectivePipelineId =
    pipelineId ||
    (defaultFunnelId && activeFunnels.some((f) => f.id === defaultFunnelId) ? defaultFunnelId : "") ||
    systemFunnels[0]?.id || activeFunnels[0]?.id || "";

  const { data: stages = [] } = useFunnelStages(effectivePipelineId || undefined);

  const move = useBulkMoveToPipeline();
  const { capturarMotivoDaPerda } = useLossReasonGate();
  /**
   * Perda em massa só no modo MOVER (kanban): ali os negócios são conhecidos
   * (`entryIds`) e cada um recebe o motivo ANTES do move. No modo ADICIONAR
   * (lista de leads) o RPC decide sozinho quais negócios move e quais cria —
   * não há como gravar o motivo antes; a etapa de perda fica indisponível
   * e a perda se registra movendo o negócio no funil.
   */
  const podePerda = !!sourcePipelineId && (entryIds?.length ?? 0) > 0;

  /**
   * Trava síncrona do envio: o 2º clique (antes do re-render que desabilita o
   * botão, ou durante o modal de motivo) retorna em silêncio. Sem ela, o 2º
   * clique virava 2ª mutação, que falha na hora pela trava de `mutationFn` —
   * `isPending` caía, o spinner sumia e o botão reabilitava com o 1º lote
   * ainda correndo. A trava de `mutationFn` fica como rede.
   */
  const enviando = useRef(false);
  const handleSubmit = async () => {
    if (enviando.current) return;
    enviando.current = true;
    try {
      if (!stageId || !effectivePipelineId) return;
      const etapa = stages.find((s) => s.id === stageId);
      if (isEtapaDePerda(etapa)) {
        if (!podePerda || !entryIds) return; // defensivo — a opção nem aparece habilitada
        // UM motivo para o lote, gravado em cada negócio antes do move.
        const perda = await capturarMotivoDaPerda({
          entryIds,
          stageName: etapa?.name ?? null,
          quantidade: entryIds.length,
        });
        if (!perda) return;
      }
      try {
        await move.mutateAsync({
          lead_ids: leadIds,
          pipeline_id: effectivePipelineId,
          stage_id: stageId,
          source_pipeline_id: sourcePipelineId,
          entry_ids: entryIds,
        });
        toast.success(sourcePipelineId ? `${entryIds?.length ?? 0} negócios movidos` : `${leadIds.length} leads adicionados ao funil`);
        onOpenChange(false);
        onSuccess();
      } catch (error) {
        notifyError(error, {
          fallback: sourcePipelineId ? "Não foi possível mover os negócios." : "Não foi possível adicionar ao funil.",
        });
      }
    } finally {
      enviando.current = false;
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{sourcePipelineId ? "Mover negócios" : "Adicionar ao funil"}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4 py-4">
          <div className="space-y-2">
            <label className="text-sm font-medium">Funil</label>
            <Select
              value={effectivePipelineId}
              onValueChange={(v) => { setPipelineId(v); setStageId(""); }}
            >
              <SelectTrigger><SelectValue placeholder="Selecionar funil" /></SelectTrigger>
              <SelectContent>
                {systemFunnels.length > 0 && (
                  <SelectGroup>
                    <SelectLabel>Padrão</SelectLabel>
                    {systemFunnels.map((f) => (
                      <SelectItem key={f.id} value={f.id}>{f.name}</SelectItem>
                    ))}
                  </SelectGroup>
                )}
                {customFunnels.length > 0 && (
                  <>
                    {systemFunnels.length > 0 && <SelectSeparator />}
                    <SelectGroup>
                      <SelectLabel>Personalizados</SelectLabel>
                      {customFunnels.map((f) => (
                        <SelectItem key={f.id} value={f.id}>{f.name}</SelectItem>
                      ))}
                    </SelectGroup>
                  </>
                )}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <label className="text-sm font-medium">Etapa</label>
            <Select value={stageId} onValueChange={setStageId}>
              <SelectTrigger><SelectValue placeholder="Selecionar etapa" /></SelectTrigger>
              <SelectContent>
                {stages.map((s) => (
                  <SelectItem
                    key={s.id}
                    value={s.id}
                    disabled={!podePerda && isEtapaDePerda(s)}
                    title={
                      !podePerda && isEtapaDePerda(s)
                        ? ETAPA_DE_PERDA_INDISPONIVEL
                        : undefined
                    }
                  >
                    {s.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
        <DialogFooter>
          <Button onClick={handleSubmit} disabled={!stageId || move.isPending}>
            {move.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
            {sourcePipelineId ? "Mover" : "Adicionar ao funil"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function BulkAssignDialog({
  open,
  onOpenChange,
  leadIds,
  onSuccess,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  leadIds: string[];
  onSuccess: () => void;
}) {
  const [responsibleId, setResponsibleId] = useState<string>("none");
  const { data: members = [] } = useTeamMembers();
  const mutation = useBulkAssign();
  const active = members.filter((m: any) => m.is_active);

  const handleSubmit = async () => {
    const id = responsibleId === "none" ? null : responsibleId;
    try {
      await mutation.mutateAsync({
        lead_ids: leadIds,
        responsible_id: id,
        sdr_id: id,
        sale_responsible_id: id,
      });
      toast.success(`${leadIds.length} leads atribuídos`);
      onOpenChange(false);
      onSuccess();
    } catch (caught) {
      notifyError(caught, { fallback: "Não foi possível atribuir leads." });
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Atribuir {leadIds.length} leads</DialogTitle>
        </DialogHeader>
        <div className="py-4 space-y-2">
          <label className="text-sm font-medium">Responsável</label>
          <Select value={responsibleId} onValueChange={setResponsibleId}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="none">Remover responsável</SelectItem>
              {active.map((m: any) => (
                <SelectItem key={m.id} value={m.id}>{m.name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <DialogFooter>
          <Button onClick={handleSubmit} disabled={mutation.isPending}>
            {mutation.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
            Atribuir
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function BulkTagDialog({
  open,
  onOpenChange,
  leadIds,
  onSuccess,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  leadIds: string[];
  onSuccess: () => void;
}) {
  const [addTags, setAddTags] = useState<string[]>([]);
  const { data: tags = [] } = useTags();
  const mutation = useBulkTag();

  const toggleTag = (id: string) => {
    setAddTags((prev) =>
      prev.includes(id) ? prev.filter((t) => t !== id) : [...prev, id],
    );
  };

  const handleSubmit = async () => {
    try {
      await mutation.mutateAsync({
        lead_ids: leadIds,
        add_tag_ids: addTags,
        remove_tag_ids: [],
      });
      toast.success(`Tags adicionadas a ${leadIds.length} leads`);
      onOpenChange(false);
      setAddTags([]);
      onSuccess();
    } catch (caught) {
      notifyError(caught, { fallback: "Não foi possível aplicar tags." });
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Tags para {leadIds.length} leads</DialogTitle>
        </DialogHeader>
        <div className="py-4">
          <div className="flex flex-wrap gap-2">
            {tags.map((tag: any) => (
              <button
                key={tag.id}
                onClick={() => toggleTag(tag.id)}
                type="button"
                aria-pressed={addTags.includes(tag.id)}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                  addTags.includes(tag.id)
                    ? "border-primary/50 bg-primary-soft text-primary-soft-foreground"
                    : "border-border text-muted-foreground hover:border-primary/50",
                )}
              >
                {addTags.includes(tag.id) && <CheckCircle2 className="h-3 w-3" />}
                <span
                  className="h-2 w-2 rounded-full"
                  style={{ backgroundColor: tag.color }}
                />
                {tag.name}
              </button>
            ))}
          </div>
        </div>
        <DialogFooter>
          <Button onClick={handleSubmit} disabled={!addTags.length || mutation.isPending}>
            {mutation.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
            Aplicar {addTags.length} tags
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function BulkDeleteDialog({
  open,
  onOpenChange,
  leadIds,
  count,
  onSuccess,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  leadIds: string[];
  count: number;
  onSuccess: () => void;
}) {
  const mutation = useBulkDelete();
  // Seleção grande não se apaga com um clique: dezenas ou milhares de clientes
  // de uma vez pedem a palavra digitada, como no GitHub ao apagar um repositório.
  const [confirmacao, setConfirmacao] = useState("");
  const exigeDigitar = count > LIMITE_EXCLUIR_SEM_DIGITAR;
  const liberado = !exigeDigitar || confirmacao.trim().toUpperCase() === PALAVRA_EXCLUIR;
  useEffect(() => { if (!open) setConfirmacao(""); }, [open]);

  const handleDelete = async () => {
    try {
      await mutation.mutateAsync({ lead_ids: leadIds });
      toast.success(`${count} leads movidos para a lixeira`);
      onOpenChange(false);
      onSuccess();
    } catch (caught) {
      notifyError(caught, { fallback: "Não foi possível excluir leads." });
    }
  };

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Excluir {count} leads</AlertDialogTitle>
          <AlertDialogDescription>
            Os leads serão movidos para a lixeira e podem ser restaurados em até 30 dias.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {exigeDigitar && (
          <div className="flex flex-col gap-1.5">
            <label htmlFor="confirma-exclusao" className="text-xs text-muted-foreground">
              São muitos leads de uma vez. Digite <strong className="text-foreground">{PALAVRA_EXCLUIR}</strong> para confirmar.
            </label>
            <Input
              id="confirma-exclusao"
              value={confirmacao}
              onChange={(e) => setConfirmacao(e.target.value)}
              autoComplete="off"
              aria-label="Digite EXCLUIR para confirmar"
            />
          </div>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>Cancelar</AlertDialogCancel>
          <AlertDialogAction
            onClick={handleDelete}
            disabled={!liberado || mutation.isPending}
            className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
          >
            {mutation.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
            Excluir {count} leads
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function BulkExportDialog({
  open,
  onOpenChange,
  leadIds,
  pipelineId,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  leadIds: string[];
  pipelineId?: string;
}) {
  // Preserva o contexto do kanban para o rollout de detalhes da Ventimais.
  // Na lista de leads (sem pipelineId), segue a exportação global da seleção.
  const [format, setFormat] = useState<"csv" | "xlsx">("csv");
  const { exportLeads, isExporting } = useExportLeads();

  const handleExport = async () => {
    try {
      const { count, unit } = await exportLeads({ format, leadIds, ...(pipelineId ? { pipelineId } : {}) });
      if (count === 0) {
        toast.message(unit ? "Nenhum negócio exportado." : "Nenhum lead exportado.");
      } else {
        toast.success(`${count} ${unit ? (count === 1 ? "negócio" : "negócios") : (count === 1 ? "lead" : "leads")} exportado${count === 1 ? "" : "s"}`);
      }
      onOpenChange(false);
    } catch (e) {
      notifyError(e, { fallback: "Não foi possível exportar leads." });
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!isExporting) onOpenChange(o); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Exportar {leadIds.length} leads</DialogTitle>
        </DialogHeader>
        <div className="py-4 space-y-2">
          <label className="text-sm font-medium">Formato</label>
          <Select value={format} onValueChange={(v) => setFormat(v as "csv" | "xlsx")}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="csv">CSV</SelectItem>
              <SelectItem value="xlsx">Excel (.xlsx)</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <DialogFooter>
          <Button onClick={handleExport} disabled={isExporting || leadIds.length === 0}>
            {isExporting && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
            Exportar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Confirmação de exclusão de NEGÓCIOS dentro de um funil (SCRUM-611).
 *
 * Irmã do `BulkDeleteDialog`, e deliberadamente separada dele: o texto é a
 * metade do conserto. O diálogo antigo dizia "Excluir N leads" e "serão movidos
 * para a lixeira" — verdade, mas lida por quem tinha marcado um card de
 * NEGÓCIO. Aqui a primeira linha diz o que sai, e a segunda diz, em negrito, o
 * que FICA.
 */
function BulkExcluirNegociosDialog({
  open,
  onOpenChange,
  leadIds,
  count,
  pipelineId,
  nomeDoFunil,
  entryIds,
  onSuccess,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  leadIds: string[];
  count: number;
  pipelineId: string;
  nomeDoFunil?: string;
  /** Os cards marcados, para virarem poeira. Ausente: somem sem efeito. */
  entryIds?: string[];
  onSuccess: () => void;
}) {
  const mutation = useBulkRemoverNegocios();
  const plural = count === 1 ? "negócio" : "negócios";

  const handleDelete = async () => {
    // Cópia dos cards antes de excluir; só vira poeira se algo foi excluído.
    const poeira = prepararDissolucao(entryIds ?? []);
    try {
      const apagados = await mutation.mutateAsync({ lead_ids: leadIds, pipeline_id: pipelineId });
      // Zero linhas com sucesso = RLS recusou em silêncio, ou outra aba já
      // apagou. Dizer "excluído" ali seria mentir para quem continua vendo os
      // cards na tela.
      if (apagados === 0) {
        toast.error("Nada foi excluído — sem permissão, ou os cards já não estavam mais aqui.");
      } else {
        poeira.dissolver();
        toast.success(`${apagados} ${apagados === 1 ? "negócio excluído" : "negócios excluídos"}`);
      }
      onOpenChange(false);
      onSuccess();
    } catch (error) {
      notifyError(error, {
        fallback: count === 1 ? "Não foi possível excluir o negócio." : "Não foi possível excluir os negócios.",
      });
    }
  };

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            Excluir {count} {plural}
            {nomeDoFunil ? ` de "${nomeDoFunil}"` : ""}?
          </AlertDialogTitle>
          <AlertDialogDescription>
            {count === 1 ? "O card sai" : "Os cards saem"} deste funil.{" "}
            <strong>
              {count === 1 ? "A pessoa continua" : "As pessoas continuam"} na base
            </strong>
            , com a ficha, a conversa e os negócios dos outros funis.{" "}
            <strong>Não há como desfazer</strong> — negócio não vai para a lixeira.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={mutation.isPending}>Cancelar</AlertDialogCancel>
          <AlertDialogAction
            onClick={(e) => {
              // `preventDefault` porque o AlertDialogAction fecha no clique:
              // sem isto, uma recusa da RLS apagaria a mensagem junto com a
              // tela. Quem fecha é o handler.
              e.preventDefault();
              void handleDelete();
            }}
            disabled={mutation.isPending}
            className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
          >
            {mutation.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
            Excluir {count} {plural}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
