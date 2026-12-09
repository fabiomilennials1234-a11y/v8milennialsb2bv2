import { describe, it, expect } from "vitest";
import { resumirAgendaPorLead } from "./agenda-do-card";

// Quarta, 09/12/2026 15:00 no horário local da máquina.
const AGORA = new Date(2026, 11, 9, 15, 0);
const vazio = { reunioes: [], contatos: [], mensagens: [] };
const iso = (d: Date) => d.toISOString();

describe("resumirAgendaPorLead", () => {
  it("lead sem nada não aparece no mapa", () => {
    expect(resumirAgendaPorLead(vazio, AGORA)).toEqual({});
  });

  it("reunião futura vira a próxima, com hora", () => {
    const inicio = new Date(2027, 0, 28, 14, 0);
    const r = resumirAgendaPorLead({
      ...vazio,
      reunioes: [{ lead_id: "a", start_at: iso(inicio), end_at: iso(new Date(2027, 0, 28, 15, 0)) }],
    }, AGORA);
    expect(r.a).toEqual({ proximaEm: iso(inicio), proximaSemHora: false, atrasadas: 0, total: 1 });
  });

  it("reunião aberta que já terminou conta como atrasada, sem próxima", () => {
    const r = resumirAgendaPorLead({
      ...vazio,
      reunioes: [{ lead_id: "a", start_at: iso(new Date(2026, 11, 8, 10)), end_at: iso(new Date(2026, 11, 8, 11)) }],
    }, AGORA);
    expect(r.a).toEqual({ proximaEm: null, proximaSemHora: false, atrasadas: 1, total: 1 });
  });

  it("reunião em andamento (começou, não terminou) ainda não é atraso", () => {
    const r = resumirAgendaPorLead({
      ...vazio,
      reunioes: [{ lead_id: "a", start_at: iso(new Date(2026, 11, 9, 14)), end_at: iso(new Date(2026, 11, 9, 16)) }],
    }, AGORA);
    expect(r.a.atrasadas).toBe(0);
    expect(r.a.total).toBe(1);
  });

  it("próximo contato de HOJE é futuro; de ontem é atraso", () => {
    const r = resumirAgendaPorLead({
      ...vazio,
      contatos: [
        { lead_id: "hoje", data_agenda: "2026-12-09" },
        { lead_id: "ontem", data_agenda: "2026-12-08" },
      ],
    }, AGORA);
    expect(r.hoje).toMatchObject({ proximaSemHora: true, atrasadas: 0, total: 1 });
    expect(new Date(r.hoje.proximaEm!).getDate()).toBe(9);
    expect(r.ontem).toEqual({ proximaEm: null, proximaSemHora: false, atrasadas: 1, total: 1 });
  });

  it("data pura do contato não escorrega para o dia anterior (fuso)", () => {
    const r = resumirAgendaPorLead({ ...vazio, contatos: [{ lead_id: "a", data_agenda: "2026-12-10" }] }, AGORA);
    expect(new Date(r.a.proximaEm!).getDate()).toBe(10);
  });

  it("junta as três fontes e fica com a mais próxima; atrasadas somam", () => {
    const msg = new Date(2026, 11, 12, 9, 0);
    const r = resumirAgendaPorLead({
      reunioes: [{ lead_id: "a", start_at: iso(new Date(2027, 0, 5, 10)), end_at: iso(new Date(2027, 0, 5, 11)) }],
      contatos: [{ lead_id: "a", data_agenda: "2026-12-01" }],
      mensagens: [{ lead_id: "a", scheduled_at: iso(msg) }],
    }, AGORA);
    expect(r.a).toEqual({ proximaEm: iso(msg), proximaSemHora: false, atrasadas: 1, total: 3 });
  });

  it("leads diferentes não se misturam", () => {
    const r = resumirAgendaPorLead({
      ...vazio,
      mensagens: [
        { lead_id: "a", scheduled_at: iso(new Date(2026, 11, 20)) },
        { lead_id: "b", scheduled_at: iso(new Date(2026, 11, 25)) },
      ],
    }, AGORA);
    expect(Object.keys(r).sort()).toEqual(["a", "b"]);
    expect(r.a.total).toBe(1);
  });
});
