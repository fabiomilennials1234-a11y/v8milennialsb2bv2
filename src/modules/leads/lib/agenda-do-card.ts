/**
 * Resumo da agenda de cada lead para o selo "Agenda" do card do funil.
 *
 * Puro, sem React/Supabase. Recebe as linhas das TRÊS fontes de `leads.tem_agenda`
 * (reunião aberta, próximo contato aberto, mensagem por sair) e devolve, por
 * lead, a próxima data, quantos compromissos passaram e o total.
 */

export interface LeadAgendaResumo {
  /** Primeiro compromisso que ainda vem (ISO). `null` quando tudo já passou. */
  proximaEm: string | null;
  /** O `proximaEm` é um dia sem hora (próximo contato é `date`)? */
  proximaSemHora: boolean;
  /** Compromissos abertos cujo horário já passou. */
  atrasadas: number;
  /** Quantos compromissos abertos no total (reunião + contato + mensagem). */
  total: number;
}

export interface ReuniaoAberta { lead_id: string; start_at: string; end_at: string | null }
export interface ContatoAberto { lead_id: string; data_agenda: string }
export interface MensagemPendente { lead_id: string; scheduled_at: string }

/**
 * `date` puro ("2026-12-10") vira meia-noite LOCAL. `new Date("2026-12-10")`
 * seria meia-noite UTC e, no Brasil, cairia no dia anterior.
 */
function diaLocal(iso: string): Date {
  const [ano, mes, dia] = iso.slice(0, 10).split("-").map(Number);
  return new Date(ano, mes - 1, dia);
}

export function resumirAgendaPorLead(
  fontes: { reunioes: ReuniaoAberta[]; contatos: ContatoAberto[]; mensagens: MensagemPendente[] },
  agora: Date = new Date(),
): Record<string, LeadAgendaResumo> {
  const porLead: Record<string, LeadAgendaResumo> = {};
  const hoje = new Date(agora.getFullYear(), agora.getMonth(), agora.getDate());

  const registrar = (leadId: string, quando: Date, semHora: boolean, passou: boolean) => {
    const a = (porLead[leadId] ??= { proximaEm: null, proximaSemHora: false, atrasadas: 0, total: 0 });
    a.total += 1;
    if (passou) {
      a.atrasadas += 1;
      return;
    }
    if (!a.proximaEm || quando.getTime() < new Date(a.proximaEm).getTime()) {
      a.proximaEm = quando.toISOString();
      a.proximaSemHora = semHora;
    }
  };

  for (const r of fontes.reunioes) {
    const inicio = new Date(r.start_at);
    const fim = r.end_at ? new Date(r.end_at) : inicio;
    registrar(r.lead_id, inicio, false, fim.getTime() < agora.getTime());
  }
  // Contato é um DIA: o de hoje ainda é futuro, só o de ontem para trás atrasa.
  for (const c of fontes.contatos) {
    const dia = diaLocal(c.data_agenda);
    registrar(c.lead_id, dia, true, dia.getTime() < hoje.getTime());
  }
  for (const m of fontes.mensagens) {
    const quando = new Date(m.scheduled_at);
    registrar(m.lead_id, quando, false, quando.getTime() < agora.getTime());
  }
  return porLead;
}
