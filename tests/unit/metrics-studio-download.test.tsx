import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Workbook } from "exceljs";
import templates from "@/modules/analytics/lib/metrics-studio-templates.json";
import type { StudioWindow } from "@/modules/analytics/lib/metrics-studio-window";
import { ENGINE_METRICS } from "@/modules/analytics/lib/metrics-studio-engine-map";

const state = vi.hoisted(() => ({
  rpc: vi.fn(), fetch: vi.fn<typeof fetch>(), completions: vi.fn(), success: vi.fn(), error: vi.fn(),
}));
vi.mock("@/modules/identity", () => ({ useOrganization: () => ({ organizationId: "insana", timezone: "America/Sao_Paulo" }) }));
vi.mock("sonner", () => ({ toast: { success: state.success, error: state.error } }));
vi.mock("@/integrations/supabase/client", async () => {
  const { createClient } = await import("@supabase/supabase-js");
  const client = createClient("https://example.test", "test-key", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: state.fetch },
  });
  return { supabase: { rpc: state.rpc, from: client.from.bind(client) } };
});
vi.mock("@/modules/analytics/hooks/useStageCallActivity", () => ({ fetchStageCallCompletions: state.completions }));
import { useMetricsStudioReport } from "@/modules/analytics/hooks/useMetricsStudioReport";

// A mesma estrutura persistida pelo template, sem copiar sua definição.
const windows: StudioWindow[] = templates[0].layout.map((item) => ({ ...item, corte: "total", chart: "number" }));
let download: Blob | undefined;
beforeEach(() => {
  download = undefined;
  state.error.mockReset(); state.success.mockReset();
  state.completions.mockReset();
  state.fetch.mockReset().mockImplementation(async () => new Response(JSON.stringify([{ name: "Cervejaria Insana" }])));
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL = vi.fn((blob: Blob) => { download = blob; return "blob:test"; });
    static revokeObjectURL = vi.fn();
  });
  state.rpc.mockReset().mockImplementation(async (name: string, args: Record<string, unknown>) => {
    if (name === "get_dashboard_metrics") return { error: null, data: {
      totalLeads: args.p_start_date === "2026-09-10T03:00:00.000Z" ? 8 : 5,
      vendaTotal: 1200, novosClientes: 2, dailySales: [{ day: "2026-09-10", revenue: 1200, count: 2 }],
      tempoMedioResposta: 0.0007,
    } };
    if (JSON.stringify(args.p_measure_ref).includes("negocios_na_etapa")) return { error: null, data: {
      value: null, series: [{ label: "Oportunidades", value: 139 }], anchor: "hoje",
    } };
    return { error: null, data: { value: 2949, unit: "duration_seconds", empty_reason: null } };
  });
});

it("exporta o corte por vendedor e dia com a meta da etapa configurada", async () => {
  const stage = { stage_key: "ligacao_feita", name: "Ligação feita" };
  state.fetch.mockImplementation(async (input) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/pipeline_stages")) {
      expect(url.searchParams.get("organization_id")).toBe("eq.insana");
      expect(url.searchParams.get("id")).toBe("eq.feita");
      return new Response(JSON.stringify([stage]));
    }
    if (url.pathname.endsWith("/org_visible_members")) {
      expect(url.searchParams.get("organization_id")).toBe("eq.insana");
      return new Response(JSON.stringify([{ user_id: "v1", name: "Rogério" }]));
    }
    return new Response(JSON.stringify([{ name: "Cervejaria Insana" }]));
  });
  state.completions.mockResolvedValue([{ day: "2026-09-10", actor: "v1", count: 1 }]);
  const window: StudioWindow = {
    ...windows[0], fixo: "ligacoes-concluidas",
    stageSelection: { pipelineId: "venda-direta", stageId: "feita", dailyTarget: 15 },
  };
  const { result } = renderHook(() => useMetricsStudioReport([window], new Map(), {
    period: "custom", range: { from: "2026-09-10", to: "2026-09-10" },
  }, true));
  await act(async () => { await result.current.exportar("selected"); });
  const book = await readDownload();
  const sheet = book.getWorksheet("Ligações — Ligação feita")!;
  expect([sheet.getCell("A2").value, sheet.getCell("B2").value,
    sheet.getCell("C2").value, sheet.getCell("D2").value]).toEqual(["2026-09-10", "Rogério", 1, 15]);
  expect(state.completions).toHaveBeenCalledWith(expect.objectContaining({
    organizationId: "insana", pipelineId: "venda-direta", stageKey: "ligacao_feita",
    start: "2026-09-10T03:00:00.000Z", end: "2026-09-11T03:00:00.000Z",
  }));
  expect(state.rpc).not.toHaveBeenCalled();
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function readDownload() {
  expect(download).toBeInstanceOf(Blob);
  const buffer = await new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = reject;
    reader.onload = () => { if (reader.result instanceof ArrayBuffer) resolve(reader.result); else reject(new Error("Arquivo inválido")); };
    reader.readAsArrayBuffer(download!);
  });
  const book = new Workbook();
  await book.xlsx.load(Buffer.from(buffer));
  return book;
}

