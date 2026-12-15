import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useOrganization } from "@/modules/identity";
import { useAgendaEvents } from "@/modules/engagement";
import { useAgendaContatos } from "@/modules/analytics/hooks/useAgendaContatos";
import { useComandoScope } from "@/modules/analytics/hooks/useComandoScope";
import { useEscopoAgenda } from "@/modules/analytics/hooks/useEscopoAgenda";
import { eventoDaAgendaVisivel } from "@/modules/analytics/lib/comando-escopo";
import { diaLocal, hojeNoFuso } from "@/modules/analytics/lib/agenda-contatos";
import { FALHA_JANELA_MS } from "@/modules/communication/lib/scheduledTray";
// Entrada estreita das flags: o barril `@/modules/platform` puxa o sino de avisos inteiro.
import { useFeatureFlag } from "@/modules/platform/feature-flags";
import {
  FLAG_AGENDA_MOSTRA_FALHA_ENVIO,
  janelaDeBusca,
  montarAgenda,
  type EventoDaAgenda,
  type IntervaloDeDias,
  type ItemAgenda,
  type Periodo,
} from "@/modules/analytics/lib/agenda-unificada";

/** Dados do cliente que a planilha mostra e o evento da Agenda não traz. */
export interface ClienteDaAgenda {
  erpCode: string | null;
  phone: string | null;
  uf: string | null;
  cidade: string | null;
  representante: string | null;
}

const LOTE = 100;

/** Contato escolhido na reunião, por `meetings.id`. */
export interface ContatoDaReuniao {
  nome: string | null;
  telefone: string;
}

type LinhaContatoDaReuniao = {
  id: string;
  lead_phones: { label: string | null; phone: string | null; deleted_at: string | null } | Array<{ label: string | null; phone: string | null; deleted_at: string | null }> | null;
};

/**
 * Com quem é cada reunião (`meetings.lead_phone_id`, migration 20280130000000)
 * — o nome e o número que a linha mostra e que o "Entrar em contato" abre. A
 * RLS de `lead_phones` recorta o que a pessoa pode ver. Leitura à parte e sem
 * insistir: se falhar (coluna ainda fora do banco), a linha fica no telefone
 * principal, como sempre esteve.
 */
function useContatosDasReunioes(meetingIds: string[]) {
  const { organizationId } = useOrganization();
  const chave = useMemo(() => [...meetingIds].sort().join(","), [meetingIds]);
  return useQuery({
    queryKey: ["comando", "agenda-unificada", "contatos-reunioes", organizationId, chave],
    enabled: !!organizationId && meetingIds.length > 0,
    staleTime: 60_000,
    retry: false,
    queryFn: async (): Promise<Map<string, ContatoDaReuniao>> => {
      const mapa = new Map<string, ContatoDaReuniao>();
      for (let i = 0; i < meetingIds.length; i += LOTE) {
        const ids = meetingIds.slice(i, i + LOTE);
        const { data, error } = await supabase
          .from("meetings" as "leads")
          .select("id, lead_phones(label, phone, deleted_at)")
          .eq("organization_id", organizationId as string)
          .in("id", ids)
          .not("lead_phone_id" as never, "is", null);
        if (error) throw error;
        for (const m of (data ?? []) as unknown as LinhaContatoDaReuniao[]) {
          const p = Array.isArray(m.lead_phones) ? m.lead_phones[0] : m.lead_phones;
          const telefone = p?.phone?.trim();
          if (!p || p.deleted_at || !telefone) continue;
          mapa.set(m.id, { nome: p.label?.trim() || null, telefone });
        }
      }
      return mapa;
    },
  });
}

/**
 * Cód., telefone, cidade e representante dos clientes das reuniões e mensagens
 * — as mesmas colunas que o próximo contato já mostra. Em lotes: 100 ids por
 * requisição cabem na URL do PostgREST.
 */
