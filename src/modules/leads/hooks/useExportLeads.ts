import type { ExportLeadsOptions } from '../lib/export-types';
export type { ExportLeadsOptions, ExportStageFilter, ExportListFilters } from '../lib/export-types';
import { useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useOrganization } from "@/modules/identity";
import { useCanDo } from "@/modules/identity";
import { applyLeadListFilters } from "../lib/lead-list-filters";
import { fonteDeLeads } from "../lib/leads-fonte";
import { coDonosDoFiltro } from "./useLeadOwners";
import { loadVentimaisExport, readExportPages } from "../lib/load-ventimais-export";
import { buildVentimaisWorkbook } from "../lib/ventimais-export";
import { fetchByIdBatches } from "../lib/export-batching";
import {
  buildCustomFieldColumns,
  buildExportHeaders,
  buildFunnelCells,
  isStageUuid,
  orderPipelinesForExport,
  pickLatestEntryPerFunnel,
  type ExportPipeline,
  type ExportPipelineEntry,
  type ExportPipelineStage,
} from "../lib/export-columns";
const CUSTOM_FIELD_BATCH_SIZE = 200;

async function loadCustomFieldColumns(organizationId: string, leadIds: string[]) {
  if (!leadIds.length) return buildCustomFieldColumns([], []);

  try {
    const fields = await readExportPages((from, to) => supabase
      .from("lead_custom_fields")
      .select("id, field_name, display_order, created_at")
      .eq("organization_id", organizationId)
      .order("id")
      .range(from, to));
    const values: Array<{ lead_id: string; field_id: string; value: string | null }> = [];
    if (!fields.length) return buildCustomFieldColumns([], []);
    for (let i = 0; i < leadIds.length; i += CUSTOM_FIELD_BATCH_SIZE) {
      const batch = leadIds.slice(i, i + CUSTOM_FIELD_BATCH_SIZE);
      values.push(...await readExportPages((from, to) => supabase
        .from("lead_custom_field_values")
        .select("lead_id, field_id, value, leads!inner(organization_id), lead_custom_fields!inner(organization_id)")
        .eq("leads.organization_id", organizationId)
        .eq("lead_custom_fields.organization_id", organizationId)
        .in("lead_id", batch)
        .order("id")
        .range(from, to)));
    }
    return buildCustomFieldColumns(fields, values);
  } catch {
    throw new Error("Não foi possível carregar os campos personalizados. Tente novamente.");
  }
}

/**
 * Bloco FIXO do lead no arquivo exportado.
 *
 * SCRUM-635: este const era "lead + os 3 pipes de sistema" (a união de tipo dos
 * 3 cabeçalhos fixos). Os blocos por pipe morreram — agora as colunas de funil
 * são DINÂMICAS, derivadas dos funis reais da org (`pipelines` +
 * `pipeline_stages`), um bloco por funil com o nome dele (ver
 * `../lib/export-columns.ts`). Aqui fica só o que é do lead.
 */
export const EXPORT_LEAD_HEADERS = [
  "ID Lead",
  "Nome",
  "Empresa",
  "Email",
  "Telefone",
  "Faturamento",
  "Segmento",
  "Urgência",
  "Notas",
  "Público de origem",
  "utm_campaign",
  "utm_source",
  "utm_medium",
  "utm_content",
  "utm_term",
  "Data criação lead",
  "Data atualização lead",
  "Data período métricas lead",
  "Responsável (lead)",
  "Data compromisso (lead)",
] as const;

export interface UseExportLeadsResult {
  exportLeads: (options: ExportLeadsOptions) => Promise<{ count: number; unit?: "negócios" }>;
  isExporting: boolean;
}

function slugify(value: string): string {
  return (value || "")
    .toString()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 60) || "etapa";
}

function fmtDate(v: string | null | undefined): string {
  if (v == null || v === "") return "";
  try {
    return new Date(v).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
  } catch {
    return String(v);
  }
}

