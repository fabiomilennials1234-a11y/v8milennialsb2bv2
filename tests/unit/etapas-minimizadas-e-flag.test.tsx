/**
 * `useEtapasMinimizadas` (preferência por funil, no navegador) e a flag
 * `etapas_automaticas_recolhiveis` (fail-closed).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";

const h = vi.hoisted(() => ({ enabled: false, orgId: "org-1" as string | null }));
vi.mock("@/modules/platform/hooks/useFeatureFlag", () => ({
  useFeatureFlag: () => ({ enabled: h.enabled, isLoading: false }),
}));
vi.mock("@/modules/identity", () => ({
  useOrganization: () => ({ organizationId: h.orgId, isLoading: false }),
}));

import { useEtapasMinimizadas } from "@/modules/pipelines/hooks/model/useEtapasMinimizadas";
import { useEtapasAutomaticasRecolhiveis } from "@/modules/platform/hooks/useEtapasAutomaticasRecolhiveis";

beforeEach(() => {
  window.localStorage.clear();
  h.enabled = false;
  h.orgId = "org-1";
});

describe("useEtapasMinimizadas", () => {
  it("alterna a etapa e guarda por funil", () => {
    const { result } = renderHook(() => useEtapasMinimizadas("funil-a"));
    expect(result.current.minimizadas.size).toBe(0);
    act(() => result.current.alternar("saudacao"));
    expect(result.current.minimizadas.has("saudacao")).toBe(true);
    expect(window.localStorage.getItem("v8:ui:etapas-minimizadas:funil-a")).toBe('["saudacao"]');
    act(() => result.current.alternar("saudacao"));
    expect(result.current.minimizadas.has("saudacao")).toBe(false);
  });

  it("sobrevive ao reload e não vaza para outro funil", () => {
    const a = renderHook(() => useEtapasMinimizadas("funil-a"));
    act(() => a.result.current.alternar("repescagem_24h"));
    const depois = renderHook(() => useEtapasMinimizadas("funil-a"));
    expect(depois.result.current.minimizadas.has("repescagem_24h")).toBe(true);
    const outro = renderHook(() => useEtapasMinimizadas("funil-b"));
    expect(outro.result.current.minimizadas.size).toBe(0);
  });

  it("storage corrompido ou bloqueado: tudo aberto, sem quebrar", () => {
    window.localStorage.setItem("v8:ui:etapas-minimizadas:funil-a", "{não é json");
    const { result } = renderHook(() => useEtapasMinimizadas("funil-a"));
    expect(result.current.minimizadas.size).toBe(0);
  });
});

describe("useEtapasAutomaticasRecolhiveis", () => {
  it("desligada por padrão, ligada só com a flag e org", () => {
    expect(renderHook(() => useEtapasAutomaticasRecolhiveis()).result.current.ativa).toBe(false);
    h.enabled = true;
    expect(renderHook(() => useEtapasAutomaticasRecolhiveis()).result.current.ativa).toBe(true);
    h.orgId = null;
    expect(renderHook(() => useEtapasAutomaticasRecolhiveis()).result.current.ativa).toBe(false);
  });
});