export function useClientesDaAgenda(leadIds: string[]) {
  const { organizationId } = useOrganization();
  const chave = useMemo(() => [...leadIds].sort().join(","), [leadIds]);
  return useQuery({
    queryKey: ["comando", "agenda-unificada", "clientes", organizationId, chave],
    enabled: !!organizationId && leadIds.length > 0,
    staleTime: 60_000,
    queryFn: async (): Promise<Map<string, ClienteDaAgenda>> => {
      const mapa = new Map<string, ClienteDaAgenda>();
      for (let i = 0; i < leadIds.length; i += LOTE) {
        const ids = leadIds.slice(i, i + LOTE);
        const [leads, upsell] = await Promise.all([
          supabase.from("leads").select("id, phone, erp_code, uf").eq("organization_id", organizationId as string).in("id", ids),
          supabase
            .from("upsell_clients")
            .select("lead_id, erp_city, erp_uf, erp_owner_name")
            .eq("organization_id", organizationId as string)
            .in("lead_id", ids),
        ]);
        if (leads.error) throw leads.error;
        if (upsell.error) throw upsell.error;
        const porLead = new Map((upsell.data ?? []).map((u) => [u.lead_id as string, u]));
        for (const l of leads.data ?? []) {
          const u = porLead.get(l.id as string);
          mapa.set(l.id as string, {
            erpCode: (l.erp_code as string | null) ?? null,
            phone: (l.phone as string | null) ?? null,
            uf: (u?.erp_uf as string | null)?.trim() || ((l.uf as string | null) ?? null),
            cidade: (u?.erp_city as string | null)?.trim() || null,
            representante: (u?.erp_owner_name as string | null)?.trim() || null,
          });
        }
      }
      return mapa;
    },
  });
}

/** Quanto para trás o "Hoje" procura reunião/mensagem aberta (a mais antiga da Café é de ~9 meses). */
const DIAS_PARA_TRAS = 400;

/**
 * Reuniões e mensagens que passaram do dia e seguem abertas, só para o "Hoje".
 *
 * Filtra NO SERVIDOR (`.in` sobre o resultado da RPC) por fonte e status: um ano
 * de agenda tem milhares de linhas, e o que interessa são dezenas. Mesma RPC e
 * mesmo escopo de permissão da lista principal, então ninguém vê o que não podia.
 */
function useAtrasadosAbertos(hoje: string, ativo: boolean) {
  const { organizationId } = useOrganization();
  return useQuery({
    queryKey: ["comando", "agenda-unificada", "atrasados", organizationId, hoje],
    enabled: ativo && !!organizationId,
    staleTime: 30_000,
    queryFn: async (): Promise<EventoDaAgenda[]> => {
      const fim = diaLocal(hoje);
      const inicio = new Date(fim);
      inicio.setDate(inicio.getDate() - DIAS_PARA_TRAS);
      const { data, error } = await supabase
        .rpc("get_agenda_events_scoped" as never, {
          p_organization_id: organizationId,
          p_start: inicio.toISOString(),
          p_end: fim.toISOString(),
        } as never)
        .in("source" as never, ["meeting", "scheduled_message"] as never)
        .in("status" as never, ["scheduled", "sending"] as never)
        .limit(500);
      if (error) throw error;
      return (data ?? []) as unknown as EventoDaAgenda[];
    },
  });
}

type LinhaDeFalha = {
  id: string;
  lead_id: string | null;
  created_by: string | null;
  scheduled_at: string;
  message_content: string | null;
  media_filename: string | null;
  error_message: string | null;
  lead: { name: string | null; company: string | null } | Array<{ name: string | null; company: string | null }> | null;
  criador: { name: string | null } | Array<{ name: string | null }> | null;
};

const um = <T,>(v: T | T[] | null): T | null => (Array.isArray(v) ? (v[0] ?? null) : v);

/**
 * Mensagens agendadas que FALHARAM nos últimos 7 dias (flag
 * `agenda_mostra_falha_envio`). `get_agenda_events` não devolve `failed` nem o
 * erro, e mexer no retorno dessa RPC atingiria a busca, o card antigo e a página
 * de agenda; então a falha vem da tabela, como a bandeja da conversa já faz. A
 * RLS de `scheduled_user_messages` decide quem vê; o escopo Meu/Todos da Agenda
 * recorta por cima, igual ao resto da lista.
 *
 * Chave em `scheduled-messages`: reenviar e descartar já invalidam esse prefixo,
 * e a linha sai ou volta sem recarregar a página.
 */
function useFalhasDeEnvio(ativo: boolean) {
  const { organizationId } = useOrganization();
  return useQuery({
    queryKey: ["scheduled-messages", "agenda-falhas", organizationId],
    enabled: ativo && !!organizationId,
    staleTime: 30_000,
    refetchInterval: 60_000,
    queryFn: async (): Promise<EventoDaAgenda[]> => {
      const desde = new Date(Date.now() - FALHA_JANELA_MS).toISOString();
      const { data, error } = await supabase
        .from("scheduled_user_messages")
        .select(
          "id, lead_id, created_by, scheduled_at, message_content, media_filename, error_message, lead:leads(name, company), criador:team_members!scheduled_user_messages_created_by_fkey(name)",
        )
        .eq("organization_id", organizationId as string)
        .eq("status", "failed")
        .gte("scheduled_at", desde)
        .order("scheduled_at", { ascending: false })
        .limit(200);
      if (error) throw error;
      return ((data ?? []) as unknown as LinhaDeFalha[]).map((m) => {
        const texto = m.message_content?.trim() || m.media_filename || null;
        const lead = um(m.lead);
        return {
          id: m.id,
          source: "scheduled_message",
          title: texto ?? "Mensagem agendada",
          description: texto,
          start_at: m.scheduled_at,
          event_type: "task",
          status: "failed",
          lead_id: m.lead_id,
          lead_name: lead?.name ?? null,
          lead_company: lead?.company ?? null,
          created_by: m.created_by,
          creator_name: um(m.criador)?.name ?? null,
          error_message: m.error_message,
        };
      });
    },
  });
}

