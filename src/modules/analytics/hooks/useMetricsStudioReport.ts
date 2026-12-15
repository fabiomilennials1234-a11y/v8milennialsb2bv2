import { useCallback, useRef, useState } from "react";
import { toast } from "sonner";
import { useOrganization } from "@/modules/identity";
import { supabase } from "@/integrations/supabase/client";
import { fetchMetricMeasure } from "./useMetricMeasure";
import type { EngineMetric } from "@/modules/analytics/lib/metrics-studio-engine-map";
import {
  montarRelatorio,
  nomeDoArquivo,
  nomeDeAba,
  REPORT_SCOPE_LABEL,
  type ReportFormat,
  type ReportItem,
  type ReportScope,
  sanitizarCelula,
} from "@/modules/analytics/lib/metrics-studio-report";
import { periodoAnterior, periodoAtual, referenciaNaOrg, type StudioPeriod, type StudioRange } from "@/modules/analytics/lib/metrics-studio-period";
import { studioInterval } from "@/modules/analytics/lib/metrics-studio-interval";
import { fetchCommandMetrics } from "./useCommandMetrics";
import { fetchTeamResponseTime } from "./useTeamResponseTime";
import { fetchStageCallCompletions } from "./useStageCallActivity";
import type { StudioWindow } from "./useMetricsStudio";
import { filtrosComVendedor } from "@/modules/analytics/lib/metrics-studio-vendedor";

/**
 * Exportação do painel em planilha ou PDF (SCRUM-312 · G10).
 *
 * `exceljs` entra por `await import()`, nunca por import estático: ele NÃO
 * está em `manualChunks` do vite.config, e só fica fora do bundle inicial
 * porque todos os seis call-sites do repo o carregam sob demanda. Um import
 * estático aqui jogaria a lib inteira no carregamento da aplicação.
 */

const MESES = [
  "janeiro", "fevereiro", "março", "abril", "maio", "junho",
  "julho", "agosto", "setembro", "outubro", "novembro", "dezembro",
];

function rotuloDoPeriodo(scope: ReportScope, hoje: Date): string {
  if (scope === "month") return `${MESES[hoje.getMonth()]} de ${hoje.getFullYear()}`;
  const tri = Math.floor(hoje.getMonth() / 3) + 1;
  return `${tri}º trimestre de ${hoje.getFullYear()}`;
}

