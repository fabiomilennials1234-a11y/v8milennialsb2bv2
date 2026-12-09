import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { LeadCardCompact } from "../LeadCardCompact";
import type { LeadAgendaResumo } from "../../../../lib/agenda-do-card";

// Os filhos com hook/rede não são o assunto aqui: o selo é só o que o card
// desenha a partir de `metrics.agenda`.
vi.mock("../LeadCardQualificationPopover", () => ({ LeadCardQualificationPopover: () => null }));
vi.mock("../LeadCardChecklistPopover", () => ({ LeadCardChecklistPopover: () => null }));
vi.mock("../LeadCardChecklistsPanel", () => ({ LeadCardChecklistsPanel: () => null }));
vi.mock("../../../etiquetas/LeadEtiquetasPopover", () => ({ LeadEtiquetasPopover: () => null }));
vi.mock("../CardOutcomeBurst", () => ({ CardOutcomeBurst: () => null }));
vi.mock("../CardDestaque", () => ({ CardDestaque: () => null }));

const CONFIG = {
  showContact: false, showValue: false, showDate: false,
  showProducts: false, showMeetLink: false, showNotes: false,
};

function renderCard(agenda?: LeadAgendaResumo) {
  return render(
    <LeadCardCompact
      lead={{ id: "e1", leadId: "l1", name: "Cliente Teste", metrics: agenda ? { agenda } : null }}
      config={CONFIG}
      origin={{ bg: "transparent", text: "#888", label: "Outros" }}
      urgency={null}
      dateIndicator={null}
      parsedDate={null}
      menuItems={null}
    />,
  );
}

describe("LeadCardCompact — selo de agenda", () => {
  it("sem agenda não desenha selo nenhum", () => {
    renderCard();
    expect(screen.queryByText(/agenda/i)).toBeNull();
  });

  it("agenda futura com hora mostra data e hora", () => {
    renderCard({ proximaEm: new Date(2027, 0, 28, 14, 0).toISOString(), proximaSemHora: false, atrasadas: 0, total: 1 });
    expect(screen.getByText(/Agenda 28\/01 · 14:00/)).toBeInTheDocument();
  });

  it("próximo contato (só o dia) não inventa hora", () => {
    renderCard({ proximaEm: new Date(2027, 0, 28).toISOString(), proximaSemHora: true, atrasadas: 0, total: 1 });
    const selo = screen.getByText(/Agenda 28\/01/);
    expect(selo.textContent).not.toMatch(/\d{2}:\d{2}/);
  });

  it("só atrasada diz com palavra, no singular e no plural", () => {
    const { unmount } = renderCard({ proximaEm: null, proximaSemHora: false, atrasadas: 1, total: 1 });
    expect(screen.getByText("Agenda atrasada")).toBeInTheDocument();
    unmount();
    renderCard({ proximaEm: null, proximaSemHora: false, atrasadas: 3, total: 3 });
    expect(screen.getByText("3 agendas atrasadas")).toBeInTheDocument();
  });

  it("futura com atrasada junto mostra as duas informações", () => {
    renderCard({ proximaEm: new Date(2027, 0, 28, 14, 0).toISOString(), proximaSemHora: false, atrasadas: 2, total: 3 });
    expect(screen.getByText(/Agenda 28\/01 · 14:00/)).toBeInTheDocument();
    expect(screen.getByText(/2 atrasadas/)).toBeInTheDocument();
  });
});