/**
 * A Agenda do Comando como máscara: reuniões + mensagens agendadas + próximos
 * contatos, do período escolhido, no escopo Meu/Todos da própria Agenda.
 */
export function useAgendaUnificada(periodo: Periodo, personalizado?: IntervaloDeDias | null) {
  const { timezone } = useOrganization();
  const escopo = useEscopoAgenda();
  const { meuTeamMemberId, meuUserId } = useComandoScope();
  const diaCorrente = new Date().toDateString();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- a data é a dependência real
  const hoje = useMemo(() => hojeNoFuso(timezone), [timezone, diaCorrente]);
  const deP = personalizado?.de;
  const ateP = personalizado?.ate;
  // Objeto novo a cada render não pode refazer a busca: a chave são os dois dias.
  const intervalo = useMemo(() => (deP && ateP ? { de: deP, ate: ateP } : null), [deP, ateP]);
  const { inicio, fim } = useMemo(() => janelaDeBusca(hoje, periodo, intervalo), [hoje, periodo, intervalo]);

  const eventos = useAgendaEvents(inicio, fim);
  const contatos = useAgendaContatos();
  const atrasadosBuscados = useAtrasadosAbertos(hoje, periodo === "hoje");
  const { enabled: mostraFalha } = useFeatureFlag(FLAG_AGENDA_MOSTRA_FALHA_ENVIO);
  const falhasBuscadas = useFalhasDeEnvio(mostraFalha);

  const itens: ItemAgenda[] = useMemo(() => {
    const doEscopo = (lista: EventoDaAgenda[]) =>
      lista.filter((e) => eventoDaAgendaVisivel(e, meuTeamMemberId, meuUserId, escopo.somenteMeus ? "meu" : "tudo"));
    return montarAgenda({
      eventos: doEscopo((eventos.data ?? []) as EventoDaAgenda[]),
      atrasados: doEscopo(atrasadosBuscados.data ?? []),
      falhas: mostraFalha ? doEscopo(falhasBuscadas.data ?? []) : [],
      contatos: contatos.data ?? [],
      hoje,
      periodo,
      personalizado: intervalo,
      timezone,
    });
  }, [eventos.data, atrasadosBuscados.data, falhasBuscadas.data, mostraFalha, contatos.data, hoje, periodo, intervalo, timezone, escopo.somenteMeus, meuTeamMemberId, meuUserId]);

  const leadIds = useMemo(
    () => [...new Set(itens.filter((i) => i.tipo !== "contato" && i.leadId).map((i) => i.leadId as string))],
    [itens],
  );
  const clientes = useClientesDaAgenda(leadIds);
  const reuniaoIds = useMemo(() => itens.filter((i) => i.tipo === "reuniao").map((i) => i.origemId), [itens]);
  const contatosDasReunioes = useContatosDasReunioes(reuniaoIds);

  return {
    hoje,
    itens,
    clientes: clientes.data ?? new Map<string, ClienteDaAgenda>(),
    contatosDasReunioes: contatosDasReunioes.data ?? new Map<string, ContatoDaReuniao>(),
    isLoading: eventos.isLoading || contatos.isLoading,
    // Uma fonte fora do ar não derruba a lista: só é erro quando AS DUAS falham.
    // O que faltou vem em `indisponiveis`, para a tela avisar em vez de calar.
    isError: eventos.isError && contatos.isError,
    indisponiveis: {
      eventos: eventos.isError && !contatos.isError,
      contatos: contatos.isError && !eventos.isError,
      // Sem esta busca o Hoje some com os atrasados; a lista do dia continua certa.
      atrasados: atrasadosBuscados.isError,
      // Sem esta busca a lista fica sem as falhas de envio; o resto continua certo.
      falhas: mostraFalha && falhasBuscadas.isError,
    },
    refetch: () => {
      void eventos.refetch();
      void contatos.refetch();
      void atrasadosBuscados.refetch();
      if (mostraFalha) void falhasBuscadas.refetch();
    },
  };
}
