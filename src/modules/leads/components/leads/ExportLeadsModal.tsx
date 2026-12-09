import { useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { useExportLeads, type ExportListFilters } from "../../hooks/useExportLeads";
import { toast } from "sonner";
import { FileDown, Loader2, FileSpreadsheet, FileText, Filter } from "lucide-react";
import { useCanDo } from "@/modules/identity";
import { useVentimaisExportDetails } from "../../hooks/useVentimaisExportDetails";
import { IconChip } from "@/components/ui/bento";
import { notifyError } from "@/shared/errors";
const EXPORT_LIMITS = [
  { value: 100, label: "Os 100 mais recentes" },
  { value: 500, label: "Os 500 mais recentes" },
  { value: 1000, label: "Os 1.000 mais recentes" },
  { value: 5000, label: "Os 5.000 mais recentes" },
  { value: 10000, label: "Os 10.000 mais recentes" },
  { value: 50000, label: "Todos (até 50.000)" },
] as const;

type ExportFormat = "csv" | "xlsx";

interface ExportLeadsContentProps {
  onDone?: () => void;
  pipelineId?: string;
  /** Filtros ativos da lista de leads — quando presentes, a exportação os aplica. */
  listFilters?: ExportListFilters;
}

/** Há algum filtro de lista efetivamente ativo (≠ do estado padrão)? */
function hasActiveListFilters(f?: ExportListFilters): boolean {
  if (!f) return false;
  return (
    (f.searchQuery?.trim()?.length ?? 0) > 0 ||
    (!!f.filterOrigin && f.filterOrigin !== "all") ||
    (!!f.filterQualification && f.filterQualification !== "all") ||
    (!!f.filterResponsible && f.filterResponsible !== "all") ||
    !!f.filterUf ||
    (!!f.filterAgenda && f.filterAgenda !== "all") ||
    !!f.createdFrom ||
    !!f.createdTo ||
    // Aba de filtros da Ficha do Parceiro: sem isto, ligar só "Situação" faria o
    // modal dizer "sem filtros" ao exportar a lista já recortada.
    (f.filterSituacao?.length ?? 0) > 0 ||
    (f.filterCidades?.length ?? 0) > 0 ||
    (f.filterTagIds?.length ?? 0) > 0 ||
    (!!f.filterNegocios && f.filterNegocios !== "all") ||
    (!!f.filterTelefone && f.filterTelefone !== "all")
  );
}

export function ExportLeadsContent({ onDone, listFilters, pipelineId }: ExportLeadsContentProps) {
  const [format, setFormat] = useState<ExportFormat>("xlsx");
  const [limit, setLimit] = useState<number>(5000);
  const { exportLeads, isExporting } = useExportLeads();
  const { allowed: canExport } = useCanDo("export_leads");
  const filtersActive = hasActiveListFilters(listFilters);
  const details = useVentimaisExportDetails();
  const detailed = !!pipelineId && format === "xlsx" && details.enabled;

  const handleExport = async () => {
    if (!canExport) {
      toast.error("Você não tem permissão para exportar leads");
      return;
    }
    try {
      const { count, unit } = await exportLeads({
        format,
        pipelineId,
        limit: limit === 50000 ? 50_000 : limit,
        listFilters,
      });
      toast.success(`${count} ${unit ?? "leads"} exportados com sucesso.`);
      onDone?.();
    } catch (e) {
      console.error("Export error:", e);
      notifyError(e, { fallback: "Não foi possível exportar. Tente novamente." });
    }
  };

  return (
    <div className="space-y-6 py-2">
      <div className="space-y-3">
        <Label>Formato</Label>
        <RadioGroup
          value={format}
          onValueChange={(v) => setFormat(v as ExportFormat)}
          className="flex gap-4"
        >
          <div className="flex items-center gap-2">
            <RadioGroupItem value="xlsx" id="fmt-xlsx" />
            <Label htmlFor="fmt-xlsx" className="flex items-center gap-2 font-normal cursor-pointer">
              <FileSpreadsheet className="w-4 h-4 text-success-strong" />
              Excel (.xlsx)
            </Label>
          </div>
          <div className="flex items-center gap-2">
            <RadioGroupItem value="csv" id="fmt-csv" />
            <Label htmlFor="fmt-csv" className="flex items-center gap-2 font-normal cursor-pointer">
              <FileText className="w-4 h-4 text-muted-foreground" />
              CSV
            </Label>
          </div>
        </RadioGroup>
      </div>
      <div className="space-y-3">
        <Label>Quantidade (os mais recentes)</Label>
        <RadioGroup
          value={String(limit)}
          onValueChange={(v) => setLimit(Number(v))}
          className="grid grid-cols-1 gap-2"
        >
          {EXPORT_LIMITS.map((opt) => (
            <div key={opt.value} className="flex items-center gap-2">
              <RadioGroupItem value={String(opt.value)} id={`limit-${opt.value}`} />
              <Label htmlFor={`limit-${opt.value}`} className="font-normal cursor-pointer">
                {opt.label}
              </Label>
            </div>
          ))}
        </RadioGroup>
      </div>
      {filtersActive && (
        <div className="flex items-start gap-2 rounded-xl border border-primary/25 bg-primary-soft px-3 py-2 text-xs text-primary-soft-foreground">
          <Filter className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>Os filtros ativos da lista serão aplicados à exportação.</span>
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        {detailed ? "O Excel inclui os negócios deste kanban, suas informações, observações, campos personalizados e comentários com autor e data. O histórico completo fica na aba Comentários." : <>
        O arquivo inclui todos os dados: lead (nome, empresa, contato, prioridade, origem, UTMs, datas),
        etapa e datas de cada funil da organização, valores, responsáveis e notas.
        </>}
      </p>
      <div className="flex justify-end gap-2 pt-2">
        <Button variant="outline" onClick={() => onDone?.()} disabled={isExporting}>
          Cancelar
        </Button>
        <Button onClick={handleExport} disabled={isExporting || !canExport || (!!pipelineId && details.isLoading)}>
          {isExporting ? (
            <>
              <Loader2 className="w-4 h-4 mr-2 animate-spin" />
              Exportando...
            </>
          ) : (
            <>
              <FileDown className="w-4 h-4 mr-2" />
              Exportar
            </>
          )}
        </Button>
      </div>
    </div>
  );
}

interface ExportLeadsModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Filtros ativos da lista de leads — aplicados à exportação. */
  listFilters?: ExportListFilters;
}

export function ExportLeadsModal({ open, onOpenChange, listFilters }: ExportLeadsModalProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2.5">
            <IconChip icon={FileDown} tone="gold" />
            Exportar leads
          </DialogTitle>
        </DialogHeader>
        <ExportLeadsContent onDone={() => onOpenChange(false)} listFilters={listFilters} />
      </DialogContent>
    </Dialog>
  );
}