describe("planilha da Visão Geral", () => {
  it("mantém a exportação de métricas personalizadas independente do dashboard", async () => {
    const metric = ENGINE_METRICS.find((item) => item.id === "leads_criados")!;
    const customWindow: StudioWindow = { ...windows[0], metricId: metric.id, fixo: undefined };
    state.rpc.mockImplementation(async (name: string) => name === "get_dashboard_metrics"
      ? { data: null, error: { code: "57014", message: "statement timeout" } }
      : { data: { value: 12, series: null, unit: "count", empty_reason: null }, error: null });
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { result } = renderHook(() => useMetricsStudioReport([customWindow], new Map([[metric.id, metric]])));
    await act(async () => { await result.current.exportar("month"); });
    const book = await readDownload();
    const rows: unknown[][] = [];
    book.getWorksheet("Resumo")!.eachRow((row) => { rows.push([row.getCell(1).value, row.getCell(3).value]); });
    expect(rows).toContainEqual([metric.label, "12"]);
    expect(state.error).not.toHaveBeenCalled();
  });
  it("baixa os números reais, com período escolhido, resposta em minutos e posição atual dos funis", async () => {
    const { result } = renderHook(() => useMetricsStudioReport(windows, new Map(), {
      period: "custom", range: { from: "2026-09-10", to: "2026-09-15" },
    }));
    await act(async () => { await result.current.exportar("selected"); });
    const book = await readDownload();
    const rows: unknown[][] = [];
    book.getWorksheet("Resumo")!.eachRow((row) => { rows.push([row.getCell(1).value, row.getCell(3).value]); });
    expect(rows).toContainEqual(["Leads novos", 8]);
    expect(rows).toContainEqual(["Resposta da equipe (minutos)", 49.15]);
    expect(book.getWorksheet("Negócios por funil")!.getCell("B2").value).toBe(139);
    expect(book.getWorksheet("Receita diária")!.getCell("B2").value).toBe(1200);
    expect(JSON.stringify(rows)).not.toContain("Painel vazio");
    expect(state.rpc).toHaveBeenCalledWith("get_dashboard_metrics", expect.objectContaining({
      p_start_date: "2026-09-10T03:00:00.000Z", p_end_date: "2026-09-16T02:59:59.999Z", p_org_id: "insana",
    }));
    expect(state.success).toHaveBeenCalledOnce();
  });
  it("preserva os indicadores e sinaliza falha apenas das fontes adicionais", async () => {
    const rpc = state.rpc.getMockImplementation()!;
    state.rpc.mockImplementation((name: string, args: Record<string, unknown>) => name === "fn_metric_measure"
      ? Promise.resolve({ data: null, error: { code: "57014", message: "statement timeout" } })
      : rpc(name, args));
    const { result } = renderHook(() => useMetricsStudioReport(windows, new Map()));
    await act(async () => { await result.current.exportar("month"); });
    const book = await readDownload();
    const rows: unknown[][] = [];
    book.getWorksheet("Resumo")!.eachRow((row) => { rows.push([row.getCell(1).value, row.getCell(3).value, row.getCell(6).value]); });
    expect(rows).toContainEqual(["Receita (R$)", 1200, ""]);
    expect(rows).toContainEqual(["Resposta da equipe (minutos)", null, "Medida indisponível; não significa zero."]);
    expect(book.getWorksheet("Negócios por funil")!.getCell("B2").value).toBe("Contagem indisponível");
    expect(state.error).not.toHaveBeenCalled();
  });
  it("não baixa uma planilha zerada quando a consulta falha", async () => {
    state.rpc.mockResolvedValue({ data: null, error: { code: "42501", message: "permission denied" } });
    const warn = vi.spyOn(console, "error").mockImplementation(() => {});
    const { result } = renderHook(() => useMetricsStudioReport(windows, new Map()));
    await act(async () => { await result.current.exportar("month"); });
    expect(download).toBeUndefined();
    expect(state.success).not.toHaveBeenCalled();
    expect(state.error).toHaveBeenCalledWith("Não foi possível gerar o relatório");
    warn.mockRestore();
  });
});
