import type { ComponentProps, ReactNode } from "react";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LeadCardData } from "@/modules/leads";
import type { KanbanColumn } from "@/modules/pipelines/components/kanban/DraggableKanbanBoard";

// ── Histórico de qualificados na coluna (flag `funil_qualificados_historico`) ──
// O bloco só aparece com a flag da org LIGADA e numa etapa com transição
// automática. Sem a flag o quadro é o de sempre: nenhuma chamada a mais.

const flags = vi.hoisted(() => ({ qualificados: false }));

vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { warning: vi.fn() } }));
vi.mock("@/modules/pipelines/components/kanban/DraggableKanbanBoard", async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  return {
    ...real,
    // O quadro real é testado à parte; aqui ele só chama o rodapé de cada coluna.
    DraggableKanbanBoard: ({
      columns,
      renderColumnFooter,
    }: {
      columns: KanbanColumn<LeadCardData>[];
      renderColumnFooter?: (c: KanbanColumn<LeadCardData>) => ReactNode;
    }) => (
      <>
        {columns.map((c) => (
          <section key={c.id} data-coluna={c.id}>
            {renderColumnFooter?.(c)}
          </section>
        ))}
      </>
    ),
  };
});
vi.mock("@/modules/leads", () => ({
  usePrefetchFicha: () => () => {},
  LeadCard: () => null,
  CardEffectsHost: () => null,
  useEntradasEmDesfecho: () => new Set(),
}));
vi.mock("@/modules/identity", () => ({ useCanDo: () => ({ allowed: true }) }));
vi.mock("@/modules/platform/hooks/useFeatureFlag", () => ({
  useFeatureFlag: () => ({ enabled: false, isLoading: false }),
}));
vi.mock("@/modules/platform/feature-flags", () => ({
  useEtapasAutomaticasRecolhiveis: () => ({ ativa: false }),
  useQualificadosHistorico: () => ({ ativa: flags.qualificados }),
}));
vi.mock("@/modules/pipelines/hooks/model/useFunilDesfechoPorMes", () => ({
  useFunilDesfechoPorMes: () => ({ porEtapa: null, isLoading: false, isError: false }),
}));
vi.mock("@/modules/workflows/hooks/useStageWorkflows", () => ({
  useCustomPipeWorkflowCounts: () => ({ data: {} }),
  useCustomPipeStageWorkflows: () => ({ data: [] }),
}));
vi.mock("@/modules/engagement/hooks/useAcoesDoDia", () => ({ useCreateAcaoDoDia: () => ({}) }));
vi.mock("@/modules/pipelines/components/kanban/ExportStageDialog", () => ({ ExportStageDialog: () => null }));
vi.mock("@/modules/pipelines/components/kanban/StageWorkflowsBadge", () => ({ StageWorkflowsBadge: () => null }));
vi.mock("@/modules/pipelines/components/kanban/MergedFunnelCardActions", () => ({ MergedFunnelCardActions: () => null }));
vi.mock("@/modules/leads/components/bulk-actions/BulkActionBar", () => ({ BulkActionBar: () => null }));
vi.mock("@/modules/pipelines/hooks/model/useFunilRealtime", () => ({ useFunilRealtime: () => {} }));
vi.mock("@/modules/pipelines/components/funis/QualificadosHistorico", () => ({
  QualificadosHistorico: ({ pipelineId, stageId }: { pipelineId: string; stageId: string }) => (
    <div data-testid="qualificados" data-pipeline={pipelineId} data-stage={stageId} />
  ),
}));

const { FunilKanban } = await import("@/modules/pipelines/components/funis/FunilKanban");

function montar() {
  const props = {
    pipelineId: "pipe-prosp",
    stages: [
      { id: "st-novo", stage_key: "novo", name: "Novo", target_pipeline_id: null },
      { id: "st-qualificado", stage_key: "qualificado", name: "✅ Qualificado", target_pipeline_id: "pipe-neg" },
      { id: "st-cadencia", stage_key: "cadencia", name: "Cadência", target_pipeline_id: null },
    ],
    stageData: { novo: { items: [], totalCount: 0 }, qualificado: { items: [], totalCount: 0 }, cadencia: { items: [], totalCount: 0 } },
    onMove: vi.fn(),
  } as unknown as ComponentProps<typeof FunilKanban>;
  return render(<FunilKanban {...props} />);
}

beforeEach(() => {
  flags.qualificados = false;
});

describe("FunilKanban — histórico de qualificados", () => {
  it("flag desligada: nenhuma coluna mostra o histórico (quadro igual ao de sempre)", () => {
    montar();
    expect(screen.queryByTestId("qualificados")).toBeNull();
  });

  it("flag ligada: só a etapa com transição automática mostra, com o funil e a etapa certos", () => {
    flags.qualificados = true;
    montar();
    const blocos = screen.getAllByTestId("qualificados");
    expect(blocos).toHaveLength(1);
    expect(blocos[0]).toHaveAttribute("data-stage", "st-qualificado");
    expect(blocos[0]).toHaveAttribute("data-pipeline", "pipe-prosp");
    expect(blocos[0].closest("[data-coluna]")).toHaveAttribute("data-coluna", "qualificado");
  });
});
