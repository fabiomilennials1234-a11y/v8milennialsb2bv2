import { useState } from "react";
import { ArrowLeft, ArrowRight, Check, Layers, Loader2 } from "lucide-react";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useCurrentTeamMember } from "@/modules/identity";
import { notifyError } from "@/shared/errors";
import {
  useApplyFunnelModel,
  useFunnelModels,
  type FunnelModel,
  type FunnelModelVariant,
} from "@/modules/pipelines/hooks/custom/useFunnelModels";

interface Props {
  open: boolean;
  onOpenChange: (v: boolean) => void;
}

function plural(n: number, one: string, many: string) {
  return `${n} ${n === 1 ? one : many}`;
}

/**
 * Só master. Tela 1: modelo (Opala, Mustang). Tela 2: variação. Confirmar cria
 * na org atual todos os funis e etapas da variação. O gate de master é do
 * chamador (e do banco: RLS + RPC), este componente não decide permissão.
 */
export function ApplyFunnelModelModal({ open, onOpenChange }: Props) {
  const { data: teamMember } = useCurrentTeamMember();
  const { data: models = [], isLoading, isError } = useFunnelModels(open);
  const apply = useApplyFunnelModel();

  const [model, setModel] = useState<FunnelModel | null>(null);
  const [variant, setVariant] = useState<FunnelModelVariant | null>(null);

  const organizationId = teamMember?.organization_id;

  const handleClose = () => {
    onOpenChange(false);
    setModel(null);
    setVariant(null);
  };

  const handlePickModel = (next: FunnelModel) => {
    setModel(next);
    setVariant(next.variants[0] ?? null);
  };

  const variantPipelines = (m: FunnelModel, v: FunnelModelVariant) =>
    m.pipelines.filter((p) => v.pipeline_keys.includes(p.key));

  const handleConfirm = async () => {
    if (!model || !variant || !organizationId) return;
    try {
      const result = await apply.mutateAsync({
        organizationId,
        modelKey: model.key,
        variantKey: variant.key,
      });
      const created = result.created.length;
      const skipped = result.skipped.length;
      if (created === 0) {
        toast.info("Esses funis já existem nesta org. Nada foi criado.");
      } else {
        toast.success(
          `${plural(created, "funil criado", "funis criados")}`
            + (skipped > 0 ? ` · ${plural(skipped, "já existia", "já existiam")}` : ""),
        );
      }
      handleClose();
    } catch (error) {
      notifyError(error, { fallback: "Não foi possível aplicar o modelo de funil." });
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => (v ? onOpenChange(true) : handleClose())}>
      <DialogContent className="overflow-hidden p-0 sm:max-w-[560px]">
        <DialogHeader className="px-6 pb-2 pt-6">
          <DialogTitle className="text-xl font-extrabold tracking-[-0.03em]">
            {model ? `Modelo ${model.label}` : "Modelo de funil"}
          </DialogTitle>
        </DialogHeader>

        {!model ? (
          <div className="px-6 pb-6">
            <p className="mb-4 text-sm text-muted-foreground">
              Escolha o modelo. Na próxima tela você define a variação.
            </p>

            {isLoading && (
              <div className="grid place-items-center py-10" role="status" aria-label="Carregando modelos">
                <Loader2 className="size-5 animate-spin text-muted-foreground" aria-hidden />
              </div>
            )}
            {isError && (
              <p className="py-6 text-center text-sm text-destructive">
                Não foi possível carregar os modelos.
              </p>
            )}
            {!isLoading && !isError && models.length === 0 && (
              <p className="py-6 text-center text-sm text-muted-foreground">
                Nenhum modelo disponível.
              </p>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {models.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => handlePickModel(item)}
                  className={cn(
                    "group flex flex-col items-start gap-2.5 rounded-2xl border border-border bg-card p-4 text-left",
                    "transition-[transform,box-shadow,border-color] duration-200 hover:-translate-y-0.5 hover:border-primary/40 hover:shadow-relevo",
                    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:hover:translate-y-0",
                  )}
                >
                  <div
                    className="grid h-10 w-10 place-items-center rounded-[14px]"
                    style={{ backgroundColor: `color-mix(in srgb, ${item.color} 14%, transparent)` }}
                  >
                    <Layers className="h-5 w-5" style={{ color: item.color }} aria-hidden />
                  </div>
                  <div>
                    <p className="text-sm font-bold tracking-[-0.01em]">{item.label}</p>
                    <p className="mt-0.5 line-clamp-3 text-xs text-muted-foreground">{item.description}</p>
                  </div>
                  <ArrowRight className="h-4 w-4 self-end text-muted-foreground opacity-0 transition-[opacity,transform] group-hover:translate-x-0.5 group-hover:opacity-100" aria-hidden />
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="max-h-[70vh] space-y-4 overflow-y-auto px-6 pb-6">
            <button
              type="button"
              onClick={() => {
                setModel(null);
                setVariant(null);
              }}
              className="-ml-1 inline-flex items-center gap-1 rounded-full px-1 py-0.5 text-xs font-semibold text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
              Voltar
            </button>

            <div role="radiogroup" aria-label="Variação do modelo" className="space-y-2">
              {model.variants.map((item) => {
                const selected = variant?.key === item.key;
                return (
                  <button
                    key={item.key}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    onClick={() => setVariant(item)}
                    className={cn(
                      "flex w-full items-start gap-3 rounded-2xl border p-3.5 text-left transition-colors",
                      "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      selected
                        ? "border-primary/60 bg-primary-soft"
                        : "border-border bg-card hover:border-primary/40",
                    )}
                  >
                    <span
                      className={cn(
                        "mt-0.5 grid size-4 shrink-0 place-items-center rounded-full border",
                        selected ? "border-primary bg-primary text-primary-foreground" : "border-border",
                      )}
                      aria-hidden
                    >
                      {selected && <Check className="size-3" />}
                    </span>
                    <span className="min-w-0">
                      <span className="block text-sm font-bold tracking-[-0.01em]">{item.label}</span>
                      <span className="mt-0.5 block text-xs text-muted-foreground">{item.description}</span>
                    </span>
                  </button>
                );
              })}
            </div>

            {variant && (
              <div className="rounded-2xl bg-muted/60 p-4">
                <p className="mb-2 text-xs font-semibold text-muted-foreground">
                  Será criado nesta organização
                </p>
                <ul className="space-y-1.5">
                  {variantPipelines(model, variant).map((pipeline) => (
                    <li key={pipeline.key} className="flex items-center justify-between gap-3 text-sm">
                      <span className="min-w-0 truncate font-medium">{pipeline.name}</span>
                      <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                        {plural(pipeline.stages.length, "etapa", "etapas")}
                      </span>
                    </li>
                  ))}
                </ul>
                <p className="mt-3 text-[11px] text-muted-foreground">
                  Funil que já existe na org é mantido, nada é duplicado.
                </p>
              </div>
            )}

            <DialogFooter className="pt-2">
              <Button variant="outline" onClick={handleClose}>
                Cancelar
              </Button>
              <Button
                onClick={handleConfirm}
                disabled={!variant || !organizationId || apply.isPending}
              >
                {apply.isPending && <Loader2 className="animate-spin" />}
                {variant
                  ? `Criar ${plural(variantPipelines(model, variant).length, "funil", "funis")}`
                  : "Criar funis"}
              </Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