export function useMetricsStudioReport(
  windows: StudioWindow[],
  byId: Map<string, EngineMetric>,
  selection: { period: StudioPeriod; range: StudioRange | null } = { period: "month", range: null },
  podeVerPorPessoa = false,
  vendedor: { id: string; nome: string } | null = null,
) {
  const { organizationId, timezone } = useOrganization();
  const [exportando, setExportando] = useState<ReportScope | null>(null);
  const busy = useRef(false);

  const exportar = useCallback(
    async (scope: ReportScope, formato: ReportFormat = "xlsx") => {
      if (!organizationId || busy.current) return;
      busy.current = true;
      setExportando(scope);

      try {
        const geradoEm = new Date();
        const hoje = referenciaNaOrg(geradoEm, timezone ?? "UTC");

        // `useOrganization` não expõe o nome da org — expõe id, tipo e fuso.
        // Buscar aqui, no clique, evita alterar um hook de identidade que meio
        // sistema consome só para preencher um cabeçalho de planilha.
        const { data: org, error: orgError } = await supabase
          .from("organizations")
          .select("name")
          .eq("id", organizationId)
          .maybeSingle();
        if (orgError) throw new Error(orgError.message);
        const orgNome = (org as { name?: string | null } | null)?.name ?? "Organização";

        const studioPeriod = scope === "selected" ? selection.period : scope;
        const custom = scope === "selected" ? selection.range : null;
        const atual = periodoAtual(studioPeriod, hoje, custom);
        const anterior = periodoAnterior(studioPeriod, hoje, custom);
        const intervalo = studioInterval(studioPeriod, geradoEm, timezone ?? "UTC", custom);
        const common = { organizationId, timezone: timezone ?? "UTC", filterMemberId: null };
        // O relatório sai com os MESMOS números da tela: vendedor escolhido
        // recorta o resumo do dashboard e cada janela que respeita o filtro.
        const resumo = { ...common, filterMemberId: vendedor?.id ?? null };
        // Abas só com métricas do motor mantêm a exportação independente das
        // RPCs de dashboard, como antes da inclusão dos cards fixos.
        const includeDashboard = windows.length === 0 || windows.some((win) => win.fixo && win.fixo !== "ligacoes-concluidas");
        const summary = includeDashboard ? await Promise.all([
          fetchCommandMetrics({ ...resumo, start: intervalo.start, end: intervalo.end }),
          fetchCommandMetrics({ ...resumo, start: intervalo.prevStart, end: intervalo.prevEnd }),
          // Falhas nas fontes adicionais ficam explícitas na planilha e não
          // descartam os indicadores que o dashboard retornou corretamente.
          Promise.allSettled([
            fetchTeamResponseTime({ ...common, start: intervalo.start, end: intervalo.end }),
            fetchTeamResponseTime({ ...common, start: intervalo.prevStart, end: intervalo.prevEnd }),
            fetchMetricMeasure({ organizationId, measureRef: { kind: "leaf", id: "negocios_na_etapa" }, recorte: "pipeline", ...atual }),
          ]),
        ]) : null;
        const dashboard = summary?.[0];
        const previous = summary?.[1];
        const response = summary?.[2][0];
        const previousResponse = summary?.[2][1];
        const pipelineResult = summary?.[2][2];
        const pipeline = pipelineResult?.status === "fulfilled" ? pipelineResult.value : null;
        const calls = podeVerPorPessoa ? windows.filter((win) => win.fixo === "ligacoes-concluidas" && win.stageSelection?.stageId) : [];
        const memberNames = new Map<string, string>();
        if (calls.length > 0) {
          const { data, error } = await supabase.from("org_visible_members" as never)
            .select("user_id,name").eq("organization_id", organizationId)
            .overrideTypes<{ user_id: string; name: string }[], { merge: false }>();
          if (error) throw error;
          for (const member of data) memberNames.set(member.user_id, member.name);
        }
        const callSheets = await Promise.all(calls.map(async (win) => {
          const scope = win.stageSelection!;
          const { data: stage, error } = await supabase.from("pipeline_stages")
            .select("stage_key,name")
            .eq("organization_id", organizationId).eq("pipeline_id", scope.pipelineId)
            .eq("id", scope.stageId!).eq("is_active", true).maybeSingle();
          if (error) throw error;
          if (!stage) return null;
          const rows = await fetchStageCallCompletions({
            organizationId, pipelineId: scope.pipelineId, stageKey: stage.stage_key,
            start: intervalo.start.toISOString(), end: new Date(intervalo.end.getTime() + 1).toISOString(),
            timezone: common.timezone,
          });
          return { label: stage.name, target: scope.dailyTarget ?? null,
            rows: rows.map((row) => ({ ...row, name: memberNames.get(row.actor) ?? "Vendedor sem nome" }))
              .sort((a, b) => a.day.localeCompare(b.day) || a.name.localeCompare(b.name, "pt-BR")),
            total: rows.reduce((total, row) => total + row.count, 0),
          };
        }));
        const callSheetNames = new Set<string>(["Resumo", "Negócios por funil", "Receita diária"]);
        const callDetails = callSheets.flatMap((calls) => calls ? [{
          nome: nomeDeAba(`Ligações — ${calls.label}`, callSheetNames),
          linhas: [
            ["Data", "Vendedor", "Ligações concluídas", "Meta diária"],
            ...calls.rows.map((row) => [row.day, sanitizarCelula(row.name), row.count, calls.target]),
            ["Total", null, calls.total, null],
          ],
        }] : []);

        // Uma leitura por janela, atual e anterior. São poucas janelas (teto de
        // 24 no banco) e o clique é deliberado — paralelizar é seguro aqui.
        const itens: ReportItem[] = [];
        const falhas: unknown[] = [];
        let tentativas = 0;
        await Promise.all(
          windows.map(async (win) => {
            if (win.fixo) return;
            const metric = byId.get(win.metricId);
            if (!metric) return;
            tentativas += 1;
            const comum = { organizationId, measureRef: metric.measureRef, filters: filtrosComVendedor(metric, vendedor?.id ?? null) };
            // Uma janela que o motor recusa (ex.: org com RPC restrita que só
            // aceita um subconjunto de indicadores) não pode derrubar o
            // relatório inteiro: a linha sai como "Sem dado disponível".
            try {
              const [medidaAtual, medidaAnterior] = await Promise.all([
                fetchMetricMeasure({ ...comum, recorte: win.corte, ...atual }),
                fetchMetricMeasure({ ...comum, recorte: "total", ...anterior }),
              ]);
              itens.push({ metric, corte: win.corte, atual: medidaAtual, anterior: medidaAnterior });
            } catch (e) {
              console.warn("[metrics-studio] janela fora do relatório", win.metricId, win.corte, e);
              falhas.push(e);
              itens.push({ metric, corte: win.corte, atual: null, anterior: null });
            }
          }),
        );
        // Tudo falhou = problema sistêmico (permissão, rede), não indicador isolado.
        if (tentativas > 0 && falhas.length === tentativas) throw falhas[0];

        // A ordem do Promise.all não é a ordem do painel — reordena para o
        // relatório sair na sequência que a pessoa vê na tela.
        const ordem = new Map(windows.map((w, i) => [w.metricId + w.corte, i]));
        itens.sort((a, b) => (ordem.get(a.metric.id + a.corte) ?? 0) - (ordem.get(b.metric.id + b.corte) ?? 0));

        const abas = montarRelatorio({
          orgNome,
          scope,
          periodoLabel: (scope === "selected"
            ? `${intervalo.start.toLocaleDateString("pt-BR", { timeZone: timezone ?? "UTC" })} — ${intervalo.end.toLocaleDateString("pt-BR", { timeZone: timezone ?? "UTC" })}`
            : rotuloDoPeriodo(scope, hoje)) + (vendedor ? ` · Vendedor: ${sanitizarCelula(vendedor.nome)}` : ""),
          geradoEm,
          itens,
          indicadores: [...(dashboard && previous ? [
            { label: "Leads novos", value: dashboard.totalLeads, previous: previous.totalLeads, note: "Entradas no período; não é o total de negócios do funil" },
            { label: "Reuniões marcadas", value: dashboard.reunioesMarcadas, previous: previous.reunioesMarcadas },
            { label: "Propostas", value: dashboard.propostasEnviadas, previous: previous.propostasEnviadas },
            { label: "Vendas", value: dashboard.novosClientes, previous: previous.novosClientes },
            { label: "Receita (R$)", value: dashboard.vendaTotal, previous: previous.vendaTotal },
            { label: "Ticket médio (R$)", value: dashboard.ticketMedio, previous: previous.ticketMedio },
            { label: "Conversão (%)", value: dashboard.taxaConversao, previous: previous.taxaConversao },
            { label: "Resposta da equipe (minutos)", value: response?.status === "fulfilled" ? response.value : null,
              previous: previousResponse?.status === "fulfilled" ? previousResponse.value : null,
              note: response?.status === "rejected" ? "Medida indisponível; não significa zero."
                : previousResponse?.status === "rejected" ? "Comparativo indisponível; valor atual em minutos."
                : "WhatsApp: recebida até a próxima resposta, no expediente; até 12h. Ausência não significa zero." },
          ] : []), ...callSheets.flatMap((calls) => calls ? [{
            label: `Ligações — ${sanitizarCelula(calls.label)}`, value: calls.total, previous: null,
            note: "Uma conclusão por card, vendedor e dia.",
          }] : [])],
          detalhes: [...(dashboard ? [
            { nome: "Negócios por funil", linhas: [
              ["Funil", "Negócios em aberto agora"],
              ...(pipeline?.series ?? []).map((item) => [sanitizarCelula(item.label), item.value]),
              ["Observação", pipeline === null ? "Contagem indisponível" : "Posição atual; inclui negócios de meses anteriores. Um lead pode ter vários negócios."],
            ] },
            { nome: "Receita diária", linhas: [["Data", "Receita (R$)", "Vendas"],
              ...dashboard.dailySales.map((item) => [item.day, item.revenue, item.count]) ] },
          ] : []), ...callDetails],
        });

        const nomeArquivo = nomeDoArquivo(orgNome, scope, hoje, formato);
        let blob: Blob;
        if (formato === "pdf") {
          const { gerarPdfDoRelatorio } = await import("@/modules/analytics/lib/metrics-studio-report-pdf");
          blob = await gerarPdfDoRelatorio(abas, { titulo: nomeArquivo.replace(/\.pdf$/, ""), orgNome });
        } else {
          const ExcelJS = await import("exceljs");
          const workbook = new ExcelJS.Workbook();
          for (const aba of abas) {
            const ws = workbook.addWorksheet(aba.nome);
            aba.linhas.forEach((linha) => ws.addRow(linha));
            ws.getRow(1).font = { bold: true };
            ws.columns.forEach((col) => {
              col.width = 26;
            });
          }
          const buffer = await workbook.xlsx.writeBuffer();
          blob = new Blob([buffer], {
            type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          });
        }
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = nomeArquivo;
        a.click();
        URL.revokeObjectURL(url);

        toast.success(`Relatório ${REPORT_SCOPE_LABEL[scope].toLowerCase()} baixado em ${formato.toUpperCase()}`);
      } catch (e) {
        console.error("[metrics-studio] falha ao exportar", e);
        toast.error("Não foi possível gerar o relatório");
      } finally {
        busy.current = false;
        setExportando(null);
      }
    },
    [organizationId, timezone, windows, byId, selection.period, selection.range, podeVerPorPessoa, vendedor],
  );

  return { exportar, exportando };
}
