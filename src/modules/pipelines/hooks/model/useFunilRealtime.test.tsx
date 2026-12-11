import { act, cleanup, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FUNIL_REALTIME_JANELA_MS,
  useFunilRealtime,
} from "@/modules/pipelines/hooks/model/useFunilRealtime";
import type { UseRealtimeChannelOptions } from "@/shared/realtime/useRealtimeChannel";

const channels = vi.hoisted(() => new Map<string, UseRealtimeChannelOptions>());
vi.mock("@/shared/realtime/realtime-org-context", () => ({
  useRealtimeOrgId: () => "cafe",
}));
vi.mock("@/shared/realtime/useRealtimeChannel", () => ({
  useRealtimeChannel: (options: UseRealtimeChannelOptions) => {
    channels.set(options.table, options);
    return { state: "joined", diagnostics: [] };
  },
}));

function prepararQuadro() {
  vi.useFakeTimers();
  const client = new QueryClient();
  function wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  }
  const view = renderHook(({ funil }) => useFunilRealtime(funil), {
    wrapper,
    initialProps: { funil: "varejo" },
  });
  return { client, view };
}

function novoDesfecho(stage: string, eventType: string, org = "cafe", pipeline = "varejo") {
  channels.get("sale_events")!.onEvent({
    eventType: "INSERT",
    new: { organization_id: org, pipeline_id: pipeline, stage_key: stage, event_type: eventType },
  } as never);
}

afterEach(() => {
  cleanup();
  channels.clear();
  vi.useRealTimers();
});

describe("atualização do quadro após fechamento assíncrono", () => {
  it.each([
    ["vendido", "sale"],
    ["perdido", "sale_lost"],
  ])("atualiza %s e os totais após o evento comercial sem outro movimento", (stage, eventType) => {
    const { client } = prepararQuadro();
    const chavesAfetadas = [
      ["pipeline-page", "varejo", stage, "cafe"],
      ["pipeline-stage-counts", "varejo", "cafe"],
    ];
    const chavesPreservadas = [
      ["pipeline-page", "varejo", "em_andamento", "cafe"],
      ["pipeline-page", "envase", stage, "cafe"],
      ["pipeline-stage-counts", "envase", "cafe"],
    ];
    [...chavesAfetadas, ...chavesPreservadas].forEach((key) => client.setQueryData(key, 1));
    expect(channels.get("sale_events")).toMatchObject({ enabled: true, filter: "organization_id=eq.cafe" });

    act(() => {
      novoDesfecho(stage, eventType, "outra-org");
      novoDesfecho(stage, eventType, "cafe", "envase");
      vi.advanceTimersByTime(FUNIL_REALTIME_JANELA_MS);
    });
    chavesAfetadas.forEach((key) => expect(client.getQueryState(key)?.isInvalidated).toBe(false));

    act(() => {
      novoDesfecho(stage, eventType);
      novoDesfecho(stage, eventType);
      vi.advanceTimersByTime(FUNIL_REALTIME_JANELA_MS);
    });
    chavesAfetadas.forEach((key) => expect(client.getQueryState(key)?.isInvalidated).toBe(true));
    chavesPreservadas.forEach((key) => expect(client.getQueryState(key)?.isInvalidated).toBe(false));
    client.clear();
  });

  it("cancela a atualização pendente ao trocar de funil", () => {
    const { client, view } = prepararQuadro();
    const chave = ["pipeline-page", "varejo", "vendido", "cafe"];
    client.setQueryData(chave, 1);
    act(() => novoDesfecho("vendido", "sale"));
    view.rerender({ funil: "envase" });
    act(() => vi.advanceTimersByTime(FUNIL_REALTIME_JANELA_MS));
    expect(client.getQueryState(chave)?.isInvalidated).toBe(false);
    client.clear();
  });
});