export function useExportLeads(): UseExportLeadsResult {
  const [isExporting, setIsExporting] = useState(false);
  const { organizationId } = useOrganization();
  const exportPermission = useCanDo("export_leads");

  const exportLeads = async (options: ExportLeadsOptions): Promise<{ count: number; unit?: "negócios" }> => {
    if (!organizationId) {
      throw new Error("Organização não encontrada");
    }
    // Permission check — fail-closed during loading
    if (!exportPermission.allowed) {
      throw new Error(exportPermission.isLoading
        ? "Permissões ainda carregando — tente novamente"
        : "Você não tem permissão para exportar leads");
    }
    setIsExporting(true);
    try {
      const detailed = await loadVentimaisExport(organizationId, options);
      if (detailed) {
        if (!detailed.entries.length) return { count: 0, unit: "negócios" };
        const ExcelJS = await import("exceljs");
        const workbook = new ExcelJS.Workbook();
        buildVentimaisWorkbook(workbook, detailed);
        const buffer = await workbook.xlsx.writeBuffer();
        const url = URL.createObjectURL(new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
        try {
          const a = document.createElement("a");
          a.href = url;
          a.download = `negocios_${slugify(detailed.pipeline.name ?? "kanban")}${options.stageTitle ? `_${slugify(options.stageTitle)}` : ""}_${new Date().toISOString().slice(0, 10)}.xlsx`;
          a.click();
        } finally {
          URL.revokeObjectURL(url);
        }
        return { count: detailed.entries.length, unit: "negócios" };
      }
      const limit = Math.min(options.limit ?? 10_000, 50_000);

      // 0) Funis reais da org — servem tanto à resolução do stageFilter quanto
      //    aos cabeçalhos dinâmicos do arquivo (SCRUM-635).
      const { data: pipelinesData, error: pipelinesError } = await supabase
        .from("pipelines")
        .select("id, name, slug, type")
        .eq("organization_id", organizationId)
        .eq("is_active", true);
      if (pipelinesError) throw pipelinesError;
      const pipelines = orderPipelinesForExport((pipelinesData ?? []) as ExportPipeline[]);
      const pipelineIds = pipelines.map((p) => p.id);

      // Etapas dos funis — sem filtro de is_active de propósito: entry parada
      // em etapa desativada ainda precisa sair com o NOME da etapa, não o cru.
      // `as any` no from: pipeline_stages.pipeline_id (20270906001000) ainda
      // não está no types.ts gerado — mesmo padrão de usePipelines.
      let stages: ExportPipelineStage[] = [];
      if (pipelineIds.length > 0) {
        const { data: stagesData, error: stagesError } = await (supabase.from as any)(
          "pipeline_stages",
        )
          .select("id, pipeline_id, stage_key, name")
          .eq("organization_id", organizationId)
          .in("pipeline_id", pipelineIds);
        if (stagesError) throw stagesError;
        stages = (stagesData ?? []) as ExportPipelineStage[];
      }
      const stagesById = new Map(stages.map((s) => [s.id, s]));
      const stagesByPipelineAndKey = new Map(
        stages.filter((s) => s.pipeline_id && s.stage_key).map((s) => [`${s.pipeline_id}:${s.stage_key}`, s]),
      );

      // 0.25) stageFilter — MOTOR ÚNICO (SCRUM-635): todo modo colapsa em
      //       (pipeline_id, etapa) e resolve direto em `pipeline_entries`.
      let stageLeadIds: string[] | null = null;
      if (options.stageFilter) {
        const sf = options.stageFilter;
        if (!sf.pipelineId) {
          throw new Error("pipelineId é obrigatório no stageFilter");
        }
        const targetPipelineId = sf.pipelineId;

        // `as any` no from: pipeline_entries.stage_id (20270906002000) ainda
        // não está no types.ts gerado — mesmo padrão de usePipelines.
        // Paginado: o PostgREST corta em 1.000 linhas sem erro, e etapas
        // grandes (ex.: 2.958 leads) saíam truncadas.
        const entries = await readExportPages<{ lead_id: string | null }>((from, to) => {
          let entriesQuery = (supabase.from as any)("pipeline_entries")
            .select("lead_id")
            .eq("organization_id", organizationId)
            .eq("pipeline_id", targetPipelineId);
          // Etapa por uuid (canônico) ou stage_key (formato legado dos 3 pipes).
          entriesQuery = isStageUuid(sf.stageId)
            ? entriesQuery.eq("stage_id", sf.stageId)
            : entriesQuery.eq("stage_key", sf.stageId);
          return entriesQuery.order("id").range(from, to);
        });
        stageLeadIds = Array.from(new Set(entries.map((e) => e.lead_id))).filter(Boolean) as string[];

        // Etapa vazia: nada a exportar — retorna sem gerar arquivo.
        if (stageLeadIds.length === 0) {
          return { count: 0 };
        }
      }

      // 0.5) Seleção manual (bulk, SCRUM-633): interseção explícita com o que
      // o stageFilter resolveu (ou o recorte inteiro quando não há stageFilter).
      if (options.leadIds) {
        const sel = new Set(options.leadIds);
        stageLeadIds = stageLeadIds
          ? stageLeadIds.filter((id) => sel.has(id))
          : Array.from(sel);
        if (stageLeadIds.length === 0) {
          return { count: 0 };
        }
      }

      // 1) Leads com todos os campos
      // Espelha os filtros ativos da lista (busca, origem, qualificação,
      // UF) — mesma semântica da tela via helper compartilhado.
      // N donos (Chamado 793f4b05): o recorte por dono inclui co-donos, como na tela.
      const listFilters = options.listFilters
        ? { ...options.listFilters, coOwnedLeadIds: await coDonosDoFiltro(organizationId, options.listFilters) }
        : null;
      const buildLeadsQuery = () => {
        // Situação, cidade, etiquetas e negócios escolhem a FONTE (`leads_ficha`):
        // a exportação sai do mesmo recorte que a tela mostra.
        const q = fonteDeLeads(
          supabase,
          "id, name, company, email, phone, faturamento, segment, urgency, notes, origin, responsible_id, sdr_id, closer_id, compromisso_date, utm_campaign, utm_source, utm_medium, utm_content, utm_term, created_at, updated_at, metrics_period_at",
          listFilters ?? undefined,
        ).eq("organization_id", organizationId);
        return listFilters ? applyLeadListFilters(q, listFilters) : q;
      };

      // Lotes de ids (URL do `.in()` tem teto) + paginação por range (o
      // PostgREST corta em 1.000 linhas). Ordem total estável: created_at, id.
      type LeadRow = Record<string, unknown> & { id: string; created_at: string | null };
      const fetched: LeadRow[] = stageLeadIds
        ? await fetchByIdBatches<LeadRow>(stageLeadIds, (batch, from, to) =>
            buildLeadsQuery()
              .in("id", batch)
              .order("created_at", { ascending: false })
              .order("id")
              .range(from, to) as never,
          )
        : await readExportPages<LeadRow>((from, to) => {
            if (from >= limit) return Promise.resolve({ data: [], error: null });
            return buildLeadsQuery()
              .order("created_at", { ascending: false })
              .order("id")
              .range(from, Math.min(to, limit - 1)) as never;
          });
      // Lotes chegam cada um ordenado; reordena o conjunto e aplica o limite.
      const leadList = fetched
        .sort((a, b) =>
          (b.created_at ?? "").localeCompare(a.created_at ?? "") || a.id.localeCompare(b.id),
        )
        .slice(0, limit);
      const leadIds = leadList.map((l: { id: string }) => l.id);
      const customColumns = await loadCustomFieldColumns(organizationId, leadIds);

      // 2) Team members para nomes
      const { data: members } = await supabase
        .from("team_members")
        .select("id, name")
        .eq("organization_id", organizationId);
      const memberByName: Record<string, string> = {};
      (members ?? []).forEach((m: { id: string; name: string }) => {
        memberByName[m.id] = m.name ?? "";
      });
      const memberName = (id: string | null | undefined) => (id ? memberByName[id] ?? "" : "");

      // 3) Entries de TODOS os funis da org, em lotes de leads — uma query por
      //    lote no lugar das 3 fixas por pipe (SCRUM-635). O desempate por
      //    (funil, lead) segue o legado: updated_at mais recente vence.
      const allEntries: ExportPipelineEntry[] = [];
      if (pipelineIds.length > 0) {
        // Paginado por lote: N funis por lead estouram as 1.000 linhas do PostgREST.
        allEntries.push(
          ...(await fetchByIdBatches<ExportPipelineEntry>(leadIds, (batch, from, to) =>
            // `as any`: pipeline_entries.stage_id fora do types.ts (ver acima).
            (supabase.from as any)("pipeline_entries")
              .select(
                "pipeline_id, lead_id, stage_id, stage_key, assigned_to, notes, closed_at, created_at, updated_at, metadata",
              )
              .eq("organization_id", organizationId)
              .in("lead_id", batch)
              .order("id")
              .range(from, to),
          )),
        );
      }
      const entryByFunnelAndLead = pickLatestEntryPerFunnel(allEntries);

      const cellCtx = { stagesById, stagesByPipelineAndKey, memberName, fmtDate };

      const rows = leadList.map((lead: Record<string, unknown>) => {
        const lid = lead.id as string;
        const row: Record<string, string | number> = {
          "ID Lead": lid ?? "",
          Nome: (lead.name as string) ?? "",
          Empresa: (lead.company as string) ?? "",
          Email: (lead.email as string) ?? "",
          Telefone: (lead.phone as string) ?? "",
          Faturamento: (lead.faturamento as string) ?? "",
          Segmento: (lead.segment as string) ?? "",
          Urgência: (lead.urgency as string) ?? "",
          Notas: (lead.notes as string) ?? "",
          "Público de origem": (lead.origin as string) ?? "",
          utm_campaign: (lead.utm_campaign as string) ?? "",
          utm_source: (lead.utm_source as string) ?? "",
          utm_medium: (lead.utm_medium as string) ?? "",
          utm_content: (lead.utm_content as string) ?? "",
          utm_term: (lead.utm_term as string) ?? "",
          "Data criação lead": fmtDate(lead.created_at as string),
          "Data atualização lead": fmtDate(lead.updated_at as string),
          "Data período métricas lead": fmtDate(lead.metrics_period_at as string),
          "Responsável (lead)": memberName(lead.responsible_id as string),
          "Data compromisso (lead)": fmtDate(lead.compromisso_date as string),
        };
        for (const pipeline of pipelines) {
          const entry = entryByFunnelAndLead.get(`${pipeline.id}:${lid}`);
          Object.assign(row, buildFunnelCells(pipeline.name ?? "", entry, cellCtx));
        }
        Object.assign(row, customColumns.cellsByLead.get(lid));
        return row;
      });

      const dateStamp = new Date().toISOString().slice(0, 10);
      const filename = options.stageFilter
        ? `leads_funil_${slugify(options.stageTitle ?? options.stageFilter.stageId)}_${dateStamp}`
        : `leads_export_${dateStamp}`;
      const headers = [...buildExportHeaders(EXPORT_LEAD_HEADERS, pipelines), ...customColumns.headers];

      if (options.format === "csv") {
        const escape = (v: string | number) => {
          const s = String(v ?? "");
          if (/[,"\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
          return s;
        };
        const customHeaders = new Set(customColumns.headers);
        const headerLine = headers.map(escape).join(",");
        const dataLines = rows.map((row) => headers.map((header) => {
          const value = row[header] ?? "";
          // Excel interpreta texto vindo de CSV como fórmula, mesmo entre aspas.
          const formula = customHeaders.has(header) && /^\s*[=+@-]/.test(String(value));
          return escape(formula ? `'${value}` : value);
        }).join(","));
        const csv = [headerLine, ...dataLines].join("\n");
        const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `${filename}.csv`;
        a.click();
        URL.revokeObjectURL(url);
      } else {
        const ExcelJS = await import("exceljs");
        const workbook = new ExcelJS.Workbook();
        const ws = workbook.addWorksheet("Leads");
        ws.addRow(headers);
        for (const row of rows) {
          ws.addRow(headers.map((h) => (row as Record<string, string | number>)[h] ?? ""));
        }
        const buffer = await workbook.xlsx.writeBuffer();
        const blob = new Blob([buffer], {
          type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `${filename}.xlsx`;
        a.click();
        URL.revokeObjectURL(url);
      }

      return { count: rows.length };
    } finally {
      setIsExporting(false);
    }
  };

  return { exportLeads, isExporting };
}
