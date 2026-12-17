/**
 * Modal de modelo de funil (só master).
 *
 * Trava:
 *   1. tela 1 lista os modelos; escolher um vai para a tela 2 com as variações;
 *   2. a variação padrão é a primeira e mostra os funis que serão criados;
 *   3. confirmar chama a RPC com org + modelo + variação escolhidos;
 *   4. "Voltar" retorna aos modelos;
 *   5. tudo já existe → aviso, sem toast de sucesso;
 *   6. sem organização no contexto o botão de criar fica desabilitado.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const { mutateAsync, toast, ctx } = vi.hoisted(() => ({
  mutateAsync: vi.fn(),
  toast: { success: vi.fn(), info: vi.fn() },
  ctx: { organizationId: "org-1" as string | undefined },
}));

const MODELS = [
  {
    key: "opala",
    label: "Opala",
    description: "Representantes",
    color: "#3b82f6",
    position: 0,
    pipelines: [
      { key: "opala-marcando-entrevista", name: "Opala - Marcando Entrevista", position: 0, stages: [{ name: "a" }, { name: "b" }] },
      { key: "opala-formalizar-parceria", name: "Opala - Formalizar Parceria", position: 1, stages: [{ name: "a" }] },
    ],
    variants: [
      { key: "com_reuniao", label: "Com reunião", description: "d1", position: 0, pipeline_keys: ["opala-marcando-entrevista", "opala-formalizar-parceria"] },
      { key: "sem_reuniao", label: "Sem reunião", description: "d2", position: 1, pipeline_keys: ["opala-formalizar-parceria"] },
    ],
  },
  {
    key: "mustang",
    label: "Mustang",
    description: "Comercial",
    color: "#ef4444",
    position: 1,
    pipelines: [],
    variants: [],
  },
];

vi.mock("@/modules/pipelines/hooks/custom/useFunnelModels", () => ({
  useFunnelModels: () => ({ data: MODELS, isLoading: false, isError: false }),
  useApplyFunnelModel: () => ({ mutateAsync, isPending: false }),
}));
vi.mock("@/modules/identity", () => ({
  useCurrentTeamMember: () => ({ data: ctx.organizationId ? { organization_id: ctx.organizationId } : undefined }),
}));
vi.mock("@/shared/errors", () => ({ notifyError: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

import { ApplyFunnelModelModal } from "@/modules/pipelines/components/funis/ApplyFunnelModelModal";

beforeEach(() => {
  vi.clearAllMocks();
  ctx.organizationId = "org-1";
});

describe("ApplyFunnelModelModal", () => {
  it("tela 1 lista modelos; escolher abre as variações com a primeira marcada", async () => {
    const user = userEvent.setup();
    render(<ApplyFunnelModelModal open onOpenChange={vi.fn()} />);

    expect(screen.getByText("Opala")).toBeInTheDocument();
    expect(screen.getByText("Mustang")).toBeInTheDocument();

    await user.click(screen.getByText("Opala"));

    expect(screen.getByRole("radio", { name: /Com reunião/ })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("radio", { name: /Sem reunião/ })).toHaveAttribute("aria-checked", "false");
    expect(screen.getByText("Opala - Marcando Entrevista")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Criar 2 funis" })).toBeEnabled();
  });

  it("trocar a variação muda o resumo e o botão", async () => {
    const user = userEvent.setup();
    render(<ApplyFunnelModelModal open onOpenChange={vi.fn()} />);
    await user.click(screen.getByText("Opala"));
    await user.click(screen.getByRole("radio", { name: /Sem reunião/ }));

    expect(screen.queryByText("Opala - Marcando Entrevista")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Criar 1 funil" })).toBeInTheDocument();
  });

  it("confirmar chama a RPC com org, modelo e variação", async () => {
    mutateAsync.mockResolvedValue({ created: [{ id: "1", key: "k", name: "n", slug: "k" }], skipped: [] });
    const onOpenChange = vi.fn();
    const user = userEvent.setup();
    render(<ApplyFunnelModelModal open onOpenChange={onOpenChange} />);
    await user.click(screen.getByText("Opala"));
    await user.click(screen.getByRole("radio", { name: /Sem reunião/ }));
    await user.click(screen.getByRole("button", { name: "Criar 1 funil" }));

    await waitFor(() =>
      expect(mutateAsync).toHaveBeenCalledWith({
        organizationId: "org-1",
        modelKey: "opala",
        variantKey: "sem_reuniao",
      }),
    );
    expect(toast.success).toHaveBeenCalledWith("1 funil criado");
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("Voltar retorna à lista de modelos", async () => {
    const user = userEvent.setup();
    render(<ApplyFunnelModelModal open onOpenChange={vi.fn()} />);
    await user.click(screen.getByText("Opala"));
    await user.click(screen.getByRole("button", { name: /Voltar/ }));

    expect(screen.getByText("Mustang")).toBeInTheDocument();
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
  });

  it("tudo já existia: avisa e não comemora", async () => {
    mutateAsync.mockResolvedValue({
      created: [],
      skipped: [{ key: "k", name: "n", reason: "ja_existe" }],
    });
    const user = userEvent.setup();
    render(<ApplyFunnelModelModal open onOpenChange={vi.fn()} />);
    await user.click(screen.getByText("Opala"));
    await user.click(screen.getByRole("button", { name: "Criar 2 funis" }));

    await waitFor(() => expect(toast.info).toHaveBeenCalled());
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("sem organização no contexto, criar fica desabilitado", async () => {
    ctx.organizationId = undefined;
    const user = userEvent.setup();
    render(<ApplyFunnelModelModal open onOpenChange={vi.fn()} />);
    await user.click(screen.getByText("Opala"));

    expect(screen.getByRole("button", { name: "Criar 2 funis" })).toBeDisabled();
  });
});
