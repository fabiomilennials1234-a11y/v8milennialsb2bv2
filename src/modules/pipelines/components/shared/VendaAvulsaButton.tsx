import { useId, useRef, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ReceiptText } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { supabase } from "@/integrations/supabase/client";
import { formatBRL, maskCurrencyInput, parseCurrencyInput } from "@/lib/format";
import { isMissingSchemaError } from "@/lib/rpc-errors";
import { useAuth, useFeaturePermission, useOrganization, useTeamMembers } from "@/modules/identity";
import { useFeatureFlag } from "@/modules/platform/feature-flags";
import { notifyError } from "@/shared/errors";

const SEM_VENDEDOR = "sem-vendedor";
const TODOS = "todos";
const PAGE_SIZE = 10;

type Venda = { id: string; title: string; value: number | null; closed_at: string | null; owner_id: string | null };
type VendasDoMes = { total: number; quantidade: number; vendas: Venda[] };

// Códigos levantados por registrar_venda_avulsa / listar_vendas_avulsas
// (20280131120000). O banco decide; a tela só traduz.
const ERROS: Record<string, string> = {
  feature_disabled: "A venda avulsa não está ligada neste funil.",
  access_denied: "Você não tem permissão para registrar vendas avulsas neste funil.",
  invalid_seller: "Escolha um vendedor ativo da equipe.",
  invalid_sale_title: "Informe o nome da venda, com até 160 caracteres.",
  invalid_sale_value: "Informe um valor maior que zero, com até duas casas decimais.",
  invalid_sale_date: "Informe uma data de venda que não seja futura.",
  request_conflict: "Esta venda não pôde ser confirmada. Confira a lista antes de lançar de novo.",
};

function vendaAvulsaErro(error: unknown): string | undefined {
  const e = (error ?? {}) as { message?: string; code?: string };
  if (isMissingSchemaError(e)) return "A venda avulsa ainda não está disponível neste ambiente.";
  return Object.entries(ERROS).find(([code]) => e.message?.includes(code))?.[1];
}

/**
 * Aparece em todos os funis da org com a flag `venda_avulsa`; um funil com
 * `config.venda_avulsa = false` fica de fora. O banco confere o mesmo gate.
 */
export function VendaAvulsaButton({ pipelineId, pipelineName, ligadaNoFunil }: {
  pipelineId: string;
  pipelineName: string;
  ligadaNoFunil: boolean;
}) {
  const { enabled } = useFeatureFlag("venda_avulsa");
  if (!enabled || !ligadaNoFunil) return null;

  return <VendaAvulsaAction pipelineId={pipelineId} pipelineName={pipelineName} />;
}

function VendaAvulsaAction({ pipelineId, pipelineName }: { pipelineId: string; pipelineName: string }) {
  const { user } = useAuth();
  const { allowed, isLoading } = useFeaturePermission("pipeline.move_cards");
  const [open, setOpen] = useState(false);
  const canRegister = !!user && allowed && !isLoading;

  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}>
        <ReceiptText className="size-4" aria-hidden />
        {canRegister ? "Registrar venda avulsa" : "Vendas avulsas"}
      </Button>
      {open && (
        <VendaAvulsaDialog pipelineId={pipelineId} pipelineName={pipelineName} mayRegister={canRegister}
          onClose={() => setOpen(false)} />
      )}
    </>
  );
}

