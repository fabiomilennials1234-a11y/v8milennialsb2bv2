import React from "react";
import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ flag: { enabled: false, isLoading: false } }));

vi.mock("@/modules/platform/feature-flags", () => ({ useFeatureFlag: () => h.flag }));
vi.mock("./EditarAgendamentoDialog", () => ({
  EditarAgendamentoDialog: (p: { edicao: unknown }) =>
    React.createElement("div", { "data-testid": "formulario-novo", "data-edicao": JSON.stringify(p.edicao) }),
}));
vi.mock("@/modules/engagement/hooks/useMeetings", () => ({
  useMeeting: () => ({ data: null, isLoading: true, isError: false }),
  useUpdateMeeting: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/modules/engagement/components/agenda/LeadPorFunilPicker", () => ({ LeadPorFunilPicker: () => null }));

import { EditMeetingDialog } from "./EditMeetingDialog";

beforeEach(() => {
  h.flag = { enabled: false, isLoading: false };
});

describe("EditMeetingDialog escolhe o formulário pela flag `agenda_unificada`", () => {
  it("com a flag, a reunião abre no formulário do Nova agenda", async () => {
    h.flag = { enabled: true, isLoading: false };
    render(<EditMeetingDialog meetingId="m1" open onOpenChange={vi.fn()} />);
    const novo = await screen.findByTestId("formulario-novo");
    expect(JSON.parse(novo.dataset.edicao ?? "null")).toEqual({ tipo: "reuniao", meetingId: "m1" });
  });

  it("com a flag, o próximo contato também (o Comando manda a `edicao`)", async () => {
    h.flag = { enabled: true, isLoading: false };
    const agenda = { id: "a1", leadId: "l1", leadName: "Alfa", dia: "2026-12-05", observacao: null, leadPhoneId: null };
    render(<EditMeetingDialog meetingId={null} edicao={{ tipo: "contato", agenda }} open onOpenChange={vi.fn()} />);
    const novo = await screen.findByTestId("formulario-novo");
    expect(JSON.parse(novo.dataset.edicao ?? "null")).toEqual({ tipo: "contato", agenda });
  });

  it("sem a flag, o formulário de sempre", async () => {
    render(<EditMeetingDialog meetingId="m1" open onOpenChange={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument());
    expect(screen.queryByTestId("formulario-novo")).toBeNull();
  });

  it("enquanto a flag carrega, nada abre (não troca de formulário no meio)", () => {
    h.flag = { enabled: false, isLoading: true };
    render(<EditMeetingDialog meetingId="m1" open onOpenChange={vi.fn()} />);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByTestId("formulario-novo")).toBeNull();
  });
});