function VendaAvulsaDialog({ pipelineId, pipelineName, mayRegister, onClose }: {
  pipelineId: string;
  pipelineName: string;
  mayRegister: boolean;
  onClose: () => void;
}) {
  const { timezone, teamMemberId } = useOrganization();
  const { allowed: canViewAll, isLoading: loadingVisibility } = useFeaturePermission("pipeline.view_all");
  const { data: members = [] } = useTeamMembers();
  const queryClient = useQueryClient();
  const formId = useId();
  const requestId = useRef<string | null>(null);
  const saving = useRef(false);
  const [isSaving, setIsSaving] = useState(false);
  const [title, setTitle] = useState("");
  const [value, setValue] = useState("");
  const [date, setDate] = useState("");
  const [owner, setOwner] = useState<string | null>(null);
  const [month, setMonth] = useState("");
  const [sellerFilter, setSellerFilter] = useState(TODOS);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const tz = timezone || "America/Sao_Paulo";
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: tz }).format(new Date());
  const selectedMonth = month || today.slice(0, 7);
  const saleDate = date || today;
  const activeMembers = members.filter((member) => member.is_active);
  // Sem pipeline.view_all o banco grava a venda em nome de quem lança e recusa
  // outro vendedor; a tela só evita oferecer a escolha.
  const seller = canViewAll
    ? owner ?? (activeMembers.some((member) => member.id === teamMemberId) ? teamMemberId : SEM_VENDEDOR)
    : teamMemberId;
  const canRegister = mayRegister && !loadingVisibility && (!!seller || canViewAll);
  const queryKey = ["vendas-avulsas", pipelineId] as const;
  const ownerFilter = canViewAll ? sellerFilter : TODOS;

  const sales = useQuery({
    queryKey: [...queryKey, selectedMonth, ownerFilter],
    enabled: !loadingVisibility,
    queryFn: async (): Promise<VendasDoMes> => {
      // O escopo do vendedor é do banco: sem pipeline.view_all, a lista volta
      // só com as vendas de quem consulta, qualquer que seja o filtro.
      const { data, error } = await supabase.rpc("listar_vendas_avulsas" as never, {
        p_pipeline_id: pipelineId,
        p_mes: `${selectedMonth}-01`,
        p_owner_id: ownerFilter === TODOS || ownerFilter === SEM_VENDEDOR ? null : ownerFilter,
        p_sem_vendedor: ownerFilter === SEM_VENDEDOR,
      } as never);
      if (error) throw error;
      return data as unknown as VendasDoMes;
    },
  });

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving.current || !canRegister) return;

    const amount = parseCurrencyInput(value);
    if (!title.trim() || amount <= 0 || amount > 9_999_999_999.99 || saleDate > today) {
      toast.error("Informe o nome, um valor positivo e a data da venda até hoje.");
      return;
    }

    saving.current = true;
    setIsSaving(true);
    requestId.current ??= crypto.randomUUID();
    try {
      // O id do formulário vira o id do negócio: reenviar depois de perder a
      // resposta devolve a venda da primeira gravação, sem duplicar.
      const { error } = await supabase.rpc("registrar_venda_avulsa" as never, {
        p_pipeline_id: pipelineId,
        p_request_id: requestId.current,
        p_title: title.trim(),
        p_value: amount,
        p_sold_on: saleDate,
        p_owner_id: seller === SEM_VENDEDOR ? null : seller,
      } as never);
      if (error) throw error;

      requestId.current = null;
      setTitle("");
      setValue("");
      setDate("");
      setMonth(saleDate.slice(0, 7));
      setSellerFilter(TODOS);
      setVisibleCount(PAGE_SIZE);
      toast.success("Venda avulsa registrada");
      void queryClient.invalidateQueries({ queryKey });
    } catch (error) {
      notifyError(error, {
        fallback: "Não foi possível registrar a venda avulsa.",
        message: vendaAvulsaErro(error),
        context: { feature: "venda_avulsa" },
      });
    } finally {
      saving.current = false;
      setIsSaving(false);
    }
  }

  const rows = sales.data?.vendas ?? [];
  const dateFormat = new Intl.DateTimeFormat("pt-BR", { timeZone: tz });

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !saving.current) onClose(); }}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{canRegister ? "Registrar venda avulsa" : "Vendas avulsas"}</DialogTitle>
          <DialogDescription>{pipelineName} · Controle separado do faturamento oficial</DialogDescription>
        </DialogHeader>
        {canRegister && (
          <form className="space-y-4" onSubmit={(event) => void submit(event)}>
            <fieldset className="space-y-4" disabled={isSaving} onChange={() => { requestId.current = null; }}>
              <div className="space-y-2">
                <Label htmlFor={`${formId}-title`}>Nome da venda</Label>
                <Input id={`${formId}-title`} value={title} maxLength={160} required
                  onChange={(event) => setTitle(event.target.value)} />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-2">
                  <Label htmlFor={`${formId}-value`}>Valor (R$)</Label>
                  <Input id={`${formId}-value`} inputMode="numeric" placeholder="0,00"
                    value={value} maxLength={16} required
                    onChange={(event) => setValue(maskCurrencyInput(event.target.value))} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor={`${formId}-date`}>Data da venda</Label>
                  <Input id={`${formId}-date`} type="date" value={saleDate} max={today} required
                    onChange={(event) => setDate(event.target.value)} />
                </div>
              </div>
              {canViewAll && (
                <div className="space-y-2">
                  <Label htmlFor={`${formId}-seller`}>Vendedor</Label>
                  <Select value={seller ?? SEM_VENDEDOR} disabled={isSaving}
                    onValueChange={(id) => { requestId.current = null; setOwner(id); }}>
                    <SelectTrigger id={`${formId}-seller`}><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value={SEM_VENDEDOR}>Sem vendedor</SelectItem>
                      {activeMembers.map((member) => <SelectItem key={member.id} value={member.id}>{member.name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              )}
            </fieldset>
            <DialogFooter>
              <Button type="submit" disabled={isSaving}>{isSaving ? "Registrando…" : "Registrar venda"}</Button>
            </DialogFooter>
          </form>
        )}
        <section className="space-y-3 border-t pt-3" aria-label="Vendas registradas">
          <h3 className="text-sm font-semibold">Vendas registradas</h3>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor={`${formId}-month`}>Mês</Label>
              <Input id={`${formId}-month`} type="month" value={selectedMonth}
                onChange={(event) => { setMonth(event.target.value); setVisibleCount(PAGE_SIZE); }} />
            </div>
            {canViewAll && (
              <div className="space-y-2">
                <Label htmlFor={`${formId}-seller-filter`}>Filtrar por vendedor</Label>
                <Select value={sellerFilter} onValueChange={(id) => { setSellerFilter(id); setVisibleCount(PAGE_SIZE); }}>
                  <SelectTrigger id={`${formId}-seller-filter`}><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value={TODOS}>Todos</SelectItem>
                    <SelectItem value={SEM_VENDEDOR}>Sem vendedor</SelectItem>
                    {members.map((member) => <SelectItem key={member.id} value={member.id}>{member.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            )}
          </div>
          {sales.isFetching && !sales.data && <p className="text-sm text-muted-foreground">Carregando vendas…</p>}
          {sales.isError && (
            <Button variant="ghost" size="sm" onClick={() => void sales.refetch()}>
              Tentar carregar vendas novamente
            </Button>
          )}
          {sales.isSuccess && (
            <div className="flex items-center justify-between rounded-lg bg-muted px-3 py-2 text-sm">
              <span>Total de vendas avulsas ({sales.data.quantidade})</span>
              <strong className="tabular-nums">{formatBRL(sales.data.total, 2)}</strong>
            </div>
          )}
          <ul className="divide-y">
            {rows.slice(0, visibleCount).map((sale) => (
              <li key={sale.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                <div className="min-w-0">
                  <p className="break-words font-medium">{sale.title}</p>
                  <p className="text-xs text-muted-foreground">
                    {sale.closed_at && dateFormat.format(new Date(sale.closed_at))}
                    {" · "}
                    {sale.owner_id ? members.find((member) => member.id === sale.owner_id)?.name ?? "Vendedor indisponível" : "Sem vendedor"}
                  </p>
                </div>
                <span className="shrink-0 font-medium tabular-nums">{formatBRL(sale.value ?? 0, 2)}</span>
              </li>
            ))}
          </ul>
          {rows.length > visibleCount && (
            <Button variant="outline" size="sm" onClick={() => setVisibleCount((count) => count + PAGE_SIZE)}>
              Mostrar mais vendas
            </Button>
          )}
        </section>
      </DialogContent>
    </Dialog>
  );
}
